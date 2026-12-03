import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type {
  Citation,
  Evidence,
  EvidenceGap,
  NoteInput,
  RpcResult,
  SourceRecord,
} from '../shared/types.ts'
import { StoreError } from './errors.ts'
import type { DefaultModelLike, LlmStreamLike } from './model-gateway.ts'
import { NotebookService } from './service.ts'
import type { NotebookStore } from './store.ts'
import type { WorkspaceControllerLike } from './workspace.ts'
import { WorkspaceRegistrar } from './workspace.ts'

export const RPC_PATH = '/api/notebook/rpc'
export const FILE_PATH = '/api/notebook/file'
export const PDFJS_ASSET_PATH = '/api/notebook/pdfjs'

interface ConnectionFace {
  readonly fetch?: { register(route: FetchRoute): () => void }
}

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
  readonly requestBody: 'buffered' | 'streaming'
  readonly fetch: (request: Request) => Promise<Response>
}

interface RouteContext {
  readonly inject: (names: readonly string[], callback: (ctx: any) => void) => unknown
  readonly effect: (effect: () => () => void, label?: string) => unknown
  readonly get: (name: string) => unknown
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function failure(code: string, message: string): RpcResult<never> {
  return { ok: false, error: { code, message } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string') throw new StoreError('notebook/bad-request', `字段 ${key} 无效。`)
  return value
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new StoreError('notebook/bad-request', `字段 ${key} 无效。`)
  return value
}

function readEvidence(value: unknown): Evidence[] {
  if (!Array.isArray(value)) throw new StoreError('notebook/bad-request', 'evidence 必须是数组。')
  return value.map(entry => {
    if (!isRecord(entry)) throw new StoreError('notebook/bad-request', '证据格式无效。')
    const page = entry.page
    if (typeof page !== 'number' || !Number.isFinite(page) || page < 1) {
      throw new StoreError('notebook/bad-request', '证据页码无效。')
    }
    return {
      sourceId: requiredString(entry, 'sourceId'),
      sourceName: requiredString(entry, 'sourceName'),
      page: Math.floor(page),
      text: requiredString(entry, 'text'),
      ...(typeof entry.fingerprint === 'string' && entry.fingerprint !== '' ? { fingerprint: entry.fingerprint } : {}),
    }
  })
}

function readGaps(value: unknown): EvidenceGap[] {
  if (!Array.isArray(value)) throw new StoreError('notebook/bad-request', 'gaps 必须是数组。')
  return value.map(entry => {
    if (!isRecord(entry)) throw new StoreError('notebook/bad-request', '证据缺口格式无效。')
    return {
      sourceId: requiredString(entry, 'sourceId'),
      sourceName: requiredString(entry, 'sourceName'),
      reason: requiredString(entry, 'reason'),
    }
  })
}

function readCitations(value: unknown): Citation[] {
  if (!Array.isArray(value)) throw new StoreError('notebook/bad-request', 'citations 必须是数组。')
  return value.map(entry => {
    if (!isRecord(entry)) throw new StoreError('notebook/bad-request', '引用格式无效。')
    const page = entry.page
    if (typeof page !== 'number' || !Number.isFinite(page) || page < 1) {
      throw new StoreError('notebook/bad-request', '引用页码无效。')
    }
    return {
      sourceId: requiredString(entry, 'sourceId'),
      sourceName: requiredString(entry, 'sourceName'),
      page: Math.floor(page),
      text: requiredString(entry, 'text'),
      ...(typeof entry.fingerprint === 'string' ? { fingerprint: entry.fingerprint } : {}),
    }
  })
}

function readNoteInput(value: unknown): NoteInput {
  if (!isRecord(value)) throw new StoreError('notebook/bad-request', '笔记格式无效。')
  return {
    ...(typeof value.id === 'string' && value.id !== '' ? { id: value.id } : {}),
    title: requiredString(value, 'title'),
    body: requiredString(value, 'body'),
    citations: readCitations(value.citations ?? []),
    ...(typeof value.baseVersion === 'number' && Number.isInteger(value.baseVersion) && value.baseVersion > 0
      ? { baseVersion: value.baseVersion }
      : {}),
  }
}

function readDshTurn(value: unknown): { requestId: string; question: string; evidence: Evidence[]; gaps: EvidenceGap[] } {
  if (!isRecord(value)) throw new StoreError('notebook/bad-request', '轮次格式无效。')
  return {
    requestId: requiredString(value, 'requestId'),
    question: requiredString(value, 'question'),
    evidence: readEvidence(value.evidence ?? []),
    gaps: readGaps(value.gaps ?? []),
  }
}

async function dispatch(service: NotebookService, body: unknown): Promise<unknown> {
  if (!isRecord(body) || typeof body.op !== 'string') {
    throw new StoreError('notebook/bad-request', '请求格式无效。')
  }
  const record = body
  switch (record.op) {
    case 'settings.get':
      return service.settings()
    case 'settings.choose':
      return service.chooseStorage(optionalString(record, 'path'))
    case 'library.list':
      return service.listSources()
    case 'library.browse':
      return service.browse(optionalString(record, 'path'))
    case 'library.add': {
      const paths = record.paths
      if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string')) {
        throw new StoreError('notebook/bad-request', '文件路径列表无效。')
      }
      return service.addSources(paths as string[])
    }
    case 'library.relocate':
      return service.relocateSource(requiredString(record, 'sourceId'), requiredString(record, 'path'))
    case 'notebooks.list':
      return service.listNotebooks()
    case 'notebooks.create':
      return service.createNotebook(requiredString(record, 'title'))
    case 'notebooks.get':
      return service.getNotebook(requiredString(record, 'id'))
    case 'notebooks.rename':
      return service.renameNotebook(requiredString(record, 'id'), requiredString(record, 'title'))
    case 'notebooks.addSource':
      return service.addSource(requiredString(record, 'id'), requiredString(record, 'sourceId'))
    case 'notebooks.removeSource':
      return service.removeSource(requiredString(record, 'id'), requiredString(record, 'sourceId'))
    case 'notebooks.retryWorkspace':
      return service.retryWorkspaceRequest(requiredString(record, 'id'))
    case 'notebooks.saveNote':
      return service.saveNote(requiredString(record, 'id'), readNoteInput(record.note))
    case 'notebooks.setMode': {
      const mode = requiredString(record, 'mode')
      if (mode !== 'notebook' && mode !== 'dsh') throw new StoreError('notebook/bad-request', '会话模式无效。')
      return service.setMode(requiredString(record, 'id'), mode)
    }
    case 'chat.send':
      return service.sendChat(
        requiredString(record, 'id'),
        requiredString(record, 'question'),
        readEvidence(record.evidence ?? []),
        readGaps(record.gaps ?? []),
      )
    case 'chat.retry':
      return service.retryChat(requiredString(record, 'id'))
    case 'dsh.setSession':
      return service.setDshSession(requiredString(record, 'id'), requiredString(record, 'sessionId'))
    case 'dsh.recordTurn':
      return service.recordDshTurn(requiredString(record, 'id'), readDshTurn(record.turn))
    case 'dsh.turnStatus': {
      const status = requiredString(record, 'status')
      if (status !== 'pending' && status !== 'done' && status !== 'error') {
        throw new StoreError('notebook/bad-request', '轮次状态无效。')
      }
      return service.setDshTurnStatus(
        requiredString(record, 'id'),
        requiredString(record, 'requestId'),
        status,
        optionalString(record, 'error'),
      )
    }
    default:
      throw new StoreError('notebook/bad-request', '未知操作。')
  }
}

export function createRpcHandler(service: NotebookService): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json(failure('notebook/bad-request', '请求体不是有效的 JSON。'), 400)
    }
    try {
      return json({ ok: true, value: await dispatch(service, body) })
    } catch (error: unknown) {
      if (error instanceof StoreError) return json(failure(error.code, error.message))
      console.error('[notebook] request failed', error)
      return json(failure('notebook/internal', messageOf(error)), 500)
    }
  }
}

export function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | null {
  if (header === null) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return 'invalid'
  const [, rawStart = '', rawEnd = ''] = match
  let start: number
  let end: number
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return 'invalid'
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

export async function createFileHandler(store: NotebookStore, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const id = url.searchParams.get('id')
  if (id === null || id === '') return json(failure('notebook/bad-request', '缺少资料标识。'), 400)
  let source: SourceRecord | undefined
  try {
    source = await store.source(id)
  } catch (error: unknown) {
    return json(failure('notebook/storage-unavailable', messageOf(error)), 500)
  }
  if (source === undefined) return json(failure('notebook/not-found', '资料不存在。'), 404)
  let info
  try {
    info = await stat(source.path)
    if (!info.isFile()) throw new Error('不是普通文件')
  } catch (error: unknown) {
    return json(failure('notebook/file-unavailable', `无法读取原文件：${messageOf(error)}`), 404)
  }
  const range = parseRange(request.headers.get('range'), info.size)
  if (range === 'invalid') {
    return new Response(null, { status: 416, headers: { 'content-range': `bytes */${info.size}` } })
  }
  const headers = new Headers({
    'content-type': 'application/pdf',
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(source.name)}`,
  })
  if (range !== null) {
    headers.set('content-length', String(range.end - range.start + 1))
    headers.set('content-range', `bytes ${range.start}-${range.end}/${info.size}`)
  } else {
    headers.set('content-length', String(info.size))
  }
  if (request.method === 'HEAD') return new Response(null, { status: range === null ? 200 : 206, headers })
  const stream = createReadStream(source.path, range === null ? undefined : { start: range.start, end: range.end })
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, {
    status: range === null ? 200 : 206,
    headers,
  })
}

const PDFJS_ASSET_TYPES: Record<string, { directory: string; extensions: ReadonlySet<string>; contentType: (name: string) => string }> = {
  cmap: {
    directory: 'cmaps',
    extensions: new Set(['.bcmap']),
    contentType: () => 'application/octet-stream',
  },
  font: {
    directory: 'standard_fonts',
    extensions: new Set(['.ttf', '.otf', '.pfb', '.ttc']),
    contentType: (name) => {
      switch (extname(name).toLowerCase()) {
        case '.ttf': return 'font/ttf'
        case '.otf': return 'font/otf'
        case '.ttc': return 'font/collection'
        default: return 'application/octet-stream'
      }
    },
  },
  wasm: {
    directory: 'wasm',
    extensions: new Set(['.wasm', '.js']),
    contentType: (name) => extname(name).toLowerCase() === '.wasm' ? 'application/wasm' : 'text/javascript',
  },
}

export async function createPdfAssetHandler(assetRoot: string, request: Request): Promise<Response> {
  const url = new URL(request.url)
  const kind = url.searchParams.get('kind')
  const rawName = url.searchParams.get('name')
  const name = rawName?.startsWith('./') === true ? rawName.slice(2) : rawName
  if (kind === null || name === null || name === '' || basename(name) !== name || name.includes('..')) {
    return new Response(null, { status: 400 })
  }
  const type = PDFJS_ASSET_TYPES[kind]
  if (type === undefined || !type.extensions.has(extname(name).toLowerCase())) {
    return new Response(null, { status: 400 })
  }
  const directory = resolve(assetRoot, type.directory)
  const file = resolve(directory, name)
  if (!file.startsWith(`${directory}${sep}`)) return new Response(null, { status: 400 })
  let bytes: Buffer
  try {
    bytes = await readFile(file)
  } catch {
    return new Response(null, { status: 404 })
  }
  const headers = new Headers({
    'content-type': type.contentType(name),
    'content-length': String(bytes.byteLength),
    'cache-control': 'private, max-age=3600',
  })
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  return new Response(bytes as unknown as BodyInit, { status: 200, headers })
}

/** Register the authenticated Host routes once Connection is available. */
export function registerRoutes(ctx: RouteContext, store: NotebookStore): void {
  ctx.inject(['connection'], (injected) => {
    const connection = injected.get('connection') as ConnectionFace | undefined
    const register = connection?.fetch?.register
    if (register === undefined) return
    const service = new NotebookService(
      store,
      new WorkspaceRegistrar(() => {
        try {
          return ctx.get('workspaceController') as WorkspaceControllerLike | undefined
        } catch {
          return undefined
        }
      }),
      () => {
        try {
          const llm = ctx.get('llm') as LlmStreamLike | undefined
          const defaultModel = ctx.get('agentDefaultModel') as DefaultModelLike | undefined
          return llm === undefined || defaultModel === undefined ? null : { llm, defaultModel }
        } catch {
          return null
        }
      },
    )
    injected.effect(() => register({
      path: RPC_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: createRpcHandler(service),
    }), 'notebook: rpc route')
    injected.effect(() => register({
      path: FILE_PATH,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => createFileHandler(store, request),
    }), 'notebook: file route')
    const assetRoot = fileURLToPath(new URL('./pdfjs', import.meta.url))
    injected.effect(() => register({
      path: PDFJS_ASSET_PATH,
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => createPdfAssetHandler(assetRoot, request),
    }), 'notebook: pdfjs assets route')
  })
}

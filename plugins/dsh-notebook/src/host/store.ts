import { randomUUID } from 'node:crypto'
import { access, constants, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type {
  AddSourcesResult,
  ChatMode,
  Citation,
  DshTurn,
  Evidence,
  EvidenceGap,
  MessageStatus,
  Note,
  NoteInput,
  NotebookChats,
  NotebookList,
  NotebookMessage,
  NotebookRecord,
  NotebookSummary,
  NotebookView,
  SettingsState,
  SourceInfo,
  SourceRecord,
  WorkspaceStatus,
} from '../shared/types.ts'
import { turnText } from '../shared/format.ts'
import { StoreError } from './errors.ts'
import {
  defaultStorageRoot,
  dshHome,
  isValidNotebookId,
  libraryFile,
  notebookDir,
  notebookFile,
  notebooksRoot,
  settingsFile,
} from './paths.ts'
import { normalizeUserPath } from './user-path.ts'

const SETTINGS_VERSION = 1
const LIBRARY_VERSION = 1
const STALE_PENDING_MS = 5 * 60_000
const STALE_DSH_MS = 10 * 60_000
const MAX_QUESTION = 4000
const MAX_EVIDENCE = 24
const MAX_EVIDENCE_TEXT = 3000
const MAX_GAPS = 20
const MAX_MESSAGES = 12
const MAX_HISTORY_CHARS = 6000

interface SettingsFile {
  readonly version: number
  readonly storageRoot: string
}

interface LibraryFile {
  readonly version: number
  readonly sources: SourceRecord[]
}

export interface ChatStart {
  readonly assistantId: string
  readonly turn: {
    readonly history: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
    readonly question: string
    readonly evidence: readonly Evidence[]
    readonly gaps: readonly EvidenceGap[]
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function fingerprintOf(size: number, mtimeMs: number): string {
  return `${size}:${Math.floor(mtimeMs)}`
}

function settingsError(root: string, defaultRoot: string, error: unknown): SettingsState {
  return { configured: true, storageRoot: root, defaultRoot, available: false, error: messageOf(error) }
}

async function readJsonFile(file: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new StoreError('notebook/storage-unavailable', `无法读取 ${file}：${messageOf(error)}`)
  }
  try {
    return JSON.parse(text) as unknown
  } catch (error: unknown) {
    throw new StoreError('notebook/corrupt-record', `记录文件损坏，无法解析：${file}`)
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const directory = dirname(file)
  await mkdir(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
  } catch (error: unknown) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw new StoreError('notebook/storage-unavailable', `无法写入 ${file}：${messageOf(error)}`)
  }
}

/** Storage confirmation state; the chosen directory is the root of library and notebooks. */
export class SettingsStore {
  readonly defaultRoot: string
  readonly file: string

  constructor(readonly home: string) {
    this.defaultRoot = defaultStorageRoot(home)
    this.file = settingsFile(home)
  }

  async read(): Promise<SettingsState> {
    const value = await readJsonFile(this.file)
    if (value === null) {
      return { configured: false, storageRoot: this.defaultRoot, defaultRoot: this.defaultRoot, available: true }
    }
    if (!isRecord(value) || value.version !== SETTINGS_VERSION || typeof value.storageRoot !== 'string') {
      throw new StoreError('notebook/corrupt-record', '存储目录设置损坏，请检查设置文件。')
    }
    const root = value.storageRoot
    try {
      const info = await stat(root)
      if (!info.isDirectory()) return settingsError(root, this.defaultRoot, new Error('路径不是目录'))
      await access(root, constants.W_OK)
      return { configured: true, storageRoot: root, defaultRoot: this.defaultRoot, available: true }
    } catch (error: unknown) {
      return settingsError(root, this.defaultRoot, error)
    }
  }

  async choose(input?: string): Promise<SettingsState> {
    const root = normalizeUserPath(input === undefined || input.trim() === '' ? this.defaultRoot : input)
    try {
      await mkdir(root, { recursive: true })
      const probe = join(root, `.dsh-notebook-check-${process.pid}-${Date.now()}`)
      await writeFile(probe, 'ok', { mode: 0o600 })
      await rm(probe, { force: true })
    } catch (error: unknown) {
      throw new StoreError('notebook/storage-unavailable', `无法创建或写入存储目录：${messageOf(error)}`)
    }
    await mkdir(join(this.file, '..'), { recursive: true })
    await writeJsonAtomic(this.file, { version: SETTINGS_VERSION, storageRoot: root })
    return this.read()
  }

  async root(): Promise<string> {
    const state = await this.read()
    if (!state.configured) throw new StoreError('notebook/not-configured', '尚未确认 Notebook 存储目录。')
    if (!state.available) {
      throw new StoreError('notebook/storage-unavailable', `存储目录不可用：${state.error ?? state.storageRoot}`)
    }
    return state.storageRoot
  }
}

function normalizeWorkspace(value: unknown): NotebookRecord['workspace'] {
  if (!isRecord(value)) return { status: 'pending' }
  const status: WorkspaceStatus = value.status === 'registered' ? 'registered' : 'pending'
  return {
    ...(typeof value.workspaceId === 'string' && value.workspaceId !== '' ? { workspaceId: value.workspaceId } : {}),
    status,
    ...(typeof value.error === 'string' && value.error !== '' ? { error: value.error } : {}),
  }
}

function normalizeEvidence(value: unknown): Evidence | null {
  if (!isRecord(value)) return null
  const page = typeof value.page === 'number' && Number.isFinite(value.page) ? Math.max(1, Math.floor(value.page)) : 0
  if (page === 0) return null
  return {
    sourceId: asString(value.sourceId),
    sourceName: asString(value.sourceName),
    page,
    text: asString(value.text).slice(0, MAX_EVIDENCE_TEXT),
    ...(typeof value.fingerprint === 'string' && value.fingerprint !== '' ? { fingerprint: value.fingerprint } : {}),
  }
}

function normalizeGap(value: unknown): EvidenceGap | null {
  if (!isRecord(value)) return null
  const sourceId = asString(value.sourceId)
  if (sourceId === '') return null
  return { sourceId, sourceName: asString(value.sourceName), reason: asString(value.reason).slice(0, 200) }
}

function normalizeCitation(value: unknown): Citation | null {
  if (!isRecord(value)) return null
  const page = typeof value.page === 'number' && Number.isFinite(value.page) ? Math.max(1, Math.floor(value.page)) : 0
  const sourceId = asString(value.sourceId)
  if (page === 0 || sourceId === '') return null
  return {
    sourceId,
    sourceName: asString(value.sourceName),
    page,
    text: asString(value.text).slice(0, MAX_EVIDENCE_TEXT),
    ...(typeof value.fingerprint === 'string' && value.fingerprint !== '' ? { fingerprint: value.fingerprint } : {}),
  }
}

function normalizeMessage(value: unknown): NotebookMessage | null {
  if (!isRecord(value)) return null
  const role = value.role === 'assistant' ? 'assistant' : value.role === 'user' ? 'user' : null
  if (role === null) return null
  const status: MessageStatus = value.status === 'pending' || value.status === 'error' ? value.status : 'done'
  return {
    id: asString(value.id) || randomUUID(),
    role,
    text: asString(value.text),
    status,
    ...(typeof value.error === 'string' && value.error !== '' ? { error: value.error } : {}),
    evidence: asArray(value.evidence).map(normalizeEvidence).filter((item): item is Evidence => item !== null),
    gaps: asArray(value.gaps).map(normalizeGap).filter((item): item is EvidenceGap => item !== null),
    citations: asArray(value.citations).map(normalizeCitation).filter((item): item is Citation => item !== null),
    createdAt: asString(value.createdAt) || new Date().toISOString(),
  }
}

function normalizeTurn(value: unknown): DshTurn | null {
  if (!isRecord(value)) return null
  const requestId = asString(value.requestId)
  if (requestId === '') return null
  const status: MessageStatus = value.status === 'pending' || value.status === 'error' ? value.status : 'done'
  return {
    requestId,
    question: asString(value.question),
    evidence: asArray(value.evidence).map(normalizeEvidence).filter((item): item is Evidence => item !== null),
    gaps: asArray(value.gaps).map(normalizeGap).filter((item): item is EvidenceGap => item !== null),
    status,
    ...(typeof value.error === 'string' && value.error !== '' ? { error: value.error } : {}),
    createdAt: asString(value.createdAt) || new Date().toISOString(),
  }
}

function normalizeNote(value: unknown): Note | null {
  if (!isRecord(value)) return null
  return {
    id: asString(value.id) || randomUUID(),
    title: asString(value.title) || '未命名笔记',
    body: asString(value.body),
    citations: asArray(value.citations).map(normalizeCitation).filter((item): item is Citation => item !== null),
    createdAt: asString(value.createdAt) || new Date().toISOString(),
    updatedAt: asString(value.updatedAt) || new Date().toISOString(),
    version: typeof value.version === 'number' && Number.isInteger(value.version) && value.version > 0 ? value.version : 1,
  }
}

function normalizeChats(value: unknown): NotebookChats {
  const chats = isRecord(value) ? value : {}
  const mode: ChatMode = chats.mode === 'dsh' ? 'dsh' : 'notebook'
  const dsh = isRecord(chats.dsh) ? chats.dsh : {}
  return {
    mode,
    notebook: asArray(chats.notebook).map(normalizeMessage).filter((item): item is NotebookMessage => item !== null),
    dsh: {
      ...(typeof dsh.sessionId === 'string' && dsh.sessionId !== '' ? { sessionId: dsh.sessionId } : {}),
      turns: asArray(dsh.turns).map(normalizeTurn).filter((item): item is DshTurn => item !== null),
    },
  }
}

function normalizeRecord(value: unknown, id: string): NotebookRecord {
  if (!isRecord(value) || value.version !== 1) {
    throw new StoreError('notebook/corrupt-record', '笔记本记录格式无效。')
  }
  if (typeof value.id !== 'string' || value.id !== id) {
    throw new StoreError('notebook/corrupt-record', '笔记本记录标识与目录不一致。')
  }
  const now = new Date().toISOString()
  return {
    version: 1,
    id,
    title: typeof value.title === 'string' && value.title.trim() !== '' ? value.title : '未命名笔记本',
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : now,
    workspace: normalizeWorkspace(value.workspace),
    sourceIds: asArray(value.sourceIds).filter((item): item is string => typeof item === 'string'),
    notes: asArray(value.notes).map(normalizeNote).filter((item): item is Note => item !== null),
    chats: normalizeChats(value.chats),
  }
}

/** Single writer for the settings, library and notebook records. */
export class NotebookStore {
  private readonly settings: SettingsStore
  private tail: Promise<unknown> = Promise.resolve()

  constructor(home: string = dshHome()) {
    this.settings = new SettingsStore(home)
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.tail.then(operation, operation)
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  getSettings(): Promise<SettingsState> {
    return this.serial(() => this.settings.read())
  }

  chooseStorage(input?: string): Promise<SettingsState> {
    return this.serial(() => this.settings.choose(input))
  }

  storageRoot(): Promise<string> {
    return this.serial(() => this.settings.root())
  }

  private async readLibrary(root: string): Promise<LibraryFile> {
    const value = await readJsonFile(libraryFile(root))
    if (value === null) return { version: LIBRARY_VERSION, sources: [] }
    if (!isRecord(value) || value.version !== LIBRARY_VERSION || !Array.isArray(value.sources)) {
      throw new StoreError('notebook/corrupt-record', '资料库记录损坏。')
    }
    const sources: SourceRecord[] = []
    for (const entry of value.sources) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.path !== 'string') {
        throw new StoreError('notebook/corrupt-record', '资料库记录损坏。')
      }
      sources.push({
        id: entry.id,
        path: entry.path,
        name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : basename(entry.path),
        addedAt: typeof entry.addedAt === 'string' ? entry.addedAt : new Date().toISOString(),
      })
    }
    return { version: LIBRARY_VERSION, sources }
  }

  private async writeLibrary(root: string, sources: readonly SourceRecord[]): Promise<void> {
    await writeJsonAtomic(libraryFile(root), { version: LIBRARY_VERSION, sources })
  }

  private async readNotebook(root: string, id: string): Promise<NotebookRecord> {
    if (!isValidNotebookId(id)) throw new StoreError('notebook/bad-request', '笔记本标识无效。')
    const value = await readJsonFile(notebookFile(root, id))
    if (value === null) throw new StoreError('notebook/not-found', '笔记本不存在。')
    return normalizeRecord(value, id)
  }

  private async writeNotebook(root: string, record: NotebookRecord): Promise<void> {
    await writeJsonAtomic(notebookFile(root, record.id), record)
  }

  private async sourceInfo(record: SourceRecord): Promise<SourceInfo> {
    try {
      const info = await stat(record.path)
      if (!info.isFile()) return { ...record, available: false, error: '原始路径不是普通文件。' }
      return {
        ...record,
        available: true,
        size: info.size,
        modifiedAt: info.mtimeMs,
        fingerprint: fingerprintOf(info.size, info.mtimeMs),
      }
    } catch (error: unknown) {
      return { ...record, available: false, error: messageOf(error) }
    }
  }

  private async readLibrarySources(root: string): Promise<SourceInfo[]> {
    const library = await this.readLibrary(root)
    return Promise.all(library.sources.map(source => this.sourceInfo(source)))
  }

  async listSources(): Promise<SourceInfo[]> {
    return this.serial(async () => {
      const root = await this.settings.root()
      return this.readLibrarySources(root)
    })
  }

  async addSources(paths: readonly string[]): Promise<AddSourcesResult> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const library = await this.readLibrary(root)
      const known = new Set(library.sources.map(source => source.path))
      const added: SourceRecord[] = []
      const skipped: { path: string; reason: string }[] = []
      for (const input of paths) {
        let path: string
        try {
          path = normalizeUserPath(input)
        } catch (error: unknown) {
          skipped.push({ path: input, reason: messageOf(error) })
          continue
        }
        if (extname(path).toLowerCase() !== '.pdf') {
          skipped.push({ path, reason: '仅支持 PDF 文件。' })
          continue
        }
        if (known.has(path)) {
          skipped.push({ path, reason: '已在资料库中。' })
          continue
        }
        let size: number
        try {
          const info = await stat(path)
          if (!info.isFile()) throw new Error('不是普通文件')
          size = info.size
        } catch (error: unknown) {
          skipped.push({ path, reason: `文件不可用：${messageOf(error)}` })
          continue
        }
        if (size === 0) {
          skipped.push({ path, reason: '文件为空。' })
          continue
        }
        known.add(path)
        added.push({ id: randomUUID(), path, name: basename(path), addedAt: new Date().toISOString() })
      }
      if (added.length > 0) await this.writeLibrary(root, [...library.sources, ...added])
      return {
        added: await Promise.all(added.map(source => this.sourceInfo(source))),
        skipped,
      }
    })
  }

  async relocateSource(sourceId: string, input: string): Promise<SourceInfo> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const library = await this.readLibrary(root)
      const index = library.sources.findIndex(source => source.id === sourceId)
      if (index < 0) throw new StoreError('notebook/source-not-found', '资料不存在。')
      const path = normalizeUserPath(input)
      if (extname(path).toLowerCase() !== '.pdf') throw new StoreError('notebook/bad-request', '仅支持 PDF 文件。')
      try {
        const info = await stat(path)
        if (!info.isFile()) throw new Error('不是普通文件')
      } catch (error: unknown) {
        throw new StoreError('notebook/source-unavailable', `文件不可用：${messageOf(error)}`)
      }
      const next = [...library.sources]
      const current = library.sources[index] as SourceRecord
      const updated: SourceRecord = { id: current.id, path, name: basename(path), addedAt: current.addedAt }
      next[index] = updated
      await this.writeLibrary(root, next)
      return this.sourceInfo(updated)
    })
  }

  async source(sourceId: string): Promise<SourceRecord | undefined> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const library = await this.readLibrary(root)
      return library.sources.find(source => source.id === sourceId)
    })
  }

  async listNotebooks(): Promise<NotebookList> {
    return this.serial(async () => {
      const root = await this.settings.root()
      let dirents
      try {
        dirents = await readdir(notebooksRoot(root), { withFileTypes: true })
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { items: [], errors: [] }
        throw new StoreError('notebook/storage-unavailable', `无法读取笔记本目录：${messageOf(error)}`)
      }
      const items: NotebookSummary[] = []
      const errors: { id: string; message: string }[] = []
      for (const dirent of dirents) {
        if (!dirent.isDirectory() || !isValidNotebookId(dirent.name)) continue
        try {
          const record = await this.readNotebook(root, dirent.name)
          items.push(summaryOf(record))
        } catch (error: unknown) {
          errors.push({ id: dirent.name, message: messageOf(error) })
        }
      }
      items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      return { items, errors }
    })
  }

  async createNotebook(title: string): Promise<{ record: NotebookRecord; dir: string }> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const normalized = normalizeTitle(title)
      const now = new Date().toISOString()
      const id = randomUUID()
      const dir = notebookDir(root, id)
      const record: NotebookRecord = {
        version: 1,
        id,
        title: normalized,
        createdAt: now,
        updatedAt: now,
        workspace: { status: 'pending' },
        sourceIds: [],
        notes: [],
        chats: { mode: 'notebook', notebook: [], dsh: { turns: [] } },
      }
      try {
        await mkdir(dir, { recursive: true })
        await this.writeNotebook(root, record)
      } catch (error: unknown) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      return { record, dir }
    })
  }

  async readView(id: string): Promise<NotebookView> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      if (settleStale(record)) await this.writeNotebook(root, record)
      const library = await this.readLibrarySources(root)
      const inNotebook = new Set(record.sourceIds)
      return { notebook: record, sources: library.filter(source => inNotebook.has(source.id)), library }
    })
  }

  async renameNotebook(id: string, title: string): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      record.title = normalizeTitle(title)
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async addSource(id: string, sourceId: string): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const library = await this.readLibrary(root)
      if (!library.sources.some(source => source.id === sourceId)) {
        throw new StoreError('notebook/source-not-found', '资料不存在。')
      }
      const record = await this.readNotebook(root, id)
      if (!record.sourceIds.includes(sourceId)) {
        record.sourceIds.push(sourceId)
        record.updatedAt = new Date().toISOString()
        await this.writeNotebook(root, record)
      }
      return record
    })
  }

  async removeSource(id: string, sourceId: string): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      if (record.sourceIds.includes(sourceId)) {
        record.sourceIds = record.sourceIds.filter(current => current !== sourceId)
        record.updatedAt = new Date().toISOString()
        await this.writeNotebook(root, record)
      }
      return record
    })
  }

  async saveNote(id: string, input: NoteInput): Promise<Note> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      const title = (input.title.trim() || firstLine(input.body) || '未命名笔记').slice(0, 200)
      const citations = sanitizeCitations(input.citations)
      const now = new Date().toISOString()
      const existingIndex = input.id === undefined ? -1 : record.notes.findIndex(note => note.id === input.id)
      let saved: Note
      if (existingIndex >= 0) {
        const existing = record.notes[existingIndex] as Note
        if (input.baseVersion !== undefined && input.baseVersion !== existing.version) {
          throw new StoreError('notebook/note-conflict', '此笔记已在另一页面更新，请重新读取后再保存。')
        }
        saved = { ...existing, title, body: input.body, citations, updatedAt: now, version: existing.version + 1 }
        record.notes[existingIndex] = saved
      } else {
        saved = {
          id: randomUUID(),
          title,
          body: input.body,
          citations,
          createdAt: now,
          updatedAt: now,
          version: 1,
        }
        record.notes.push(saved)
      }
      record.updatedAt = now
      await this.writeNotebook(root, record)
      return saved
    })
  }

  async setMode(id: string, mode: ChatMode): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      if (mode !== 'notebook' && mode !== 'dsh') throw new StoreError('notebook/bad-request', '会话模式无效。')
      record.chats.mode = mode
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async setWorkspace(id: string, workspace: NotebookRecord['workspace']): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      record.workspace = normalizeWorkspace(workspace)
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async setDshSession(id: string, sessionId: string): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      record.chats.dsh = { ...record.chats.dsh, sessionId }
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async recordDshTurn(id: string, input: DshTurn): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      const evidence = sanitizeEvidence(input.evidence)
      const allowed = new Set(record.sourceIds)
      if (evidence.some(item => !allowed.has(item.sourceId))) {
        throw new StoreError('notebook/bad-request', '本轮证据不属于当前笔记本。')
      }
      const turn: DshTurn = {
        requestId: input.requestId,
        question: input.question.trim().slice(0, MAX_QUESTION),
        evidence,
        gaps: sanitizeGaps(input.gaps),
        status: 'pending',
        createdAt: input.createdAt,
      }
      const turns = [...record.chats.dsh.turns]
      const index = turns.findIndex(existing => existing.requestId === input.requestId)
      if (index >= 0) turns[index] = turn
      else turns.push(turn)
      record.chats.dsh = { ...record.chats.dsh, turns }
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async setDshTurnStatus(id: string, requestId: string, status: MessageStatus, error?: string): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      record.chats.dsh = {
        ...record.chats.dsh,
        turns: record.chats.dsh.turns.map(turn => turn.requestId === requestId
          ? {
              ...turn,
              status,
              ...(status === 'error' && error !== undefined ? { error: error.slice(0, 600) } : {}),
            }
          : turn),
      }
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async beginChat(
    id: string,
    question: string,
    evidence: readonly Evidence[],
    gaps: readonly EvidenceGap[],
  ): Promise<ChatStart> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      const text = question.trim()
      if (text === '') throw new StoreError('notebook/bad-request', '问题不能为空。')
      if (text.length > MAX_QUESTION) throw new StoreError('notebook/bad-request', '问题过长。')
      const cleanEvidence = sanitizeEvidence(evidence)
      const allowed = new Set(record.sourceIds)
      if (cleanEvidence.some(item => !allowed.has(item.sourceId))) {
        throw new StoreError('notebook/bad-request', '本轮证据不属于当前笔记本。')
      }
      const history = historyOf(record.chats.notebook)
      const now = new Date().toISOString()
      const user: NotebookMessage = {
        id: randomUUID(),
        role: 'user',
        text,
        status: 'done',
        evidence: cleanEvidence,
        gaps: sanitizeGaps(gaps),
        citations: [],
        createdAt: now,
      }
      const assistant: NotebookMessage = {
        id: randomUUID(),
        role: 'assistant',
        text: '',
        status: 'pending',
        evidence: [],
        gaps: [],
        citations: [],
        createdAt: now,
      }
      record.chats.notebook = [...record.chats.notebook, user, assistant]
      record.updatedAt = now
      await this.writeNotebook(root, record)
      return {
        assistantId: assistant.id,
        turn: { history, question: text, evidence: cleanEvidence, gaps: user.gaps },
      }
    })
  }

  async beginChatRetry(id: string): Promise<ChatStart | null> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      const messages = record.chats.notebook
      let index = -1
      for (let position = messages.length - 1; position >= 0; position -= 1) {
        if (messages[position]?.role === 'assistant' && messages[position]?.status === 'error') {
          index = position
          break
        }
      }
      if (index < 0) return null
      const assistant = messages[index] as NotebookMessage
      const user = messages[index - 1]
      if (user === undefined || user.role !== 'user') return null
      const next = [...messages]
      next[index] = { ...assistant, status: 'pending', text: '', error: undefined }
      record.chats.notebook = next
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return {
        assistantId: assistant.id,
        turn: {
          history: historyOf(messages.slice(0, index - 1)),
          question: user.text,
          evidence: user.evidence,
          gaps: user.gaps,
        },
      }
    })
  }

  async finishChat(id: string, assistantId: string, text: string, citations: readonly Citation[]): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      record.chats.notebook = record.chats.notebook.map(message => message.id === assistantId
        ? { ...message, text, status: 'done', citations: sanitizeCitations(citations), error: undefined }
        : message)
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }

  async failChat(id: string, assistantId: string, error: string): Promise<NotebookRecord> {
    return this.serial(async () => {
      const root = await this.settings.root()
      const record = await this.readNotebook(root, id)
      record.chats.notebook = record.chats.notebook.map(message => message.id === assistantId
        ? { ...message, status: 'error', error: error.slice(0, 600) }
        : message)
      record.updatedAt = new Date().toISOString()
      await this.writeNotebook(root, record)
      return record
    })
  }
}

function normalizeTitle(title: string): string {
  const value = title.trim().replace(/\s+/g, ' ')
  if (value === '') throw new StoreError('notebook/bad-request', '笔记本标题不能为空。')
  if (value.length > 120) throw new StoreError('notebook/bad-request', '笔记本标题过长。')
  return value
}

function firstLine(body: string): string {
  const line = body.split('\n').find(candidate => candidate.trim() !== '')
  return line?.trim().slice(0, 80) ?? ''
}

function sanitizeEvidence(values: readonly Evidence[]): Evidence[] {
  return values
    .slice(0, MAX_EVIDENCE)
    .map(value => ({
      sourceId: value.sourceId,
      sourceName: value.sourceName.slice(0, 200),
      page: Math.max(1, Math.floor(value.page)),
      text: value.text.slice(0, MAX_EVIDENCE_TEXT),
      ...(value.fingerprint === undefined ? {} : { fingerprint: value.fingerprint }),
    }))
    .filter(value => value.sourceId !== '' && value.text.trim() !== '')
}

function sanitizeGaps(values: readonly EvidenceGap[]): EvidenceGap[] {
  return values.slice(0, MAX_GAPS).map(value => ({
    sourceId: value.sourceId,
    sourceName: value.sourceName.slice(0, 200),
    reason: value.reason.slice(0, 200),
  }))
}

function sanitizeCitations(values: readonly Citation[]): Citation[] {
  const seen = new Set<string>()
  const result: Citation[] = []
  for (const value of values) {
    const key = `${value.sourceId}\u0000${value.page}\u0000${value.text.slice(0, 80)}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({
      sourceId: value.sourceId,
      sourceName: value.sourceName.slice(0, 200),
      page: Math.max(1, Math.floor(value.page)),
      text: value.text.slice(0, MAX_EVIDENCE_TEXT),
      ...(value.fingerprint === undefined ? {} : { fingerprint: value.fingerprint }),
    })
    if (result.length >= 32) break
  }
  return result
}

function historyOf(messages: readonly NotebookMessage[]): { role: 'user' | 'assistant'; text: string }[] {
  const history: { role: 'user' | 'assistant'; text: string }[] = []
  for (const message of messages) {
    if (message.status !== 'done') continue
    if (message.role === 'user') {
      if (message.text.trim() === '') continue
      history.push({ role: 'user', text: turnText(message.text, message.evidence, message.gaps) })
    } else if (message.text.trim() !== '') {
      history.push({ role: 'assistant', text: message.text })
    }
  }
  const trimmed: { role: 'user' | 'assistant'; text: string }[] = []
  let budget = MAX_HISTORY_CHARS
  for (let index = history.length - 1; index >= 0 && trimmed.length < MAX_MESSAGES; index -= 1) {
    const item = history[index] as { role: 'user' | 'assistant'; text: string }
    if (item.text.length > budget) {
      trimmed.unshift({ role: item.role, text: item.text.slice(0, budget) })
      break
    }
    trimmed.unshift(item)
    budget -= item.text.length
    if (budget <= 0) break
  }
  return trimmed
}

function settleStale(record: NotebookRecord): boolean {
  const now = Date.now()
  let changed = false
  const messages = record.chats.notebook.map(message => {
    if (message.role !== 'assistant' || message.status !== 'pending') return message
    if (now - Date.parse(message.createdAt) < STALE_PENDING_MS) return message
    changed = true
    return { ...message, status: 'error' as const, error: '上次请求未完成，请重试。' }
  })
  if (changed) record.chats.notebook = messages
  const turns = record.chats.dsh.turns.map(turn => {
    if (turn.status !== 'pending') return turn
    if (now - Date.parse(turn.createdAt) < STALE_DSH_MS) return turn
    changed = true
    return { ...turn, status: 'error' as const, error: '上次请求未完成，请重试。' }
  })
  if (changed) record.chats.dsh = { ...record.chats.dsh, turns }
  return changed
}

function summaryOf(record: NotebookRecord): NotebookSummary {
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    sourceCount: record.sourceIds.length,
    noteCount: record.notes.length,
    workspaceStatus: record.workspace.status,
    ...(record.workspace.error === undefined ? {} : { workspaceError: record.workspace.error }),
    dshSessionReady: record.chats.dsh.sessionId !== undefined,
  }
}

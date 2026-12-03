import {
  NotebookError,
  type AddSourcesResult,
  type BrowseResult,
  type ChatMode,
  type Citation,
  type DshTurn,
  type Evidence,
  type EvidenceGap,
  type Note,
  type NoteInput,
  type NotebookList,
  type NotebookRecord,
  type NotebookSummary,
  type NotebookView,
  type RpcRequest,
  type RpcResult,
  type SettingsState,
  type SourceInfo,
} from '../shared/types.ts'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function rpc<T>(request: RpcRequest): Promise<T> {
  let response: Response
  try {
    response = await fetch('/api/notebook/rpc', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    })
  } catch (error: unknown) {
    throw new NotebookError('notebook/network', messageOf(error))
  }
  if (response.status === 401) throw new NotebookError('notebook/unauthorized', '浏览器会话已失效，请刷新页面。')
  if (response.status === 403) throw new NotebookError('notebook/forbidden', '当前连接无权访问 Notebook。')
  let envelope: RpcResult<T>
  try {
    envelope = await response.json() as RpcResult<T>
  } catch (error: unknown) {
    throw new NotebookError('notebook/bad-response', `Host 返回了无法解析的响应：${messageOf(error)}`)
  }
  if (!envelope.ok) throw new NotebookError(envelope.error.code, envelope.error.message)
  return envelope.value
}

export interface NotebookApi {
  getSettings(): Promise<SettingsState>
  chooseStorage(path?: string): Promise<SettingsState>
  listSources(): Promise<SourceInfo[]>
  browse(path?: string): Promise<BrowseResult>
  addSources(paths: readonly string[]): Promise<AddSourcesResult>
  relocateSource(sourceId: string, path: string): Promise<SourceInfo>
  listNotebooks(): Promise<NotebookList>
  createNotebook(title: string): Promise<NotebookView>
  getNotebook(id: string): Promise<NotebookView>
  renameNotebook(id: string, title: string): Promise<NotebookView>
  addSource(id: string, sourceId: string): Promise<NotebookView>
  removeSource(id: string, sourceId: string): Promise<NotebookView>
  retryWorkspace(id: string): Promise<NotebookView>
  saveNote(id: string, note: NoteInput): Promise<Note>
  setMode(id: string, mode: ChatMode): Promise<NotebookRecord>
  sendChat(id: string, question: string, evidence: readonly Evidence[], gaps: readonly EvidenceGap[]): Promise<NotebookView>
  retryChat(id: string): Promise<NotebookView>
  setDshSession(id: string, sessionId: string): Promise<NotebookRecord>
  recordDshTurn(
    id: string,
    turn: { requestId: string; question: string; evidence: readonly Evidence[]; gaps: readonly EvidenceGap[] },
  ): Promise<NotebookRecord>
  setDshTurnStatus(id: string, requestId: string, status: 'pending' | 'done' | 'error', error?: string): Promise<NotebookRecord>
}

/** Authenticated URL of one library PDF. */
export function fileUrl(id: string): string {
  return `/api/notebook/file?id=${encodeURIComponent(id)}`
}

/** Authenticated base URL for PDF.js CMaps or standard font data. */
export function pdfjsAssetUrl(kind: 'cmap' | 'font'): string {
  return new URL(`/api/notebook/pdfjs?kind=${kind}&name=./`, window.location.href).href
}

export function createNotebookApi(): NotebookApi {
  return {
    getSettings: () => rpc({ op: 'settings.get' }),
    chooseStorage: path => rpc({ op: 'settings.choose', ...(path === undefined ? {} : { path }) }),
    listSources: () => rpc({ op: 'library.list' }),
    browse: path => rpc({ op: 'library.browse', ...(path === undefined ? {} : { path }) }),
    addSources: paths => rpc({ op: 'library.add', paths: [...paths] }),
    relocateSource: (sourceId, path) => rpc({ op: 'library.relocate', sourceId, path }),
    listNotebooks: () => rpc({ op: 'notebooks.list' }),
    createNotebook: title => rpc({ op: 'notebooks.create', title }),
    getNotebook: id => rpc({ op: 'notebooks.get', id }),
    renameNotebook: (id, title) => rpc({ op: 'notebooks.rename', id, title }),
    addSource: (id, sourceId) => rpc({ op: 'notebooks.addSource', id, sourceId }),
    removeSource: (id, sourceId) => rpc({ op: 'notebooks.removeSource', id, sourceId }),
    retryWorkspace: id => rpc({ op: 'notebooks.retryWorkspace', id }),
    saveNote: (id, note) => rpc({ op: 'notebooks.saveNote', id, note }),
    setMode: (id, mode) => rpc({ op: 'notebooks.setMode', id, mode }),
    sendChat: (id, question, evidence, gaps) => rpc({ op: 'chat.send', id, question, evidence, gaps }),
    retryChat: id => rpc({ op: 'chat.retry', id }),
    setDshSession: (id, sessionId) => rpc({ op: 'dsh.setSession', id, sessionId }),
    recordDshTurn: (id, turn) => rpc({ op: 'dsh.recordTurn', id, turn }),
    setDshTurnStatus: (id, requestId, status, error) => rpc({
      op: 'dsh.turnStatus',
      id,
      requestId,
      status,
      ...(error === undefined ? {} : { error }),
    }),
  }
}

export { NotebookError }
export type {
  AddSourcesResult,
  ChatMode,
  DshTurn,
  NoteInput,
  NotebookSummary,
  BrowseResult,
  Citation,
  Evidence,
  EvidenceGap,
  Note,
  NotebookList,
  NotebookRecord,
  NotebookView,
  SettingsState,
  SourceInfo,
}

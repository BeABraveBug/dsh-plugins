/** Browser-safe domain vocabulary shared by the Notebook Host and Web halves. */

export type ChatMode = 'notebook' | 'dsh'
export type WorkspaceStatus = 'registered' | 'pending'

/** Storage confirmation and the path actually in use. */
export interface SettingsState {
  readonly configured: boolean
  readonly storageRoot: string
  readonly defaultRoot: string
  readonly available: boolean
  readonly error?: string
}

/** Durable library entry. The original PDF stays at `path`. */
export interface SourceRecord {
  readonly id: string
  readonly path: string
  readonly name: string
  readonly addedAt: string
}

/** Library entry plus the availability measured for this read. */
export interface SourceInfo extends SourceRecord {
  readonly available: boolean
  readonly size?: number
  readonly modifiedAt?: number
  /** Size and modification instant used to detect a replaced file. */
  readonly fingerprint?: string
  readonly error?: string
}

/** One page fragment supplied to the model for the current turn. */
export interface Evidence {
  readonly sourceId: string
  readonly sourceName: string
  readonly page: number
  readonly text: string
  /** File version when the fragment was collected; it must not drift later. */
  readonly fingerprint?: string
}

/** A selected source that yielded no usable text for the current turn. */
export interface EvidenceGap {
  readonly sourceId: string
  readonly sourceName: string
  readonly reason: string
}

/** Clickable answer reference to one evidence item. */
export interface Citation {
  readonly sourceId: string
  readonly sourceName: string
  readonly page: number
  readonly text: string
  /** Source fingerprint when the citation was created; a mismatch means the file changed. */
  readonly fingerprint?: string
}

/** Notebook-authored note; citations stay readable when the original file moves. */
export interface Note {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly citations: readonly Citation[]
  readonly createdAt: string
  readonly updatedAt: string
  /** Monotonic saved revision used for cross-page conflict detection. */
  readonly version: number
}

export interface NoteInput {
  readonly id?: string
  readonly title: string
  readonly body: string
  readonly citations: readonly Citation[]
  /** Saved revision the edit is based on; omitted for a new note. */
  readonly baseVersion?: number
}

export type MessageStatus = 'pending' | 'done' | 'error'

/** One message in the Notebook-owned conversation. */
export interface NotebookMessage {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly status: MessageStatus
  readonly error?: string
  readonly evidence: readonly Evidence[]
  readonly gaps: readonly EvidenceGap[]
  readonly citations: readonly Citation[]
  readonly createdAt: string
}

/** Evidence recorded for one native DSH-Session turn. */
export interface DshTurn {
  readonly requestId: string
  readonly question: string
  readonly evidence: readonly Evidence[]
  readonly gaps: readonly EvidenceGap[]
  readonly status: MessageStatus
  readonly error?: string
  readonly createdAt: string
}

export interface DshTurnInput {
  readonly requestId: string
  readonly question: string
  readonly evidence: readonly Evidence[]
  readonly gaps: readonly EvidenceGap[]
}

export interface DshState {
  readonly sessionId?: string
  readonly turns: readonly DshTurn[]
}

export interface NotebookChats {
  mode: ChatMode
  notebook: readonly NotebookMessage[]
  dsh: DshState
}

/** Durable notebook record stored under `notebooks/<id>/notebook.json`. */
export interface NotebookRecord {
  readonly version: 1
  readonly id: string
  title: string
  readonly createdAt: string
  updatedAt: string
  workspace: {
    workspaceId?: string
    status: WorkspaceStatus
    error?: string
  }
  sourceIds: string[]
  notes: Note[]
  chats: NotebookChats
}

export interface NotebookSummary {
  readonly id: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly sourceCount: number
  readonly noteCount: number
  readonly workspaceStatus: WorkspaceStatus
  readonly workspaceError?: string
  readonly dshSessionReady: boolean
}

/** One notebook read: its sources, and the whole library used to resolve old citations. */
export interface NotebookView {
  readonly notebook: NotebookRecord
  readonly sources: readonly SourceInfo[]
  readonly library: readonly SourceInfo[]
}

export interface NotebookList {
  readonly items: readonly NotebookSummary[]
  readonly errors: readonly { readonly id: string; readonly message: string }[]
}

export interface AddSourcesResult {
  readonly added: readonly SourceInfo[]
  readonly skipped: readonly { readonly path: string; readonly reason: string }[]
}

export interface BrowseEntry {
  readonly name: string
  readonly path: string
  readonly kind: 'directory' | 'file'
  readonly size?: number
}

export interface BrowseResult {
  readonly path: string
  readonly parent: string | null
  readonly entries: readonly BrowseEntry[]
  readonly truncated: boolean
}

export interface SaveNoteRequest {
  readonly id: string
  readonly note: NoteInput
}

export interface SendChatRequest {
  readonly id: string
  readonly question: string
  readonly evidence: readonly Evidence[]
  readonly gaps: readonly EvidenceGap[]
}

export interface DshSessionRequest {
  readonly id: string
  readonly sessionId: string
}

export interface DshTurnRequest {
  readonly id: string
  readonly turn: DshTurnInput
}

export interface DshTurnStatusRequest {
  readonly id: string
  readonly requestId: string
  readonly status: MessageStatus
  readonly error?: string
}

export type RpcRequest =
  | { readonly op: 'settings.get' }
  | { readonly op: 'settings.choose'; readonly path?: string }
  | { readonly op: 'library.list' }
  | { readonly op: 'library.browse'; readonly path?: string }
  | { readonly op: 'library.add'; readonly paths: readonly string[] }
  | { readonly op: 'library.relocate'; readonly sourceId: string; readonly path: string }
  | { readonly op: 'notebooks.list' }
  | { readonly op: 'notebooks.create'; readonly title: string }
  | { readonly op: 'notebooks.get'; readonly id: string }
  | { readonly op: 'notebooks.rename'; readonly id: string; readonly title: string }
  | { readonly op: 'notebooks.addSource'; readonly id: string; readonly sourceId: string }
  | { readonly op: 'notebooks.removeSource'; readonly id: string; readonly sourceId: string }
  | { readonly op: 'notebooks.retryWorkspace'; readonly id: string }
  | { readonly op: 'notebooks.saveNote'; readonly id: string; readonly note: NoteInput }
  | { readonly op: 'notebooks.setMode'; readonly id: string; readonly mode: ChatMode }
  | {
      readonly op: 'chat.send'
      readonly id: string
      readonly question: string
      readonly evidence: readonly Evidence[]
      readonly gaps: readonly EvidenceGap[]
    }
  | { readonly op: 'chat.retry'; readonly id: string }
  | { readonly op: 'dsh.setSession'; readonly id: string; readonly sessionId: string }
  | { readonly op: 'dsh.recordTurn'; readonly id: string; readonly turn: DshTurnInput }
  | {
      readonly op: 'dsh.turnStatus'
      readonly id: string
      readonly requestId: string
      readonly status: MessageStatus
      readonly error?: string
    }

export type RpcResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/** Input accepted by the Notebook-owned model conversation. */
export interface ChatTurnInput {
  readonly history: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
  readonly question: string
  readonly evidence: readonly Evidence[]
  readonly gaps: readonly EvidenceGap[]
}

/** Stable browser-side failure raised from a domain error envelope. */
export class NotebookError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'NotebookError'
  }
}

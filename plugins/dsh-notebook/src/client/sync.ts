/** Cross-page notifications for one DSH origin; saved data stays in the host. */
export type NotebookChangeCategory = 'notes' | 'sources'

export interface NotebookChange {
  readonly type: 'notebook-changed'
  readonly notebookId: string
  readonly categories: readonly NotebookChangeCategory[]
  readonly sourceId: string
  readonly at: number
}

const CHANNEL_NAME = 'dsh-notebook-sync'
const PAGE_ID = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `page-${Math.random().toString(36).slice(2)}`
let channel: BroadcastChannel | null = null

function syncChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  if (channel === null) channel = new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** The first successful read may land after a newer background read failed. */
export function shouldApplyInitialView(sequence: number, current: number, hasApplied: boolean): boolean {
  return !hasApplied || sequence === current
}

/** A late read must not roll a saved-version preview backward. */
export function shouldApplySavedVersion(latest: number, candidate: number): boolean {
  return candidate >= latest
}

export function isNotebookChange(value: unknown): value is NotebookChange {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return record.type === 'notebook-changed'
    && typeof record.notebookId === 'string'
    && record.notebookId !== ''
    && typeof record.sourceId === 'string'
    && record.sourceId !== ''
    && Array.isArray(record.categories)
    && record.categories.length > 0
    && record.categories.every(item => item === 'notes' || item === 'sources')
    && typeof record.at === 'number'
}

/** Announce a committed write; pages read the latest host state themselves. */
export function broadcastNotebookChange(notebookId: string, categories: readonly NotebookChangeCategory[]): void {
  const target = syncChannel()
  if (target === null) return
  const change: NotebookChange = {
    type: 'notebook-changed',
    notebookId,
    categories,
    sourceId: PAGE_ID,
    at: Date.now(),
  }
  target.postMessage(change)
}

/** Listen for committed writes from other pages. */
export function subscribeNotebookChanges(handler: (change: NotebookChange) => void): () => void {
  const target = syncChannel()
  if (target === null) return () => undefined
  const listener = (event: MessageEvent<unknown>): void => {
    if (!isNotebookChange(event.data)) return
    if (event.data.sourceId === PAGE_ID) return
    handler(event.data)
  }
  target.addEventListener('message', listener)
  return () => target.removeEventListener('message', listener)
}

/** Query-link vocabulary for standalone Sources and Workspace pages. */

export type StandaloneView = 'sources' | 'workspace'

export interface DeepLink {
  readonly notebookId: string
  /** Absent opens the full notebook; present opens a one-pane standalone page. */
  readonly view?: StandaloneView
  readonly sourceId?: string
  readonly page?: number
  /** Citation fragment restored when a standalone source page is refreshed. */
  readonly quote?: string
  readonly citationFingerprint?: string
  /** Saved note to return to when the citation came from a standalone note. */
  readonly fromNoteId?: string
  /** Workspace application name when the target is an app rather than an asset. */
  readonly app?: 'notes'
  readonly noteId?: string
}

function positiveInteger(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined
  const number = Number(value)
  return Number.isFinite(number) && number >= 1 ? number : undefined
}

/** Parse a refresh-safe Notebook link from the current tab's query. */
export function readDeepLink(search: string | undefined = typeof window === 'undefined' ? undefined : window.location.search): DeepLink | null {
  if (search === undefined) return null
  const params = new URLSearchParams(search)
  const notebookId = params.get('notebook')?.trim()
  if (notebookId === undefined || notebookId === '') return null
  const view = params.get('view')
  if (view !== 'sources' && view !== 'workspace') return { notebookId }
  if (view === 'sources') {
    const sourceId = params.get('source')?.trim()
    const page = positiveInteger(params.get('page'))
    const quote = params.get('quote') ?? undefined
    const citationFingerprint = params.get('fp') ?? undefined
    const fromNoteId = params.get('fromNote')?.trim()
    return {
      notebookId,
      view,
      ...(sourceId === undefined || sourceId === '' ? {} : { sourceId }),
      ...(page === undefined ? {} : { page }),
      ...(quote === undefined || quote === '' ? {} : { quote }),
      ...(citationFingerprint === undefined || citationFingerprint === ''
        ? {}
        : { citationFingerprint }),
      ...(fromNoteId === undefined || fromNoteId === '' ? {} : { fromNoteId }),
    }
  }
  const app = params.get('app') === 'notes' ? 'notes' as const : undefined
  const noteId = params.get('note')?.trim()
  return {
    notebookId,
    view,
    ...(app === undefined ? {} : { app }),
    ...(noteId === undefined || noteId === '' ? {} : { noteId }),
  }
}

/** Build one relative link that keeps the DSH shell and its authentication. */
export function deepLinkHref(link: DeepLink): string {
  const params = new URLSearchParams()
  params.set('notebook', link.notebookId)
  if (link.view !== undefined) {
    params.set('view', link.view)
    if (link.view === 'sources') {
      if (link.sourceId !== undefined) params.set('source', link.sourceId)
      if (link.page !== undefined) params.set('page', String(link.page))
      if (link.quote !== undefined && link.quote !== '') params.set('quote', link.quote.slice(0, 600))
      if (link.citationFingerprint !== undefined && link.citationFingerprint !== '') {
        params.set('fp', link.citationFingerprint)
      }
      if (link.fromNoteId !== undefined && link.fromNoteId !== '') params.set('fromNote', link.fromNoteId)
    } else {
      if (link.app !== undefined) params.set('app', link.app)
      if (link.noteId !== undefined) params.set('note', link.noteId)
    }
  }
  return `?${params.toString()}`
}

export function notebookHref(notebookId: string): string {
  return deepLinkHref({ notebookId })
}

/** Remove Notebook query state when returning to the notebook list. */
const NOTEBOOK_KEYS = ['notebook', 'view', 'source', 'page', 'app', 'note', 'quote', 'fp', 'fromNote'] as const

function withoutNotebookParams(url: URL): void {
  for (const key of NOTEBOOK_KEYS) url.searchParams.delete(key)
}

export function clearDeepLink(): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  withoutNotebookParams(url)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

/** Replace the current tab's link without adding a history entry. */
export function replaceDeepLink(link: DeepLink): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  withoutNotebookParams(url)
  const params = new URLSearchParams(deepLinkHref(link).slice(1))
  for (const [key, value] of params) url.searchParams.set(key, value)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

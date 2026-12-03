import type { ReactElement } from 'react'
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ChatMode, Citation, NoteInput, NotebookApi, NotebookView, SourceInfo } from './api.ts'
import type { SessionsServiceLike } from './dsh-session.ts'
import { extractPages, type ExtractionState } from './evidence.ts'
import type { Translate } from './i18n.ts'
import { BackIcon, BookIcon, ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, MoveIcon, NotebookIcon, PlusIcon, ResizeIcon } from './icons.tsx'
import { ChatPane } from './ChatPane.tsx'
import { forgetDocument } from './pdf.ts'
import { PdfReader } from './PdfReader.tsx'
import { WorkspacePane, type WorkspaceView } from './WorkspacePane.tsx'
import { broadcastNotebookChange, shouldApplyInitialView, subscribeNotebookChanges } from './sync.ts'
import { deepLinkHref, notebookHref, replaceDeepLink, type DeepLink } from './deeplink.ts'
import {
  clampFloatBox,
  defaultFloatBox,
  fitPaneWidths,
  GRIP,
  MIN_CHAT,
  MIN_LEFT,
  MIN_RIGHT,
  RAIL,
  STACK_BREAKPOINT,
  type FloatBox,
  type PaneMode,
} from './layout.ts'

interface NotebookScreenProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly sessions?: SessionsServiceLike
  readonly notebookId: string
  readonly standalone?: DeepLink
  readonly onOpenNotebook: () => void
  readonly onBack: () => void
}

interface PreviewState {
  readonly sourceId: string
  readonly page: number
  readonly snippet?: Citation
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}


/** Three-column notebook: sources and PDF, conversation, and Workspace. */
export function NotebookScreen({ t, api, sessions, notebookId, standalone, onOpenNotebook, onBack }: NotebookScreenProps): ReactElement | null {
  const [view, setView] = useState<NotebookView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [extraction, setExtraction] = useState<Record<string, ExtractionState>>({})
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [leftWidth, setLeftWidth] = useState(300)
  const [rightWidth, setRightWidth] = useState(270)
  const [leftMode, setLeftMode] = useState<PaneMode>('docked')
  const [rightMode, setRightMode] = useState<PaneMode>('docked')
  const [leftPrevious, setLeftPrevious] = useState<'docked' | 'floating'>('docked')
  const [rightPrevious, setRightPrevious] = useState<'docked' | 'floating'>('docked')
  const [leftFloat, setLeftFloat] = useState<FloatBox | null>(null)
  const [rightFloat, setRightFloat] = useState<FloatBox | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [stage, setStage] = useState({ width: 0, height: 0 })
  const [standaloneView, setStandaloneView] = useState<'sources' | 'workspace'>(standalone?.view ?? 'sources')
  const [returnToWorkspace, setReturnToWorkspace] = useState(standalone?.view === 'sources' && (standalone.quote !== undefined || standalone.fromNoteId !== undefined))
  const [rightView, setRightView] = useState<WorkspaceView>({ kind: 'home' })
  const [notice, setNotice] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'add' | 'rename' | 'relocate' | null>(null)
  const [relocateTarget, setRelocateTarget] = useState<SourceInfo | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const running = useRef(new Set<string>())
  const runs = useRef(new Map<string, string>())
  const initialized = useRef(false)
  const appliedTarget = useRef(false)
  const zLayer = useRef(2)
  const isStandalone = standalone?.view !== undefined
  const refreshSequence = useRef(0)
  const hasAppliedView = useRef(false)

  const refresh = useCallback(async (): Promise<NotebookView | undefined> => {
    const sequence = ++refreshSequence.current
    try {
      const next = await api.getNotebook(notebookId)
      if (sequence !== refreshSequence.current) return undefined
      hasAppliedView.current = true
      setView(next)
      setError(null)
      setSelected(previous => {
        if (!initialized.current) {
          initialized.current = true
          return new Set(isStandalone ? [] : next.sources.map(source => source.id))
        }
        return new Set([...previous].filter(id => next.sources.some(source => source.id === id)))
      })
      return next
    } catch (cause: unknown) {
      if (sequence !== refreshSequence.current) return undefined
      throw cause
    }
  }, [api, isStandalone, notebookId])

  useEffect(() => {
    let cancelled = false
    const sequence = ++refreshSequence.current
    setLoading(true)
    api.getNotebook(notebookId).then(next => {
      if (cancelled) return
      if (!shouldApplyInitialView(sequence, refreshSequence.current, hasAppliedView.current)) return
      hasAppliedView.current = true
      setView(next)
      if (!initialized.current) {
        initialized.current = true
        setSelected(new Set(isStandalone ? [] : next.sources.map(source => source.id)))
      }
      setError(null)
    }).catch((cause: unknown) => {
      if (!cancelled && !hasAppliedView.current) setError(messageOf(cause))
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [api, isStandalone, notebookId])

  useEffect(() => {
    const element = containerRef.current
    if (element === null) return
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width
      if (width !== undefined) setContainerWidth(width)
    })
    observer.observe(element)
    setContainerWidth(element.clientWidth)
    return () => observer.disconnect()
  }, [loading])

  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const element = layoutRef.current
    if (element === null) return
    const observer = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect
      if (rect !== undefined) setStage({ width: rect.width, height: rect.height })
    })
    observer.observe(element)
    setStage({ width: element.clientWidth, height: element.clientHeight })
    return () => observer.disconnect()
  }, [loading, isStandalone])

  useEffect(() => {
    if (stage.width < STACK_BREAKPOINT || stage.height < 1) return
    setLeftFloat(previous => previous === null ? previous : clampFloatBox(previous, stage.width, stage.height))
    setRightFloat(previous => previous === null ? previous : clampFloatBox(previous, stage.width, stage.height))
  }, [stage.width, stage.height])

  useEffect(() => {
    if (!isStandalone || view === null || appliedTarget.current) return
    appliedTarget.current = true
    if (standalone?.view === 'sources') {
      if (standalone.fromNoteId !== undefined) {
        const note = view.notebook.notes.find(item => item.id === standalone.fromNoteId)
        setRightView(note === undefined ? { kind: 'notes' } : { kind: 'note', noteId: note.id })
        if (note === undefined) setNotice(t('notebook.noteLinkMissing'))
      }
      if (standalone.sourceId === undefined) return
      const source = view.sources.find(item => item.id === standalone.sourceId)
        ?? view.library.find(item => item.id === standalone.sourceId)
      if (source === undefined) {
        setNotice(t('notebook.sourceLinkMissing'))
        return
      }
      const page = standalone.page ?? 1
      if (standalone.quote === undefined) {
        setPreview({ sourceId: source.id, page })
      } else {
        const citation: Citation = {
          sourceId: source.id,
          sourceName: source.name,
          page,
          text: standalone.quote,
          ...(standalone.citationFingerprint === undefined ? {} : { fingerprint: standalone.citationFingerprint }),
        }
        setPreview({ sourceId: source.id, page, snippet: citation })
        if (!source.available) setNotice(t('notebook.citationUnavailable'))
        else if (source.fingerprint !== undefined && citation.fingerprint === undefined) setNotice(t('notebook.citationVersionUnknown'))
        else if (citation.fingerprint !== undefined && source.fingerprint !== undefined && citation.fingerprint !== source.fingerprint) setNotice(t('notebook.citationMoved'))
      }
      return
    }
    if (standalone?.noteId !== undefined) {
      const note = view.notebook.notes.find(item => item.id === standalone.noteId)
      setRightView(note === undefined ? { kind: 'notes' } : { kind: 'note', noteId: note.id })
      if (note === undefined) setNotice(t('notebook.noteLinkMissing'))
      return
    }
    if (standalone?.app === 'notes') setRightView({ kind: 'notes' })
  }, [isStandalone, standalone, t, view])

  useEffect(() => {
    if (!isStandalone || view === null) return
    const previous = document.title
    const page = standaloneView === 'sources' ? t('notebook.standaloneSources') : t('notebook.standaloneWorkspace')
    document.title = `${view.notebook.title} · ${page}`
    return () => { document.title = previous }
  }, [isStandalone, standaloneView, t, view])

  useEffect(() => {
    if (!isStandalone || view === null || error !== null) return
    const previousOverflow = document.body.style.overflow
    const root = document.getElementById('root')
    const wasInert = root?.hasAttribute('inert') === true
    document.body.style.overflow = 'hidden'
    root?.setAttribute('inert', '')
    return () => {
      document.body.style.overflow = previousOverflow
      if (root !== null && !wasInert) root.removeAttribute('inert')
    }
  }, [error, isStandalone, view])

  const startExtraction = useCallback((source: SourceInfo): void => {
    const key = `${source.id}:${source.fingerprint ?? ''}`
    if (running.current.has(key)) return
    running.current.add(key)
    runs.current.set(source.id, key)
    const publish = (state: ExtractionState): void => {
      if (runs.current.get(source.id) !== key) return
      setExtraction(previous => ({ ...previous, [source.id]: state }))
    }
    publish({ status: 'loading', fingerprint: source.fingerprint, progress: 0, total: 0 })
    extractPages(source, (done, total) => {
      publish({ status: 'loading', fingerprint: source.fingerprint, progress: done, total })
    }).then(pages => {
      publish(pages.some(page => page.text !== '')
        ? { status: 'ready', fingerprint: source.fingerprint, pages }
        : { status: 'empty', fingerprint: source.fingerprint, pages })
    }).catch((cause: unknown) => {
      publish({ status: 'error', fingerprint: source.fingerprint, error: messageOf(cause) })
    }).finally(() => {
      running.current.delete(key)
    })
  }, [])

  useEffect(() => {
    if (view === null) return
    for (const source of view.sources) {
      if (!selected.has(source.id)) continue
      const state = extraction[source.id]
      if (state !== undefined && state.fingerprint !== source.fingerprint) {
        running.current = new Set([...running.current].filter(key => !key.startsWith(`${source.id}:`)))
        runs.current.delete(source.id)
        setExtraction(previous => {
          const next = { ...previous }
          delete next[source.id]
          return next
        })
        continue
      }
      if (state !== undefined) continue
      startExtraction(source)
    }
  }, [view, selected, extraction, startExtraction])

  const refreshView = useCallback(async (): Promise<void> => {
    try {
      const next = await refresh()
      if (next === undefined) return
    } catch (cause: unknown) {
      setError(messageOf(cause))
    }
  }, [refresh])

  const syncing = useRef(false)
  const syncPending = useRef(false)
  const syncView = useCallback(async (): Promise<void> => {
    if (syncing.current) {
      syncPending.current = true
      return
    }
    syncing.current = true
    try {
      do {
        syncPending.current = false
        try {
          await refresh()
        } catch {
          // Keep the current page and draft; visibility or the next change retries.
        }
      } while (syncPending.current)
    } finally {
      syncing.current = false
    }
  }, [refresh])

  useEffect(() => {
    const unsubscribe = subscribeNotebookChanges(change => {
      if (change.notebookId === notebookId) void syncView()
    })
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void syncView()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [notebookId, syncView])

  if (isStandalone && (loading || error !== null || view === null)) {
    return createPortal(
      <div className="dshnb dshnb-setup dshnb-standalone">
        <section className="dshnb-setup-card">
          <h1>{loading ? t('home.loading') : t('common.error')}</h1>
          {!loading && <p className="dshnb-error" role="alert">{error}</p>}
          {!loading && (
            <div className="dshnb-actions">
              <button type="button" className="dshnb-text-button" onClick={onBack}>{t('notebook.backHome')}</button>
              <button type="button" className="dshnb-primary" onClick={() => void refreshView()}>{t('common.retry')}</button>
            </div>
          )}
        </section>
      </div>,
      document.body,
    )
  }
  if (loading) {
    return <div className="dshnb dshnb-setup"><p className="dshnb-muted">{t('home.loading')}</p></div>
  }
  if (error !== null || view === null) {
    return (
      <div className="dshnb dshnb-setup">
        <section className="dshnb-setup-card">
          <h1>{t('common.error')}</h1>
          <p className="dshnb-error" role="alert">{error}</p>
          <div className="dshnb-actions">
            <button type="button" className="dshnb-text-button" onClick={onBack}>{t('notebook.backHome')}</button>
            <button type="button" className="dshnb-primary" onClick={() => void refreshView()}>{t('common.retry')}</button>
          </div>
        </section>
      </div>
    )
  }

  const notebook = view.notebook
  const sources = view.sources
  const wide = containerWidth >= STACK_BREAKPOINT
  const leftDock = leftMode === 'floating' ? 0 : leftWidth
  const rightDock = rightMode === 'floating' ? 0 : rightWidth
  const display = fitPaneWidths(
    containerWidth,
    leftDock,
    rightDock,
    leftMode === 'collapsed',
    rightMode === 'collapsed',
  )
  const available = Math.max(0, containerWidth - MIN_CHAT - GRIP * 2)
  const leftMax = wide ? Math.max(MIN_LEFT, available - (rightMode === 'collapsed' ? RAIL : display.right)) : 10000
  const rightMax = wide ? Math.max(MIN_RIGHT, available - (leftMode === 'collapsed' ? RAIL : display.left)) : 10000

  const drag = (side: 'left' | 'right', event: ReactPointerEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = side === 'left' ? display.left : display.right
    const move = (moveEvent: PointerEvent): void => {
      const delta = moveEvent.clientX - startX
      if (side === 'left') setLeftWidth(Math.min(leftMax, Math.max(MIN_LEFT, startWidth + delta)))
      else setRightWidth(Math.min(rightMax, Math.max(MIN_RIGHT, startWidth - delta)))
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const keyAdjust = (side: 'left' | 'right', delta: number): void => {
    if (side === 'left') setLeftWidth(Math.min(leftMax, Math.max(MIN_LEFT, display.left + delta)))
    else setRightWidth(Math.min(rightMax, Math.max(MIN_RIGHT, display.right - delta)))
  }

  const setFloat = (side: 'left' | 'right', box: FloatBox): void => {
    if (side === 'left') setLeftFloat(box)
    else setRightFloat(box)
  }

  const floatBox = (side: 'left' | 'right'): FloatBox | null => side === 'left' ? leftFloat : rightFloat

  const raiseFloat = (side: 'left' | 'right'): void => {
    const z = zLayer.current + 1
    zLayer.current = z
    if (side === 'left') setLeftFloat(previous => previous === null ? previous : { ...previous, z })
    else setRightFloat(previous => previous === null ? previous : { ...previous, z })
  }

  const setMode = (side: 'left' | 'right', mode: PaneMode): void => {
    if (side === 'left') setLeftMode(mode)
    else setRightMode(mode)
  }

  const toggleFloat = (side: 'left' | 'right'): void => {
    const mode = side === 'left' ? leftMode : rightMode
    if (mode === 'collapsed') return
    if (mode === 'floating') {
      setMode(side, 'docked')
      return
    }
    const z = zLayer.current + 1
    zLayer.current = z
    const width = stage.width > 0 ? stage.width : containerWidth
    const height = stage.height > 0 ? stage.height : 600
    const base = floatBox(side) ?? defaultFloatBox(side, width, height, z)
    setFloat(side, clampFloatBox({ ...base, z }, width, height))
    setMode(side, 'floating')
  }

  const toggleCollapse = (side: 'left' | 'right'): void => {
    const mode = side === 'left' ? leftMode : rightMode
    if (mode === 'collapsed') {
      const previous = side === 'left' ? leftPrevious : rightPrevious
      setMode(side, previous)
      if (previous === 'floating') raiseFloat(side)
      return
    }
    if (side === 'left') setLeftPrevious(mode === 'floating' ? 'floating' : 'docked')
    else setRightPrevious(mode === 'floating' ? 'floating' : 'docked')
    setMode(side, 'collapsed')
  }

  const showSide = (side: 'left' | 'right'): void => {
    const mode = side === 'left' ? leftMode : rightMode
    if (mode === 'collapsed') {
      const previous = side === 'left' ? leftPrevious : rightPrevious
      setMode(side, previous)
      if (previous === 'floating') raiseFloat(side)
      return
    }
    if (mode === 'floating') raiseFloat(side)
  }

  const beginFloatDrag = (side: 'left' | 'right', event: ReactPointerEvent<HTMLElement>): void => {
    const mode = side === 'left' ? leftMode : rightMode
    const box = floatBox(side)
    if (!wide || mode !== 'floating' || box === null) return
    if ((event.target as HTMLElement | null)?.closest('button, a, input, select, textarea') !== null) return
    if (stage.width < 1 || stage.height < 1) return
    event.preventDefault()
    const z = zLayer.current + 1
    zLayer.current = z
    const active = { ...box, z }
    setFloat(side, active)
    const startX = event.clientX
    const startY = event.clientY
    const move = (moveEvent: PointerEvent): void => {
      setFloat(side, clampFloatBox({
        ...active,
        x: active.x + moveEvent.clientX - startX,
        y: active.y + moveEvent.clientY - startY,
      }, stage.width, stage.height))
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const beginFloatResize = (side: 'left' | 'right', event: ReactPointerEvent<HTMLButtonElement>): void => {
    const box = floatBox(side)
    if (!wide || box === null || stage.width < 1 || stage.height < 1) return
    event.preventDefault()
    event.stopPropagation()
    const z = zLayer.current + 1
    zLayer.current = z
    const active = { ...box, z }
    setFloat(side, active)
    const startX = event.clientX
    const startY = event.clientY
    const move = (moveEvent: PointerEvent): void => {
      setFloat(side, clampFloatBox({
        ...active,
        width: active.width + moveEvent.clientX - startX,
        height: active.height + moveEvent.clientY - startY,
      }, stage.width, stage.height))
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const nudgeFloat = (side: 'left' | 'right', dx: number, dy: number): void => {
    const box = floatBox(side)
    if (!wide || box === null || stage.width < 1 || stage.height < 1) return
    const z = zLayer.current + 1
    zLayer.current = z
    setFloat(side, clampFloatBox({ ...box, x: box.x + dx, y: box.y + dy, z }, stage.width, stage.height))
  }

  const resizeFloat = (side: 'left' | 'right', dx: number, dy: number): void => {
    const box = floatBox(side)
    if (!wide || box === null || stage.width < 1 || stage.height < 1) return
    const z = zLayer.current + 1
    zLayer.current = z
    setFloat(side, clampFloatBox({ ...box, width: box.width + dx, height: box.height + dy, z }, stage.width, stage.height))
  }

  const previewSource = preview === null
    ? undefined
    : sources.find(source => source.id === preview.sourceId) ?? view.library.find(source => source.id === preview.sourceId)

  const sourcesHref = deepLinkHref({
    notebookId,
    view: 'sources',
    ...(preview === null ? {} : { sourceId: preview.sourceId, page: preview.page }),
    ...(preview?.snippet === undefined
      ? {}
      : {
          quote: preview.snippet.text,
          ...(preview.snippet.fingerprint === undefined ? {} : { citationFingerprint: preview.snippet.fingerprint }),
        }),
  })
  const workspaceHref = deepLinkHref({
    notebookId,
    view: 'workspace',
    ...(rightView.kind === 'note' && rightView.noteId !== undefined
      ? { noteId: rightView.noteId }
      : rightView.kind === 'notes' || (rightView.kind === 'note' && rightView.draft !== undefined)
        ? { app: 'notes' as const }
        : {}),
  })

  const openCitation = (citation: Citation): void => {
    const source = sources.find(item => item.id === citation.sourceId) ?? view.library.find(item => item.id === citation.sourceId)
    setPreview({ sourceId: citation.sourceId, page: citation.page, snippet: citation })
    showSide('left')
    if (source === undefined || !source.available) setNotice(t('notebook.citationUnavailable'))
    else if (source.fingerprint !== undefined && citation.fingerprint === undefined) setNotice(t('notebook.citationVersionUnknown'))
    else if (citation.fingerprint !== undefined && source.fingerprint !== undefined && citation.fingerprint !== source.fingerprint) setNotice(t('notebook.citationMoved'))
  }

  const toggleSelected = (id: string): void => {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const changeMode = async (mode: ChatMode): Promise<void> => {
    await api.setMode(notebookId, mode)
    await refreshView()
  }

  const saveDraft = (draft: NoteInput): void => {
    setRightView({ kind: 'note', draft })
    showSide('right')
    setNotice(null)
  }

  const removeSource = async (source: SourceInfo): Promise<void> => {
    try {
      await api.removeSource(notebookId, source.id)
      await refreshView()
      broadcastNotebookChange(notebookId, ['sources'])
      if (preview?.sourceId === source.id) setPreview(null)
      setNotice(null)
    } catch (cause: unknown) {
      setNotice(messageOf(cause))
    }
  }

  const relocate = async (source: SourceInfo, path: string): Promise<void> => {
    await api.relocateSource(source.id, path)
    forgetDocument(source.id)
    setExtraction(previous => {
      const next = { ...previous }
      delete next[source.id]
      return next
    })
    running.current = new Set([...running.current].filter(key => !key.startsWith(`${source.id}:`)))
    runs.current.delete(source.id)
    await refreshView()
    broadcastNotebookChange(notebookId, ['sources'])
  }

  const openStandaloneCitation = (citation: Citation): void => {
    setStandaloneView('sources')
    setReturnToWorkspace(true)
    setPreview({ sourceId: citation.sourceId, page: citation.page, snippet: citation })
    replaceDeepLink({
      notebookId,
      view: 'sources',
      sourceId: citation.sourceId,
      page: citation.page,
      quote: citation.text,
      ...(citation.fingerprint === undefined ? {} : { citationFingerprint: citation.fingerprint }),
      ...(rightView.kind === 'note' && rightView.noteId !== undefined ? { fromNoteId: rightView.noteId } : {}),
    })
    const source = sources.find(item => item.id === citation.sourceId) ?? view.library.find(item => item.id === citation.sourceId)
    if (source === undefined || !source.available) setNotice(t('notebook.citationUnavailable'))
    else if (source.fingerprint !== undefined && citation.fingerprint === undefined) setNotice(t('notebook.citationVersionUnknown'))
    else if (citation.fingerprint !== undefined && source.fingerprint !== undefined && citation.fingerprint !== source.fingerprint) setNotice(t('notebook.citationMoved'))
  }

  const backToWorkspace = (): void => {
    setStandaloneView('workspace')
    setReturnToWorkspace(false)
    replaceDeepLink({
      notebookId,
      view: 'workspace',
      ...(rightView.kind === 'note' && rightView.noteId !== undefined
        ? { noteId: rightView.noteId }
        : rightView.kind === 'home' ? {} : { app: 'notes' as const }),
    })
  }

  if (standalone !== undefined && standalone.view !== undefined) {
    return createPortal(
      <div className="dshnb dshnb-notebook dshnb-standalone" ref={containerRef}>
        <header className="dshnb-notebook-head">
          <span className="dshnb-notebook-head-title">
            <NotebookIcon size={16} />
            {notebook.title} · {standaloneView === 'sources' ? t('notebook.standaloneSources') : t('notebook.standaloneWorkspace')}
          </span>
          <span className="dshnb-spacer" />
          <a
            className="dshnb-text-button"
            href={notebookHref(notebookId)}
            onClick={event => { event.preventDefault(); onOpenNotebook() }}
          >
            {t('notebook.openNotebook')}
          </a>
        </header>
        <div className="dshnb-standalone-body">
          <section hidden={standaloneView !== 'sources'} className="dshnb-pane dshnb-pane--left" aria-label={t('notebook.standaloneSources')}>
              <header className="dshnb-bar">
                <h2>{preview === null ? t('notebook.sources') : t('notebook.preview')}</h2>
                {returnToWorkspace && (
                  <button type="button" className="dshnb-text-button" onClick={backToWorkspace}>
                    <ChevronLeftIcon size={14} /> {t('notebook.backToWorkspace')}
                  </button>
                )}
              </header>
              <div className="dshnb-body">
                {preview !== null ? (
                  <div className="dshnb-preview">
                    <div className="dshnb-preview-head">
                      <button type="button" className="dshnb-text-button" onClick={() => setPreview(null)}>
                        <ChevronLeftIcon size={14} /> {t('notebook.previewBack')}
                      </button>
                      <span className="dshnb-muted dshnb-small">{previewSource?.name}</span>
                    </div>
                    {previewSource === undefined ? (
                      <div className="dshnb-empty">
                        <p>{t('notebook.citationUnavailable')}</p>
                        {preview.snippet !== undefined && <p className="dshnb-snippet-text">{preview.snippet.text}</p>}
                      </div>
                    ) : (
                      <PdfReader
                        t={t}
                        source={previewSource}
                        page={preview.page}
                        {...(preview.snippet === undefined ? {} : { snippet: preview.snippet })}
                        onPageChange={page => setPreview(current => current === null ? current : { ...current, page })}
                      />
                    )}
                  </div>
                ) : sources.length === 0 ? (
                  <>
                    <div className="dshnb-source-controls">
                      <button type="button" className="dshnb-text-button" onClick={() => { setActionError(null); setDialog('add') }}>
                        <PlusIcon size={14} /> {t('notebook.addSource')}
                      </button>
                    </div>
                    <p className="dshnb-empty-text">{t('notebook.noSources')}</p>
                  </>
                ) : (
                  <>
                    <div className="dshnb-source-controls">
                      <span className="dshnb-muted dshnb-small">{sources.length}</span>
                    </div>
                    <ul className="dshnb-list" aria-label={t('notebook.sources')}>
                      {sources.map(source => (
                        <li key={source.id} className="dshnb-source-row">
                          <button
                            type="button"
                            className="dshnb-item dshnb-source-open"
                            onClick={() => setPreview({ sourceId: source.id, page: 1 })}
                          >
                            {source.name}
                            <small className={source.available ? 'dshnb-muted' : 'dshnb-warn-text'}>
                              {source.available ? t('notebook.sources') : t('notebook.sourceUnavailable')}
                            </small>
                          </button>
                          {!source.available && (
                            <button
                              type="button"
                              className="dshnb-row-action"
                              title={t('home.relocate')}
                              onClick={() => { setRelocateTarget(source); setActionError(null); setDialog('relocate') }}
                            >
                              {t('home.relocate')}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
          </section>
          <section hidden={standaloneView !== 'workspace'} className="dshnb-pane dshnb-pane--right" aria-label={t('notebook.standaloneWorkspace')}>
              <header className="dshnb-bar">
                <h2>{t('notebook.workspace')}</h2>
              </header>
              <div className="dshnb-body">
                <WorkspacePane
                  t={t}
                  api={api}
                  view={view}
                  rightView={rightView}
                  onRightView={setRightView}
                  onRefresh={refreshView}
                  onRefreshSilently={syncView}
                  onNotebookChanged={categories => broadcastNotebookChange(notebookId, categories)}
                  onOpenCitation={openStandaloneCitation}
                  onNotice={setNotice}
                />
              </div>
          </section>
        </div>
        {notice !== null && <div className="dshnb-toast" role="status">{notice}</div>}
        {dialog === 'relocate' && relocateTarget !== null && (
          <StringDialog
            t={t}
            title={t('notebook.relocateTitle')}
            label={t('home.pathPrompt')}
            initial={relocateTarget.path}
            hint={t('notebook.relocateHint')}
            confirmLabel={t('home.relocate')}
            error={actionError}
            onClose={() => setDialog(null)}
            onConfirm={async value => {
              setActionError(null)
              try {
                await relocate(relocateTarget, value)
                setDialog(null)
              } catch (cause: unknown) {
                setActionError(messageOf(cause))
              }
            }}
          />
        )}
      </div>,
      document.body,
    )
  }

  return (
    <div className="dshnb dshnb-notebook" ref={containerRef}>
      <header className="dshnb-notebook-head">
        <button type="button" className="dshnb-text-button" onClick={onBack}><BackIcon size={14} /> {t('notebook.backHome')}</button>
        <span className="dshnb-notebook-head-title"><NotebookIcon size={16} /> {notebook.title}</span>
        <span className="dshnb-spacer" />
        {notebook.workspace.status !== 'registered' && (
          <span className="dshnb-badge dshnb-badge--warn">{t('home.workspacePending')}</span>
        )}
        <button type="button" className="dshnb-text-button" onClick={() => { setActionError(null); setDialog('rename') }}>{t('notebook.rename')}</button>
      </header>

      <div
        className="dshnb-layout"
        ref={layoutRef}
        data-left-mode={leftMode}
        data-right-mode={rightMode}
        style={{
          '--nb-left-width': `${display.left}px`,
          '--nb-right-width': `${display.right}px`,
          '--nb-float-left-x': `${leftFloat?.x ?? 0}px`,
          '--nb-float-left-y': `${leftFloat?.y ?? 0}px`,
          '--nb-float-left-width': `${leftFloat?.width ?? 0}px`,
          '--nb-float-left-height': `${leftFloat?.height ?? 0}px`,
          '--nb-float-left-layer': String(leftFloat?.z ?? 1),
          '--nb-float-right-x': `${rightFloat?.x ?? 0}px`,
          '--nb-float-right-y': `${rightFloat?.y ?? 0}px`,
          '--nb-float-right-width': `${rightFloat?.width ?? 0}px`,
          '--nb-float-right-height': `${rightFloat?.height ?? 0}px`,
          '--nb-float-right-layer': String(rightFloat?.z ?? 1),
        } as CSSProperties}
      >
        <aside
          className="dshnb-pane dshnb-pane--left"
          aria-label={t('notebook.sources')}
          onPointerDown={() => raiseFloat('left')}
          onFocusCapture={() => raiseFloat('left')}
        >
          <header className="dshnb-bar" onPointerDown={event => beginFloatDrag('left', event)}>
            <h2>{preview === null ? t('notebook.sources') : t('notebook.preview')}</h2>
            {leftMode === 'collapsed' ? (
              <button
                type="button"
                className="dshnb-toggle"
                aria-expanded={false}
                aria-controls="dshnb-sources"
                aria-label={t('notebook.expand')}
                onClick={() => toggleCollapse('left')}
              >
                {t('notebook.expand')}
              </button>
            ) : (
              <div className="dshnb-pane-actions">
                {leftMode === 'floating' && (
                  <button
                    type="button"
                    className="dshnb-toggle dshnb-move"
                    aria-label={t('notebook.moveFloat')}
                    title={t('notebook.moveFloat')}
                    onKeyDown={event => {
                      const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key]
                      if (delta === undefined) return
                      event.preventDefault()
                      nudgeFloat('left', delta[0] as number, delta[1] as number)
                    }}
                  >
                    <MoveIcon />
                  </button>
                )}
                <button type="button" className="dshnb-toggle" onClick={() => toggleFloat('left')}>
                  {leftMode === 'floating' ? t('notebook.dock') : t('notebook.popOut')}
                </button>
                <a
                  className="dshnb-toggle dshnb-external"
                  href={sourcesHref}
                  target="_blank"
                  rel="noopener"
                  aria-label={t('notebook.openTab')}
                  title={t('notebook.openTab')}
                >
                  <ExternalLinkIcon />
                </a>
                <button
                  type="button"
                  className="dshnb-toggle"
                  aria-expanded
                  aria-controls="dshnb-sources"
                  aria-label={t('notebook.collapse')}
                  onClick={() => toggleCollapse('left')}
                >
                  {t('notebook.collapse')}
                </button>
              </div>
            )}
          </header>
          <div className="dshnb-body" id="dshnb-sources">
            {preview !== null ? (
              <div className="dshnb-preview">
                <div className="dshnb-preview-head">
                  <button type="button" className="dshnb-text-button" onClick={() => setPreview(null)}>
                    <ChevronLeftIcon size={14} /> {t('notebook.previewBack')}
                  </button>
                  <span className="dshnb-muted dshnb-small">{previewSource?.name}</span>
                </div>
                {previewSource === undefined ? (
                  <div className="dshnb-empty">
                    <p>{t('notebook.citationUnavailable')}</p>
                    {preview.snippet !== undefined && <p className="dshnb-snippet-text">{preview.snippet.text}</p>}
                  </div>
                ) : (
                  <PdfReader
                    t={t}
                    source={previewSource}
                    page={preview.page}
                    {...(preview.snippet === undefined ? {} : { snippet: preview.snippet })}
                    onPageChange={page => setPreview(current => current === null ? current : { ...current, page })}
                  />
                )}
              </div>
            ) : sources.length === 0 ? (
              <>
                <div className="dshnb-source-controls">
                  <button type="button" className="dshnb-text-button" onClick={() => { setActionError(null); setDialog('add') }}>
                    <PlusIcon size={14} /> {t('notebook.addSource')}
                  </button>
                </div>
                <p className="dshnb-empty-text">{t('notebook.noSources')}</p>
              </>
            ) : (
              <>
                <div className="dshnb-source-controls">
                  <button type="button" className="dshnb-text-button" onClick={() => { setActionError(null); setDialog('add') }}>
                    <PlusIcon size={14} /> {t('notebook.addSource')}
                  </button>
                  <button type="button" className="dshnb-text-button" onClick={() => setSelected(new Set(sources.map(source => source.id)))}>{t('notebook.selectAll')}</button>
                  <button type="button" className="dshnb-text-button" onClick={() => setSelected(new Set())}>{t('notebook.selectNone')}</button>
                  <span className="dshnb-spacer" />
                  <span className="dshnb-muted dshnb-small">{selected.size}/{sources.length}</span>
                </div>
                <ul className="dshnb-list" aria-label={t('notebook.sources')}>
                  {sources.map(source => {
                    const state = extraction[source.id]
                    return (
                      <li key={source.id} className="dshnb-source-row">
                        <input
                          type="checkbox"
                          checked={selected.has(source.id)}
                          aria-label={source.name}
                          onChange={() => toggleSelected(source.id)}
                        />
                        <button
                          type="button"
                          className="dshnb-item dshnb-source-open"
                          onClick={() => { setPreview({ sourceId: source.id, page: 1 }); showSide('left') }}
                        >
                          {source.name}
                          <small className={source.available ? 'dshnb-muted' : 'dshnb-warn-text'}>
                            {source.available ? t('notebook.sources') : t('notebook.sourceUnavailable')}
                            {state?.status === 'loading' ? ` · ${t('notebook.extracting')}` : ''}
                            {state?.status === 'empty' ? ` · ${t('notebook.textUnavailable')}` : ''}
                            {state?.status === 'error' ? ` · ${t('notebook.textUnavailable')}` : ''}
                          </small>
                        </button>
                        {state?.status === 'error' && (
                          <button
                            type="button"
                            className="dshnb-row-action"
                            title={t('notebook.retryExtraction')}
                            onClick={() => startExtraction(source)}
                          >
                            {t('notebook.retryExtraction')}
                          </button>
                        )}
                        {!source.available && (
                          <button
                            type="button"
                            className="dshnb-row-action"
                            title={t('home.relocate')}
                            onClick={() => { setRelocateTarget(source); setActionError(null); setDialog('relocate') }}
                          >
                            {t('home.relocate')}
                          </button>
                        )}
                        <button type="button" className="dshnb-row-action" onClick={() => void removeSource(source)} title={t('notebook.removeSource')}>
                          ×
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
          {leftMode === 'floating' && (
            <button
              type="button"
              className="dshnb-float-size"
              aria-label={t('notebook.resizeFloat')}
              title={t('notebook.resizeFloat')}
              onPointerDown={event => beginFloatResize('left', event)}
              onKeyDown={event => {
                const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key]
                if (delta === undefined) return
                event.preventDefault()
                resizeFloat('left', delta[0] as number, delta[1] as number)
              }}
            >
              <ResizeIcon />
            </button>
          )}
        </aside>

        <button
          type="button"
          className="dshnb-grip dshnb-grip--left"
          aria-label={t('notebook.resizeSources')}
          onPointerDown={event => drag('left', event)}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft') { event.preventDefault(); keyAdjust('left', -16) }
            if (event.key === 'ArrowRight') { event.preventDefault(); keyAdjust('left', 16) }
          }}
        />

        <section className="dshnb-pane dshnb-pane--chat" aria-label={t('notebook.chat')}>
          <ChatPane
            t={t}
            api={api}
            {...(sessions === undefined ? {} : { sessions })}
            view={view}
            selectedIds={selected}
            extraction={extraction}
            onMode={changeMode}
            onRefresh={refreshView}
            onOpenCitation={openCitation}
            onSaveNote={saveDraft}
            onNotice={setNotice}
          />
        </section>

        <button
          type="button"
          className="dshnb-grip dshnb-grip--right"
          aria-label={t('notebook.resizeWorkspace')}
          onPointerDown={event => drag('right', event)}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft') { event.preventDefault(); keyAdjust('right', -16) }
            if (event.key === 'ArrowRight') { event.preventDefault(); keyAdjust('right', 16) }
          }}
        />

        <aside
          className="dshnb-pane dshnb-pane--right"
          aria-label={t('notebook.workspace')}
          onPointerDown={() => raiseFloat('right')}
          onFocusCapture={() => raiseFloat('right')}
        >
          <header className="dshnb-bar" onPointerDown={event => beginFloatDrag('right', event)}>
            <h2>{t('notebook.workspace')}</h2>
            {rightMode === 'collapsed' ? (
              <button
                type="button"
                className="dshnb-toggle"
                aria-expanded={false}
                aria-controls="dshnb-workspace"
                aria-label={t('notebook.expand')}
                onClick={() => toggleCollapse('right')}
              >
                {t('notebook.expand')}
              </button>
            ) : (
              <div className="dshnb-pane-actions">
                {rightMode === 'floating' && (
                  <button
                    type="button"
                    className="dshnb-toggle dshnb-move"
                    aria-label={t('notebook.moveFloat')}
                    title={t('notebook.moveFloat')}
                    onKeyDown={event => {
                      const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key]
                      if (delta === undefined) return
                      event.preventDefault()
                      nudgeFloat('right', delta[0] as number, delta[1] as number)
                    }}
                  >
                    <MoveIcon />
                  </button>
                )}
                <button type="button" className="dshnb-toggle" onClick={() => toggleFloat('right')}>
                  {rightMode === 'floating' ? t('notebook.dock') : t('notebook.popOut')}
                </button>
                <a
                  className="dshnb-toggle dshnb-external"
                  href={workspaceHref}
                  target="_blank"
                  rel="noopener"
                  aria-label={t('notebook.openTab')}
                  title={t('notebook.openTab')}
                >
                  <ExternalLinkIcon />
                </a>
                <button
                  type="button"
                  className="dshnb-toggle"
                  aria-expanded
                  aria-controls="dshnb-workspace"
                  aria-label={t('notebook.collapse')}
                  onClick={() => toggleCollapse('right')}
                >
                  {t('notebook.collapse')}
                </button>
              </div>
            )}
          </header>
          <div className="dshnb-body" id="dshnb-workspace">
            <WorkspacePane
              t={t}
              api={api}
              view={view}
              rightView={rightView}
              onRightView={setRightView}
              onRefresh={refreshView}
              onRefreshSilently={syncView}
              onNotebookChanged={categories => broadcastNotebookChange(notebookId, categories)}
              onOpenCitation={openCitation}
              onNotice={setNotice}
            />
          </div>
          {rightMode === 'floating' && (
            <button
              type="button"
              className="dshnb-float-size"
              aria-label={t('notebook.resizeFloat')}
              title={t('notebook.resizeFloat')}
              onPointerDown={event => beginFloatResize('right', event)}
              onKeyDown={event => {
                const delta = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[event.key]
                if (delta === undefined) return
                event.preventDefault()
                resizeFloat('right', delta[0] as number, delta[1] as number)
              }}
            >
              <ResizeIcon />
            </button>
          )}
        </aside>
      </div>

      {notice !== null && <div className="dshnb-toast" role="status">{notice}</div>}

      {dialog === 'add' && (
        <AddSourceDialog
          t={t}
          sources={view.library}
          existing={new Set(sources.map(source => source.id))}
          onClose={() => setDialog(null)}
          onAdd={async source => {
            try {
              await api.addSource(notebookId, source.id)
              await refreshView()
              broadcastNotebookChange(notebookId, ['sources'])
              setSelected(previous => new Set([...previous, source.id]))
              setDialog(null)
            } catch (cause: unknown) {
              setActionError(messageOf(cause))
            }
          }}
          error={actionError}
        />
      )}
      {dialog === 'rename' && (
        <StringDialog
          t={t}
          title={t('notebook.rename')}
          label={t('notebook.enterTitle')}
          initial={notebook.title}
          confirmLabel={t('notebook.rename')}
          error={actionError}
          onClose={() => setDialog(null)}
          onConfirm={async value => {
            setActionError(null)
            try {
              await api.renameNotebook(notebookId, value)
              await refreshView()
              setDialog(null)
            } catch (cause: unknown) {
              setActionError(messageOf(cause))
            }
          }}
        />
      )}
      {dialog === 'relocate' && relocateTarget !== null && (
        <StringDialog
          t={t}
          title={t('notebook.relocateTitle')}
          label={t('home.pathPrompt')}
          initial={relocateTarget.path}
          hint={t('notebook.relocateHint')}
          confirmLabel={t('home.relocate')}
          error={actionError}
          onClose={() => setDialog(null)}
          onConfirm={async value => {
            setActionError(null)
            try {
              await relocate(relocateTarget, value)
              setDialog(null)
            } catch (cause: unknown) {
              setActionError(messageOf(cause))
            }
          }}
        />
      )}
    </div>
  )
}

interface AddSourceDialogProps {
  readonly t: Translate
  readonly sources: readonly SourceInfo[]
  readonly existing: ReadonlySet<string>
  readonly error: string | null
  readonly onClose: () => void
  readonly onAdd: (source: SourceInfo) => Promise<void>
}

function AddSourceDialog({ t, sources, existing, error, onClose, onAdd }: AddSourceDialogProps): ReactElement | null {
  const available = sources.filter(source => !existing.has(source.id))
  const [busy, setBusy] = useState<string | null>(null)
  return (
    <div className="dshnb-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <section className="dshnb-modal" role="dialog" aria-modal="true" aria-label={t('notebook.addSource')}>
        <h2>{t('notebook.addSource')}</h2>
        {available.length === 0 ? (
          <p className="dshnb-muted">{t('home.libraryEmpty')}</p>
        ) : (
          <ul className="dshnb-list">
            {available.map(source => (
              <li key={source.id}>
                <button
                  type="button"
                  className="dshnb-item"
                  disabled={busy !== null}
                  onClick={() => {
                    setBusy(source.id)
                    void onAdd(source).finally(() => setBusy(null))
                  }}
                >
                  {source.name}
                  <small className={source.available ? 'dshnb-muted' : 'dshnb-warn-text'}>
                    {source.available ? source.path : t('notebook.sourceUnavailable')}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        )}
        {error !== null && <p className="dshnb-error" role="alert">{error}</p>}
        <div className="dshnb-actions dshnb-actions--end">
          <button type="button" className="dshnb-text-button" onClick={onClose}>{t('common.close')}</button>
        </div>
      </section>
    </div>
  )
}

interface StringDialogProps {
  readonly t: Translate
  readonly title: string
  readonly label: string
  readonly initial: string
  readonly confirmLabel: string
  readonly error: string | null
  readonly hint?: string
  readonly onClose: () => void
  readonly onConfirm: (value: string) => Promise<void>
}

function StringDialog({ t, title, label, initial, confirmLabel, error, hint, onClose, onConfirm }: StringDialogProps): ReactElement | null {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  return (
    <div className="dshnb-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <form
        className="dshnb-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={event => {
          event.preventDefault()
          if (value.trim() === '' || busy) return
          setBusy(true)
          void onConfirm(value).finally(() => setBusy(false))
        }}
      >
        <h2>{title}</h2>
        {hint !== undefined && <p className="dshnb-muted">{hint}</p>}
        <label className="dshnb-field">
          <span>{label}</span>
          <input type="text" autoFocus value={value} spellCheck={false} onChange={event => setValue(event.target.value)} />
        </label>
        {error !== null && <p className="dshnb-error" role="alert">{error}</p>}
        <div className="dshnb-actions dshnb-actions--end">
          <button type="button" className="dshnb-text-button" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="dshnb-primary" disabled={busy || value.trim() === ''}>{confirmLabel}</button>
        </div>
      </form>
    </div>
  )
}

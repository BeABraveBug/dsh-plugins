import type { ReactElement } from 'react'
import { useEffect, useRef, useState } from 'react'
import { NotebookError, type Citation, type Note, type NoteInput, type NotebookApi, type NotebookView } from './api.ts'
import { shouldApplySavedVersion, type NotebookChangeCategory } from './sync.ts'
import type { Translate } from './i18n.ts'
import { BackIcon, NoteIcon, PlusIcon } from './icons.tsx'

export type WorkspaceView =
  | { readonly kind: 'home' }
  | { readonly kind: 'notes' }
  | { readonly kind: 'note'; readonly noteId?: string; readonly draft?: NoteInput }

interface WorkspacePaneProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly view: NotebookView
  readonly rightView: WorkspaceView
  readonly onRightView: (view: WorkspaceView) => void
  readonly onRefresh: () => Promise<void>
  readonly onRefreshSilently: () => Promise<void>
  readonly onNotebookChanged: (categories: readonly NotebookChangeCategory[]) => void
  readonly onOpenCitation: (citation: Citation) => void
  readonly onNotice: (message: string | null) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Workspace home, the Notes app, and one note editor. */
export function WorkspacePane({
  t, api, view, rightView, onRightView, onRefresh, onRefreshSilently, onNotebookChanged, onOpenCitation, onNotice,
}: WorkspacePaneProps): ReactElement | null {
  const notes = view.notebook.notes
  if (rightView.kind === 'note') {
    const existing = rightView.noteId === undefined ? undefined : notes.find(note => note.id === rightView.noteId)
    if (rightView.noteId !== undefined && existing === undefined) {
      return (
        <div className="dshnb-pane-body">
          <div className="dshnb-subhead">
            <button type="button" className="dshnb-text-button" onClick={() => onRightView({ kind: 'notes' })}><BackIcon size={14} /> {t('common.back')}</button>
          </div>
          <p className="dshnb-muted">{t('home.empty')}</p>
        </div>
      )
    }
    return (
      <NoteEditor
        key={existing?.id ?? 'draft'}
        t={t}
        api={api}
        notebookId={view.notebook.id}
        note={existing}
        draft={rightView.draft}
        onBack={() => onRightView({ kind: 'notes' })}
        onSaved={async () => {
          await onRefresh()
          onNotebookChanged(['notes'])
          onRightView({ kind: 'home' })
          onNotice(t('notebook.noteSaved'))
        }}
        onRefreshSilently={onRefreshSilently}
        onOpenCitation={onOpenCitation}
      />
    )
  }
  if (rightView.kind === 'notes') {
    return (
      <div className="dshnb-pane-body">
        <div className="dshnb-subhead">
          <button type="button" className="dshnb-text-button" onClick={() => onRightView({ kind: 'home' })}><BackIcon size={14} /> {t('common.back')}</button>
          <span className="dshnb-spacer" />
          <button type="button" className="dshnb-text-button" onClick={() => { onNotice(null); onRightView({ kind: 'note', draft: { title: '', body: '', citations: [] } }) }}>
            <PlusIcon size={14} /> {t('notebook.newNote')}
          </button>
        </div>
        {notes.length === 0 ? (
          <p className="dshnb-empty-text">{t('notebook.noNotes')}</p>
        ) : (
          <ul className="dshnb-list">
            {notes.map(note => (
              <li key={note.id}>
                <button type="button" className="dshnb-item" onClick={() => { onNotice(null); onRightView({ kind: 'note', noteId: note.id }) }}>
                  {note.title}
                  <small className="dshnb-muted">{note.citations.length} {t('notebook.citations')}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  return (
    <div className="dshnb-pane-body">
      <div className="dshnb-app-grid" aria-label={t('notebook.assets')}>
        <button type="button" className="dshnb-tile" onClick={() => onRightView({ kind: 'notes' })}>
          <NoteIcon size={20} />
          <span>{t('notebook.notes')}</span>
        </button>
      </div>
      <section className="dshnb-assets" aria-labelledby="dshnb-assets-title">
        <h3 id="dshnb-assets-title">{t('notebook.assets')}</h3>
        {notes.length === 0 ? (
          <p className="dshnb-empty-text">{t('notebook.noNotes')}</p>
        ) : (
          <ul className="dshnb-list">
            {notes.map(note => (
              <li key={note.id}>
                <button type="button" className="dshnb-item" onClick={() => { onNotice(null); onRightView({ kind: 'note', noteId: note.id }) }}>
                  {note.title}
                  <small className="dshnb-muted">{t('notebook.notes')}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

interface NoteEditorProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly notebookId: string
  readonly note?: Note
  readonly draft?: NoteInput
  readonly onBack: () => void
  readonly onSaved: (note: Note) => Promise<void>
  readonly onRefreshSilently: () => Promise<void>
  readonly onOpenCitation: (citation: Citation) => void
}

function NoteEditor({ t, api, notebookId, note, draft, onBack, onSaved, onRefreshSilently, onOpenCitation }: NoteEditorProps): ReactElement | null {
  const initialTitle = note?.title ?? draft?.title ?? ''
  const initialBody = note?.body ?? draft?.body ?? ''
  const initialCitations = note?.citations ?? draft?.citations ?? []
  const [title, setTitle] = useState(initialTitle)
  const [body, setBody] = useState(initialBody)
  const [citations, setCitations] = useState<readonly Citation[]>(initialCitations)
  const baseline = useRef({ version: note?.version ?? 0, title: initialTitle, body: initialBody })
  const latestSeen = useRef(note?.version ?? 0)
  if (note !== undefined) latestSeen.current = Math.max(latestSeen.current, note.version)
  const [external, setExternal] = useState<Note | null>(null)
  const [showSaved, setShowSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [conflictBusy, setConflictBusy] = useState(false)
  const [conflictError, setConflictError] = useState<string | null>(null)

  useEffect(() => {
    if (note !== undefined) return
    const nextTitle = draft?.title ?? ''
    const nextBody = draft?.body ?? ''
    setTitle(nextTitle)
    setBody(nextBody)
    setCitations(draft?.citations ?? [])
    baseline.current = { version: 0, title: nextTitle, body: nextBody }
    latestSeen.current = 0
    setExternal(null)
  }, [note?.id, draft])

  useEffect(() => {
    if (note === undefined || note.version === baseline.current.version) return
    if (!shouldApplySavedVersion(latestSeen.current, note.version)) return
    const dirty = title !== baseline.current.title || body !== baseline.current.body
    if (dirty) {
      setExternal(note)
      return
    }
    setTitle(note.title)
    setBody(note.body)
    setCitations(note.citations)
    baseline.current = { version: note.version, title: note.title, body: note.body }
    setExternal(null)
    setSaved(false)
  }, [note?.id, note?.version])

  const loadSavedVersion = async (): Promise<void> => {
    if (note === undefined) return
    setConflictBusy(true)
    setConflictError(null)
    try {
      const next = await api.getNotebook(notebookId)
      const saved = next.notebook.notes.find(item => item.id === note.id)
      if (saved === undefined) {
        setConflictError(t('notebook.savedVersionUnavailable'))
        return
      }
      if (!shouldApplySavedVersion(latestSeen.current, saved.version)) return
      latestSeen.current = saved.version
      setExternal(saved)
      void onRefreshSilently()
    } catch (cause: unknown) {
      setConflictError(messageOf(cause))
    } finally {
      setConflictBusy(false)
    }
  }

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      const result = await api.saveNote(notebookId, {
        ...(note === undefined ? {} : { id: note.id, baseVersion: baseline.current.version }),
        title: title.trim(),
        body,
        citations,
      })
      setSaved(true)
      await onSaved(result)
    } catch (cause: unknown) {
      if (cause instanceof NotebookError && cause.code === 'notebook/note-conflict') {
        setError(t('notebook.noteConflict'))
        setConflict(true)
        await loadSavedVersion()
      } else {
        setError(messageOf(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  const adoptSaved = (): void => {
    if (external === null) return
    setTitle(external.title)
    setBody(external.body)
    setCitations(external.citations)
    baseline.current = { version: external.version, title: external.title, body: external.body }
    latestSeen.current = Math.max(latestSeen.current, external.version)
    setExternal(null)
    setShowSaved(false)
    setError(null)
    setConflict(false)
    setConflictError(null)
  }

  return (
    <div className="dshnb-pane-body dshnb-note-editor">
      <div className="dshnb-subhead">
        <button type="button" className="dshnb-text-button" onClick={onBack}><BackIcon size={14} /> {t('common.back')}</button>
        <span className="dshnb-spacer" />
        {saved && <span className="dshnb-muted dshnb-small">{t('notebook.noteSaved')}</span>}
        <button type="button" className="dshnb-primary" disabled={busy} onClick={() => void save()}>
          {busy ? t('notebook.savingNote') : t('common.save')}
        </button>
      </div>
      {(external !== null || conflict) && (
        <div className="dshnb-note-update" role="status">
          <span>{t('notebook.noteUpdatedElsewhere')}</span>
          {external !== null ? (
            <button type="button" className="dshnb-text-button" onClick={() => setShowSaved(true)}>
              {t('notebook.viewSavedVersion')}
            </button>
          ) : (
            <button type="button" className="dshnb-text-button" disabled={conflictBusy} onClick={() => void loadSavedVersion()}>
              {conflictBusy ? t('notebook.savedVersionLoading') : t('notebook.retrySavedVersion')}
            </button>
          )}
        </div>
      )}
      {conflictError !== null && <p className="dshnb-error" role="alert">{conflictError}</p>}
      <input
        className="dshnb-note-title"
        type="text"
        aria-label={t('notebook.noteTitle')}
        placeholder={t('notebook.noteTitle')}
        value={title}
        onChange={event => setTitle(event.target.value)}
      />
      <textarea
        className="dshnb-note-body"
        aria-label={t('notebook.noteBody')}
        placeholder={t('notebook.noteBody')}
        value={body}
        onChange={event => setBody(event.target.value)}
      />
      {citations.length > 0 && (
        <section className="dshnb-note-citations" aria-label={t('notebook.citations')}>
          <h3>{t('notebook.citations')}</h3>
          <div className="dshnb-citations">
            {citations.map((citation, index) => (
              <button
                key={`${citation.sourceId}:${citation.page}:${index}`}
                type="button"
                className="dshnb-citation"
                onClick={() => onOpenCitation(citation)}
              >
                {citation.sourceName} · {t('notebook.citationPage').replace('{page}', String(citation.page))}
                {citation.fingerprint === undefined && <span className="dshnb-warn-text"> · {t('notebook.citationVersionCheck')}</span>}
              </button>
            ))}
          </div>
        </section>
      )}
      {error !== null && <p className="dshnb-error" role="alert">{error}</p>}
      {showSaved && external !== null && (
        <div
          className="dshnb-modal-backdrop"
          role="presentation"
          onMouseDown={event => { if (event.target === event.currentTarget) setShowSaved(false) }}
        >
          <section className="dshnb-modal dshnb-note-conflict" role="dialog" aria-modal="true" aria-label={t('notebook.savedVersion')}>
            <h2>{t('notebook.savedVersion')}</h2>
            <h3 className="dshnb-note-conflict-title">{external.title}</h3>
            <pre className="dshnb-note-conflict-body">{external.body}</pre>
            <div className="dshnb-actions dshnb-actions--end">
              <button type="button" className="dshnb-text-button" onClick={() => setShowSaved(false)}>
                {t('notebook.backToDraft')}
              </button>
              <button type="button" className="dshnb-primary" onClick={adoptSaved}>
                {t('notebook.useSavedVersion')}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

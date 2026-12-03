import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { BrowseResult, NotebookApi, NotebookSummary, SourceInfo } from './api.ts'
import type { Translate } from './i18n.ts'
import { BackIcon, BookIcon, NotebookIcon, PlusIcon, SearchIcon } from './icons.tsx'

interface HomeScreenProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly onOpen: (id: string) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Notebook list and global PDF library. */
export function HomeScreen({ t, api, onOpen }: HomeScreenProps): ReactElement | null {
  const [tab, setTab] = useState<'notebooks' | 'library'>('notebooks')
  const [notebooks, setNotebooks] = useState<NotebookSummary[]>([])
  const [recordErrors, setRecordErrors] = useState<readonly { id: string; message: string }[]>([])
  const [sources, setSources] = useState<SourceInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<'new' | 'library' | 'rename' | 'relocate' | null>(null)
  const [renameTarget, setRenameTarget] = useState<NotebookSummary | null>(null)
  const [relocateTarget, setRelocateTarget] = useState<SourceInfo | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const refresh = async (): Promise<void> => {
    try {
      const [list, library] = await Promise.all([api.listNotebooks(), api.listSources()])
      setNotebooks([...list.items])
      setRecordErrors(list.errors)
      setSources(library)
      setError(null)
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void refresh() }, [])

  const filtered = notebooks.filter(notebook =>
    query.trim() === '' || notebook.title.toLowerCase().includes(query.trim().toLowerCase()))

  return (
    <div className="dshnb dshnb-home">
      <header className="dshnb-home-header">
        <div className="dshnb-brand">
          <span className="dshnb-brand-icon"><NotebookIcon size={22} /></span>
          <div>
            <h1>{t('home.title')}</h1>
            <p className="dshnb-muted">{t('panel.guide')}</p>
          </div>
        </div>
        <div className="dshnb-home-tabs" role="tablist" aria-label={t('home.title')}>
          <button type="button" role="tab" aria-selected={tab === 'notebooks'} className={tab === 'notebooks' ? 'is-active' : ''} onClick={() => setTab('notebooks')}>
            {t('home.title')}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'is-active' : ''} onClick={() => setTab('library')}>
            {t('home.library')}
          </button>
        </div>
      </header>

      <main className="dshnb-home-body">
        {loading ? (
          <p className="dshnb-muted">{t('home.loading')}</p>
        ) : error !== null ? (
          <div className="dshnb-banner dshnb-banner--error" role="alert">
            <p>{error}</p>
            <button type="button" className="dshnb-text-button" onClick={() => void refresh()}>{t('home.retry')}</button>
          </div>
        ) : tab === 'notebooks' ? (
          <>
            <div className="dshnb-toolbar">
              <label className="dshnb-search">
                <SearchIcon />
                <input type="search" aria-label={t('home.search')} placeholder={t('home.search')} value={query} onChange={event => setQuery(event.target.value)} />
              </label>
              <span className="dshnb-spacer" />
              <button type="button" className="dshnb-primary" onClick={() => { setActionError(null); setDialog('new') }}>
                <PlusIcon /> {t('home.new')}
              </button>
            </div>
            {recordErrors.length > 0 && (
              <div className="dshnb-banner dshnb-banner--error" role="alert">
                <strong>{t('home.corrupt')}</strong>
                <ul>{recordErrors.map(entry => <li key={entry.id}>{entry.id}: {entry.message}</li>)}</ul>
              </div>
            )}
            {filtered.length === 0 ? (
              <div className="dshnb-empty">
                <p>{t('home.empty')}</p>
                <button type="button" className="dshnb-primary" onClick={() => { setActionError(null); setDialog('new') }}>{t('notebook.createFirst')}</button>
              </div>
            ) : (
              <ul className="dshnb-notebook-grid">
                {filtered.map(notebook => (
                  <li key={notebook.id} className="dshnb-notebook-card">
                    <button type="button" className="dshnb-notebook-main" onClick={() => onOpen(notebook.id)}>
                      <span className="dshnb-notebook-title">{notebook.title}</span>
                      <span className="dshnb-muted dshnb-small">
                        {notebook.sourceCount} {t('home.sources')} · {notebook.noteCount} {t('home.notes')}
                      </span>
                      {notebook.workspaceStatus === 'pending' && (
                        <span className="dshnb-badge dshnb-badge--warn">{t('home.workspacePending')}</span>
                      )}
                    </button>
                    <button type="button" className="dshnb-card-action" onClick={() => { setRenameTarget(notebook); setActionError(null); setDialog('rename') }}>
                      {t('home.rename')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <div className="dshnb-toolbar">
              <h2 className="dshnb-section-title">{t('home.library')}</h2>
              <span className="dshnb-spacer" />
              <button type="button" className="dshnb-primary" onClick={() => { setActionError(null); setDialog('library') }}>
                <PlusIcon /> {t('home.addPdf')}
              </button>
            </div>
            {sources.length === 0 ? (
              <div className="dshnb-empty"><p>{t('home.libraryEmpty')}</p></div>
            ) : (
              <ul className="dshnb-source-table" aria-label={t('home.library')}>
                {sources.map(source => (
                  <li key={source.id} className="dshnb-source-table-row">
                    <BookIcon />
                    <span className="dshnb-source-table-name">
                      <strong>{source.name}</strong>
                      <small className="dshnb-muted">{source.path}</small>
                    </span>
                    <span className={source.available ? 'dshnb-badge' : 'dshnb-badge dshnb-badge--warn'}>
                      {source.available ? t('home.available') : t('home.unavailable')}
                    </span>
                    {!source.available && (
                      <button type="button" className="dshnb-text-button" onClick={() => { setRelocateTarget(source); setActionError(null); setDialog('relocate') }}>
                        {t('home.relocate')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </main>

      {(dialog === 'new' || dialog === 'rename') && (
        <TextDialog
          t={t}
          title={dialog === 'new' ? t('home.createTitle') : t('home.rename')}
          label={dialog === 'new' ? t('home.name') : t('home.renamePrompt')}
          initial={dialog === 'rename' ? renameTarget?.title ?? '' : ''}
          confirmLabel={dialog === 'new' ? t('home.create') : t('home.rename')}
          error={actionError}
          onClose={() => setDialog(null)}
          onConfirm={async value => {
            setActionError(null)
            try {
              if (dialog === 'new') {
                const view = await api.createNotebook(value)
                onOpen(view.notebook.id)
              } else if (renameTarget !== null) {
                await api.renameNotebook(renameTarget.id, value)
                setDialog(null)
                await refresh()
              }
            } catch (cause: unknown) {
              setActionError(messageOf(cause))
            }
          }}
        />
      )}
      {dialog === 'relocate' && relocateTarget !== null && (
        <TextDialog
          t={t}
          title={t('notebook.relocateTitle')}
          label={t('home.pathPrompt')}
          initial={relocateTarget.path}
          confirmLabel={t('home.relocate')}
          error={actionError}
          hint={t('notebook.relocateHint')}
          onClose={() => setDialog(null)}
          onConfirm={async value => {
            setActionError(null)
            try {
              await api.relocateSource(relocateTarget.id, value)
              setDialog(null)
              await refresh()
            } catch (cause: unknown) {
              setActionError(messageOf(cause))
            }
          }}
        />
      )}
      {dialog === 'library' && (
        <LibraryDialog
          t={t}
          api={api}
          onClose={() => setDialog(null)}
          onAdded={() => { void refresh() }}
        />
      )}
    </div>
  )
}

interface TextDialogProps {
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

function TextDialog({ t, title, label, initial, confirmLabel, error, hint, onClose, onConfirm }: TextDialogProps): ReactElement | null {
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
          <input type="text" autoFocus value={value} onChange={event => setValue(event.target.value)} spellCheck={false} />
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

interface LibraryDialogProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly onClose: () => void
  readonly onAdded: () => void
}

function LibraryDialog({ t, api, onClose, onAdded }: LibraryDialogProps): ReactElement | null {
  const [listing, setListing] = useState<BrowseResult | null>(null)
  const [path, setPath] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [skipped, setSkipped] = useState<readonly { path: string; reason: string }[]>([])

  const open = async (target?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await api.browse(target)
      setListing(result)
      setPath(result.path)
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void open() }, [])

  const toggle = (file: string): void => {
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(file)) next.delete(file)
      else next.add(file)
      return next
    })
  }

  const add = async (): Promise<void> => {
    if (selected.size === 0) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.addSources([...selected])
      setSkipped(result.skipped)
      setSelected(new Set())
      if (result.added.length > 0) onAdded()
      if (result.skipped.length === 0) onClose()
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dshnb-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <section className="dshnb-modal dshnb-modal--wide" role="dialog" aria-modal="true" aria-label={t('home.addPdf')}>
        <h2>{t('home.addPdf')}</h2>
        <form
          className="dshnb-path-row"
          onSubmit={event => { event.preventDefault(); void open(path) }}
        >
          <input type="text" aria-label={t('setup.path')} value={path} spellCheck={false} onChange={event => setPath(event.target.value)} />
          <button type="submit" className="dshnb-text-button" disabled={busy}>{t('home.browse')}</button>
        </form>
        {error !== null && <p className="dshnb-error" role="alert">{error}</p>}
        {listing !== null && (
          <>
            <div className="dshnb-toolbar dshnb-toolbar--tight">
              <button type="button" className="dshnb-text-button" disabled={listing.parent === null} onClick={() => { if (listing.parent !== null) void open(listing.parent) }}>
                <BackIcon size={14} /> {t('common.back')}
              </button>
              <span className="dshnb-muted dshnb-small">{listing.entries.length} · {listing.truncated ? '…' : ''}</span>
              <span className="dshnb-spacer" />
              <span className="dshnb-muted dshnb-small">{t('home.selectedCount').replace('{count}', String(selected.size))}</span>
              <button type="button" className="dshnb-primary" disabled={busy || selected.size === 0} onClick={() => void add()}>{t('home.addSelected')}</button>
            </div>
            <ul className="dshnb-browser-list">
              {listing.entries.map(entry => entry.kind === 'directory' ? (
                <li key={entry.path}>
                  <button type="button" className="dshnb-browser-entry" onClick={() => void open(entry.path)}>
                    <span aria-hidden>📁</span> {entry.name}
                  </button>
                </li>
              ) : (
                <li key={entry.path}>
                  <label className={selected.has(entry.path) ? 'dshnb-browser-entry is-selected' : 'dshnb-browser-entry'}>
                    <input type="checkbox" checked={selected.has(entry.path)} onChange={() => toggle(entry.path)} />
                    <span>{entry.name}</span>
                    {entry.size !== undefined && <small className="dshnb-muted">{Math.max(1, Math.round(entry.size / 1024))} KB</small>}
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        {skipped.length > 0 && (
          <div className="dshnb-banner" role="status">
            <ul>{skipped.map(item => <li key={item.path}>{item.path}：{item.reason}</li>)}</ul>
          </div>
        )}
        <div className="dshnb-actions dshnb-actions--end">
          <button type="button" className="dshnb-text-button" onClick={onClose}>{t('common.close')}</button>
        </div>
      </section>
    </div>
  )
}

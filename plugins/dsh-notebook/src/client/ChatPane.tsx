import type { ReactElement } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChatMode, Citation, DshTurn, Evidence, NoteInput, NotebookApi, NotebookView, SourceInfo } from './api.ts'
import type { Translate } from './i18n.ts'
import { extractPages, selectEvidence, type ExtractionState } from './evidence.ts'
import { useDshChat, type SessionsServiceLike } from './dsh-session.ts'
import { BookIcon } from './icons.tsx'

interface ChatPaneProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly sessions?: SessionsServiceLike
  readonly view: NotebookView
  readonly selectedIds: ReadonlySet<string>
  readonly extraction: Readonly<Record<string, ExtractionState>>
  readonly onMode: (mode: ChatMode) => Promise<void>
  readonly onRefresh: () => Promise<void>
  readonly onOpenCitation: (citation: Citation) => void
  readonly onSaveNote: (draft: NoteInput) => void
  readonly onNotice: (message: string | null) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function citationsOfMessage(citations: readonly Citation[]): readonly Citation[] {
  return citations
}

/** Conversation pane for both the Notebook-owned and the native DSH session mode. */
export function ChatPane({
  t, api, sessions, view, selectedIds, extraction, onMode, onRefresh, onOpenCitation, onSaveNote, onNotice,
}: ChatPaneProps): ReactElement | null {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const mode = view.notebook.chats.mode
  const dsh = useDshChat(api, sessions, view, onRefresh)
  const selectedSources = view.sources.filter(source => selectedIds.has(source.id))
  const loading = selectedSources.filter(source => (extraction[source.id]?.status ?? 'idle') === 'loading').length
  const empty = selectedSources.filter(source => extraction[source.id]?.status === 'empty').length
  const failed = selectedSources.filter(source => extraction[source.id]?.status === 'error').length
  const readyPages = selectedSources.reduce((total, source) => {
    const state = extraction[source.id]
    if (state?.status !== 'ready') return total
    return total + (state.pages?.filter(page => page.text !== '').length ?? 0)
  }, 0)
  const notebookMessages = view.notebook.chats.notebook
  const lastErrorId = useMemo(() => {
    for (let index = notebookMessages.length - 1; index >= 0; index -= 1) {
      const message = notebookMessages[index]
      if (message?.role === 'assistant' && message.status === 'error') return message.id
    }
    return undefined
  }, [notebookMessages])
  const failedTurn = useMemo<DshTurn | undefined>(() => {
    const turns = view.notebook.chats.dsh.turns
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index]
      if (turn?.status === 'error') return turn
    }
    return undefined
  }, [view.notebook.chats.dsh.turns])

  useEffect(() => {
    const scroller = scrollRef.current
    if (scroller !== null) scroller.scrollTop = scroller.scrollHeight
  }, [notebookMessages.length, dsh.messages.length])

  const canSend = input.trim() !== ''
    && selectedSources.length > 0
    && readyPages > 0
    && loading === 0
    && !busy
    && !dsh.busy
    && !switching
    && (mode === 'notebook' || (dsh.available && view.notebook.workspace.status === 'registered'))

  const gather = (): { evidence: Evidence[]; gaps: ReturnType<typeof selectEvidence>['gaps'] } => {
    const result = selectEvidence(input, selectedSources.map(source => ({
      source,
      pages: extraction[source.id]?.pages ?? [],
    })))
    return { evidence: [...result.evidence], gaps: [...result.gaps] }
  }

  const send = async (): Promise<void> => {
    const question = input.trim()
    if (question === '' || !canSend) return
    setBusy(true)
    setError(null)
    onNotice(null)
    try {
      const gathered = gather()
      if (gathered.evidence.length === 0) {
        throw new Error(t('notebook.evidenceEmpty'))
      }
      if (mode === 'dsh') {
        await dsh.send(question, gathered.evidence, gathered.gaps)
      } else {
        await api.sendChat(view.notebook.id, question, gathered.evidence, gathered.gaps)
        await onRefresh()
      }
      setInput('')
    } catch (cause: unknown) {
      if (mode === 'notebook') await onRefresh().catch(() => undefined)
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const retryNotebook = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.retryChat(view.notebook.id)
      await onRefresh()
    } catch (cause: unknown) {
      setError(messageOf(cause))
      await onRefresh().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  const switchMode = async (next: ChatMode): Promise<void> => {
    if (next === mode || switching || busy || dsh.busy) return
    setSwitching(true)
    setError(null)
    try {
      await onMode(next)
    } catch (cause: unknown) {
      setError(messageOf(cause))
    } finally {
      setSwitching(false)
    }
  }

  const saveAnswer = (text: string, citations: readonly Citation[]): void => {
    const title = text.split('\n').map(line => line.trim()).find(line => line !== '') ?? t('notebook.notes')
    onSaveNote({ title: title.slice(0, 80), body: text, citations })
  }

  return (
    <div className="dshnb-chat">
      <header className="dshnb-bar">
        <h2>{t('notebook.chat')}</h2>
        <select
          aria-label={t('notebook.mode')}
          value={mode}
          disabled={busy || dsh.busy || switching}
          onChange={event => void switchMode(event.target.value === 'dsh' ? 'dsh' : 'notebook')}
        >
          <option value="notebook">{t('notebook.modeNotebook')}</option>
          <option value="dsh">{t('notebook.modeDsh')}</option>
        </select>
      </header>

      <div className="dshnb-chat-scroll" ref={scrollRef}>
        {mode === 'dsh' && !dsh.available && (
          <div className="dshnb-banner dshnb-banner--warn" role="status">
            <strong>{t('notebook.dshUnavailable')}</strong>
            <p>{dsh.unavailableReason}</p>
            <button type="button" className="dshnb-text-button" onClick={() => void switchMode('notebook')}>{t('notebook.switchMode')}</button>
          </div>
        )}
        {mode === 'dsh' && dsh.available && view.notebook.workspace.status !== 'registered' && (
          <div className="dshnb-banner dshnb-banner--warn" role="status">
            <strong>{t('notebook.workspacePending')}</strong>
            <p className="dshnb-muted">{view.notebook.workspace.error}</p>
            <div className="dshnb-actions">
              <button type="button" className="dshnb-text-button" onClick={() => void onRefresh()}>{t('notebook.retryWorkspace')}</button>
              <button type="button" className="dshnb-text-button" onClick={() => void switchMode('notebook')}>{t('notebook.switchMode')}</button>
            </div>
          </div>
        )}

        {mode === 'notebook' ? (
          notebookMessages.length === 0 ? (
            <p className="dshnb-empty-text">{t('notebook.dshNoHistory')}</p>
          ) : (
            <ul className="dshnb-messages" aria-label={t('notebook.chat')}>
              {notebookMessages.map((message, index) => (
                <li key={message.id} className={`dshnb-message dshnb-message--${message.role}`}>
                  <div className="dshnb-message-body">
                    {message.role === 'user' ? (
                      <>
                        <p>{message.text}</p>
                        {message.evidence.length > 0 && (
                          <p className="dshnb-muted dshnb-small">
                            {message.evidence.map(item => `${item.sourceName} · ${t('notebook.citationPage').replace('{page}', String(item.page))}`).join(' · ')}
                          </p>
                        )}
                        {message.gaps.length > 0 && (
                          <p className="dshnb-warn-text dshnb-small">
                            {t('notebook.gap')}：{message.gaps.map(gap => `${gap.sourceName}（${gap.reason}）`).join('；')}
                          </p>
                        )}
                      </>
                    ) : message.status === 'pending' ? (
                      <p className="dshnb-muted">{t('notebook.running')}</p>
                    ) : message.status === 'error' ? (
                      <div className="dshnb-message-error" role="alert">
                        <p>{message.error ?? t('notebook.chatFailed')}</p>
                        {message.id === lastErrorId && index > 0 && (
                          <button type="button" className="dshnb-text-button" disabled={busy} onClick={() => void retryNotebook()}>
                            {t('notebook.retryChat')}
                          </button>
                        )}
                      </div>
                    ) : (
                      <>
                        <p className="dshnb-answer-text">{message.text}</p>
                        <CitationChips t={t} citations={citationsOfMessage(message.citations)} onOpen={onOpenCitation} />
                        <div className="dshnb-message-actions">
                          <button type="button" className="dshnb-text-button" onClick={() => saveAnswer(message.text, message.citations)}>
                            {t('notebook.saveNote')}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : (
          <>
            {dsh.messages.length === 0 && dsh.error === null && (
              <p className="dshnb-empty-text">{t('notebook.dshNoHistory')}</p>
            )}
            <ul className="dshnb-messages" aria-label={t('notebook.chat')}>
              {dsh.messages.map(message => (
                <li key={message.key} className={`dshnb-message dshnb-message--${message.role}`}>
                  <div className="dshnb-message-body">
                    <p className={message.role === 'assistant' ? 'dshnb-answer-text' : undefined}>{message.text}</p>
                    {message.role === 'assistant' && (
                      <>
                        <CitationChips t={t} citations={message.citations} onOpen={onOpenCitation} />
                        <div className="dshnb-message-actions">
                          <button type="button" className="dshnb-text-button" onClick={() => saveAnswer(message.text, message.citations)}>
                            {t('notebook.saveNote')}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {dsh.running && <p className="dshnb-muted dshnb-running">{t('notebook.running')}</p>}
            {failedTurn !== undefined && (
              <div className="dshnb-banner dshnb-banner--error" role="alert">
                <strong>{t('notebook.chatFailed')}</strong>
                <p>{failedTurn.error}</p>
                <button type="button" className="dshnb-text-button" disabled={dsh.busy} onClick={() => void dsh.retry(failedTurn)}>
                  {t('notebook.retryChat')}
                </button>
              </div>
            )}
            {dsh.error !== null && <p className="dshnb-error" role="alert">{dsh.error}</p>}
          </>
        )}
        {error !== null && <p className="dshnb-error" role="alert">{error}</p>}
      </div>

      <form
        className="dshnb-composer"
        onSubmit={event => { event.preventDefault(); void send() }}
      >
        <div className="dshnb-evidence-summary">
          <span className="dshnb-muted dshnb-small">
            {t('notebook.evidence')} · {selectedSources.length} {t('notebook.sourcesSelected')}
            {readyPages > 0 ? ` · ${readyPages} ${t('notebook.evidencePages')}` : ''}
          </span>
          {selectedSources.length > 0 && (
            <span className="dshnb-evidence-names" title={selectedSources.map(source => source.name).join('、')}>
              {selectedSources.map(source => source.name).join(' · ')}
            </span>
          )}
          {loading > 0 && <span className="dshnb-muted dshnb-small">{t('notebook.extracting')}</span>}
          {empty > 0 && <span className="dshnb-warn-text dshnb-small">{t('notebook.textUnavailable')}</span>}
          {failed > 0 && <span className="dshnb-warn-text dshnb-small">{t('notebook.textUnavailable')}</span>}
          {selectedSources.length > 0 && readyPages === 0 && loading === 0 && (
            <span className="dshnb-warn-text dshnb-small">{t('notebook.evidenceEmpty')}</span>
          )}
        </div>
        <div className="dshnb-send-row">
          <textarea
            aria-label={t('notebook.ask')}
            placeholder={t('notebook.ask')}
            value={input}
            rows={2}
            onChange={event => setInput(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send()
              }
            }}
          />
          <button type="submit" className="dshnb-primary" disabled={!canSend}>
            {busy || dsh.busy ? t('notebook.sending') : t('notebook.send')}
          </button>
        </div>
      </form>
    </div>
  )
}

interface CitationChipsProps {
  readonly t: Translate
  readonly citations: readonly Citation[]
  readonly onOpen: (citation: Citation) => void
}

function CitationChips({ t, citations, onOpen }: CitationChipsProps): ReactElement | null {
  if (citations.length === 0) return null
  return (
    <div className="dshnb-citations" aria-label={t('notebook.citations')}>
      {citations.map((citation, index) => (
        <button
          key={`${citation.sourceId}:${citation.page}:${index}`}
          type="button"
          className="dshnb-citation"
          onClick={() => onOpen(citation)}
          title={citation.text}
        >
          <BookIcon size={12} />
          {citation.sourceName} · {t('notebook.citationPage').replace('{page}', String(citation.page))}
          {citation.fingerprint === undefined && <span className="dshnb-warn-text"> · {t('notebook.citationVersionCheck')}</span>}
        </button>
      ))}
    </div>
  )
}

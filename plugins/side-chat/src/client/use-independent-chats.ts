import { useCallback, useEffect, useRef, useState } from 'react'
import type { IndependentApi, ModelCatalog } from './independent-api.ts'
import type { SessionsServiceLike } from './host-api.ts'
import type { IndependentChat, IndependentChatView, IndependentParentState, ModelChoice } from '../shared/independent.ts'
import { buildParentBackground } from './independent-background.ts'

export interface IndependentChatsState {
  readonly parent: IndependentParentState | undefined
  readonly view: IndependentChatView | undefined
  readonly draft: string
  readonly sending: boolean
  readonly error: string | undefined
  readonly models: ModelCatalog | undefined
  readonly refresh: () => Promise<void>
  readonly select: (chatId: string) => Promise<void>
  readonly create: () => Promise<void>
  readonly setDraft: (text: string) => void
  readonly send: () => Promise<void>
  readonly retry: (requestId: string) => Promise<void>
  readonly removeQuote: (quoteId: string) => Promise<void>
  readonly clearQuotes: () => Promise<void>
  readonly archive: () => Promise<void>
  readonly setModel: (model: ModelChoice | undefined) => Promise<void>
}

export function useIndependentChats(api: IndependentApi, parentId: string, sessions: SessionsServiceLike): IndependentChatsState {
  const [parent, setParent] = useState<IndependentParentState | undefined>(undefined)
  const [view, setView] = useState<IndependentChatView | undefined>(undefined)
  const [draft, setDraftState] = useState('')
  const [sendingIds, setSendingIds] = useState<Readonly<Record<string, boolean>>>({})
  const [error, setError] = useState<string | undefined>(undefined)
  const [models, setModels] = useState<ModelCatalog | undefined>(undefined)
  const viewRef = useRef<IndependentChatView | undefined>(undefined)
  const requestsRef = useRef(new Map<string, { requestId: string; text: string }>())
  const draftRef = useRef('')
  const inFlightChats = useRef(new Set<string>())

  useEffect(() => { viewRef.current = view }, [view])

  const loadView = useCallback(async (chatId: string | undefined): Promise<void> => {
    if (chatId === undefined) { setView(undefined); setDraftState(''); return }
    const next = await api.view(chatId)
    const sameChat = viewRef.current?.chat.id === chatId
    const dirty = sameChat && draftRef.current !== (viewRef.current?.chat.draftText ?? '')
    setView(next)
    if (!dirty) {
      draftRef.current = next?.chat.draftText ?? ''
      setDraftState(draftRef.current)
    }
  }, [api])

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await api.list(parentId)
      setParent(next)
      const current = next.chats.find(chat => chat.id === next.activeId)
      await loadView(current?.id)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [api, parentId, loadView])

  useEffect(() => {
    void refresh()
    void api.models().then(setModels).catch(() => undefined)
    return api.subscribe(() => { void refresh() })
  }, [api, refresh])

  const select = useCallback(async (chatId: string): Promise<void> => {
    await api.setActive(parentId, chatId)
  }, [api, parentId])

  const create = useCallback(async (): Promise<void> => {
    await api.create(parentId)
  }, [api, parentId])

  const setDraft = useCallback((text: string): void => {
    draftRef.current = text
    setDraftState(text)
    if (view !== undefined) void api.draft(view.chat.id, text).catch(() => undefined)
  }, [api, view])

  const setSending = useCallback((chatId: string, value: boolean): void => {
    setSendingIds(previous => {
      const next = { ...previous }
      if (value) next[chatId] = true
      else delete next[chatId]
      return next
    })
  }, [])

  const submit = useCallback(async (chatId: string, requestId: string, text: string, quoteIds: readonly string[], background?: { text: string; fromSeq?: number; toSeq?: number }): Promise<void> => {
    if (!inFlightChats.current.has(chatId)) inFlightChats.current.add(chatId)
    setSending(chatId, true)
    setError(undefined)
    try {
      const next = await api.send(chatId, requestId, text, quoteIds, background)
      const tracked = requestsRef.current.get(chatId)
      if (tracked?.requestId === requestId) requestsRef.current.delete(chatId)
      if (viewRef.current?.chat.id === chatId) {
        setView(next)
        draftRef.current = next?.chat.draftText ?? ''
        setDraftState(draftRef.current)
      }
    } catch (cause) {
      if (viewRef.current?.chat.id === chatId) setError(cause instanceof Error ? cause.message : String(cause))
      const latest = await api.view(chatId).catch(() => undefined)
      if (latest !== undefined && viewRef.current?.chat.id === chatId) {
        setView(latest)
        if (draftRef.current === text) {
          draftRef.current = latest.chat.draftText
          setDraftState(draftRef.current)
        }
      }
    } finally {
      inFlightChats.current.delete(chatId)
      setSending(chatId, false)
    }
  }, [api, setSending])

  const send = useCallback(async (): Promise<void> => {
    if (view === undefined || inFlightChats.current.has(view.chat.id)) return
    const text = draft.trim()
    if (text === '') return
    inFlightChats.current.add(view.chat.id)
    setSending(view.chat.id, true)
    let background: { text: string; fromSeq?: number; toSeq?: number } | undefined
    if (!view.chat.firstSendDone && view.chat.pendingQuotes.length === 0) {
      if (view.chat.backgroundText !== undefined && view.chat.backgroundText !== '') {
        background = {
          text: view.chat.backgroundText,
          ...(view.chat.backgroundFromSeq === undefined ? {} : { fromSeq: view.chat.backgroundFromSeq }),
          ...(view.chat.backgroundToSeq === undefined ? {} : { toSeq: view.chat.backgroundToSeq }),
        }
      } else {
        try {
          const snapshot = await buildParentBackground(sessions, parentId)
          if (snapshot.text !== '') background = snapshot
        } catch (cause) {
          inFlightChats.current.delete(view.chat.id)
          setSending(view.chat.id, false)
          setError(cause instanceof Error ? cause.message : String(cause))
          return
        }
      }
    }
    const tracked = requestsRef.current.get(view.chat.id)
    const requestId = tracked?.text === text
      ? tracked.requestId
      : `side-chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    requestsRef.current.set(view.chat.id, { requestId, text })
    await submit(view.chat.id, requestId, text, view.chat.pendingQuotes.map(quote => quote.id), background)
  }, [draft, parentId, sendingIds, sessions, submit, view])

  const retry = useCallback(async (requestId: string): Promise<void> => {
    if (view === undefined || inFlightChats.current.has(view.chat.id)) return
    const message = view.messages.find(item => item.role === 'user' && item.requestId === requestId)
    if (message === undefined) return
    requestsRef.current.set(view.chat.id, { requestId, text: message.text })
    await submit(view.chat.id, requestId, message.text, message.quotes.map(quote => quote.id), message.backgroundText === undefined ? undefined : { text: message.backgroundText })
  }, [sendingIds, submit, view])

  const removeQuote = useCallback(async (quoteId: string): Promise<void> => {
    if (view !== undefined) await api.removeQuote(view.chat.id, quoteId)
  }, [api, view])

  const clearQuotes = useCallback(async (): Promise<void> => {
    if (view !== undefined) await api.clearQuotes(view.chat.id)
  }, [api, view])

  const archive = useCallback(async (): Promise<void> => {
    if (view !== undefined) await api.setStatus(view.chat.id, 'archiving', 'manual')
  }, [api, view])

  const setModel = useCallback(async (model: ModelChoice | undefined): Promise<void> => {
    if (view !== undefined) await api.setModel(view.chat.id, model)
  }, [api, view])

  return {
    parent, view, draft, sending: view !== undefined && sendingIds[view.chat.id] === true, error, models,
    refresh, select, create, setDraft, send, retry, removeQuote, clearQuotes, archive, setModel,
  }
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { turnText } from '../shared/format.ts'
import type { Citation, DshTurn, Evidence, EvidenceGap, NotebookView } from '../shared/types.ts'
import { NotebookError, type NotebookApi } from './api.ts'
import { citationsOf } from './evidence-core.ts'

interface ObservableLike<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface RemoteFailureLike {
  readonly code?: string
  readonly message?: string
}

type RemoteResultLike<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: RemoteFailureLike }

interface SessionSnapshotLike {
  readonly running: boolean
}

interface SessionFaceLike extends ObservableLike<SessionSnapshotLike> {
  prompt(
    content: readonly { readonly type: 'text'; readonly text: string }[],
    mode: 'queue' | 'steer',
    signal?: AbortSignal,
    requestId?: string,
  ): Promise<RemoteResultLike<{ readonly accepted: true }>>
}

export interface SessionEventEntryLike {
  readonly type: 'event' | 'transient'
  readonly event: Record<string, unknown>
}

export interface SessionEventWindowLike {
  readonly entries: readonly SessionEventEntryLike[]
  readonly hasMore: boolean
  readonly revision: number
}

export interface SessionBindingLike {
  readonly sessionId: string
  readonly session: SessionFaceLike
  readonly eventSource: ObservableLike<SessionEventWindowLike>
}

export interface SessionReferenceLike {
  readonly sessionId: string
  readonly ready: Promise<SessionBindingLike>
  release(): void
}

export interface SessionsServiceLike {
  create(options?: { readonly workspaceId?: string; readonly cwd?: string }): Promise<string>
  retain(sessionId: string, options: { readonly source: string }): SessionReferenceLike
}

export interface DshMessage {
  readonly key: string
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly seq: number
  readonly requestId?: string
  readonly citations: readonly Citation[]
  readonly gaps: readonly EvidenceGap[]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function newRequestId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `notebook-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

/** Read user `content`, or the real `assistant/message.message.content` payload. */
function textOf(event: Record<string, unknown>, type: 'user/message' | 'assistant/message'): string {
  const data = isRecord(event.data) ? event.data : {}
  const message = type === 'assistant/message' && isRecord(data.message) ? data.message : data
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .map(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '')
    .filter(text => text !== '')
    .join('\n')
    .trim()
}

/** Project durable DSH Session messages and attach each turn's recorded evidence. */
export function projectEvents(
  entries: readonly SessionEventEntryLike[],
  turns: readonly DshTurn[],
): DshMessage[] {
  const byRequest = new Map(turns.map(turn => [turn.requestId, turn]))
  const messages: DshMessage[] = []
  let current: DshTurn | undefined
  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const event = entry.event
    const type = event.type
    if (type !== 'user/message' && type !== 'assistant/message') continue
    const seq = typeof event.seq === 'number' ? event.seq : messages.length
    const data = isRecord(event.data) ? event.data : {}
    if (type === 'user/message') {
      const source = isRecord(data.source) ? data.source : {}
      if (source.kind !== 'user') continue
      const rpcId = typeof source.rpcId === 'string' ? source.rpcId : undefined
      current = rpcId === undefined ? undefined : byRequest.get(rpcId)
      const text = current?.question ?? textOf(event, 'user/message')
      if (text === '') continue
      messages.push({
        key: `user:${seq}`,
        role: 'user',
        text,
        seq,
        ...(rpcId === undefined ? {} : { requestId: rpcId }),
        citations: [],
        gaps: [],
      })
    } else {
      const text = textOf(event, 'assistant/message')
      if (text === '') continue
      messages.push({
        key: `assistant:${seq}`,
        role: 'assistant',
        text,
        seq,
        ...(current === undefined ? {} : { requestId: current.requestId }),
        citations: current === undefined ? [] : citationsOf(current.evidence),
        gaps: current?.gaps ?? [],
      })
    }
  }
  return messages
}

export interface DshTurnOutcome {
  readonly status: 'done' | 'error'
  readonly error?: string
}

function reasonText(kind: string, reason: Record<string, unknown>): string {
  if (kind === 'error') {
    const failure = isRecord(reason.error) ? reason.error : {}
    const message = typeof failure.message === 'string' ? failure.message : ''
    const code = typeof failure.code === 'string' ? failure.code : ''
    return [message, code].filter(value => value !== '').join(' · ') || 'DSH 会话请求失败。'
  }
  switch (kind) {
    case 'aborted': return 'DSH 会话请求已中断。'
    case 'blocked': return 'DSH 会话请求被阻止。'
    case 'interrupted': return 'DSH 会话已中断。'
    case 'forked': return 'DSH 会话已分叉。'
    default: return `DSH 会话以 ${kind} 结束。`
  }
}

/** Read each prompt's native execution outcome from turn boundaries. */
export function projectTurnOutcomes(entries: readonly SessionEventEntryLike[]): Map<string, DshTurnOutcome> {
  const outcomes = new Map<string, DshTurnOutcome>()
  const requestByTurn = new Map<number, string>()
  let currentTurn: number | undefined
  let active: string | undefined
  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const event = entry.event
    const data = isRecord(event.data) ? event.data : {}
    if (event.type === 'turn/start') {
      currentTurn = typeof data.turn === 'number' ? data.turn : undefined
      if (currentTurn !== undefined && active !== undefined) requestByTurn.set(currentTurn, active)
      continue
    }
    if (event.type === 'user/message') {
      const source = isRecord(data.source) ? data.source : {}
      if (source.kind === 'user' && typeof source.rpcId === 'string') {
        active = source.rpcId
        if (currentTurn !== undefined) requestByTurn.set(currentTurn, active)
      }
      continue
    }
    if (event.type !== 'turn/end') continue
    const turn = typeof data.turn === 'number' ? data.turn : undefined
    if (turn === undefined) continue
    const requestId = requestByTurn.get(turn) ?? (currentTurn === turn ? active : undefined)
    currentTurn = undefined
    active = undefined
    if (requestId === undefined) continue
    const reason = isRecord(data.reason) ? data.reason : {}
    const kind = typeof reason.kind === 'string' ? reason.kind : 'unknown'
    outcomes.set(requestId, kind === 'completed' || kind === 'max-tokens'
      ? { status: 'done' }
      : { status: 'error', error: reasonText(kind, reason) })
  }
  return outcomes
}

export interface DshChat {
  readonly available: boolean
  readonly unavailableReason?: string
  readonly messages: readonly DshMessage[]
  readonly running: boolean
  readonly busy: boolean
  readonly error: string | null
  readonly clearError: () => void
  readonly send: (question: string, evidence: readonly Evidence[], gaps: readonly EvidenceGap[]) => Promise<void>
  readonly retry: (turn: DshTurn) => Promise<void>
}

/** Own the native DSH Session binding used by the DSH conversation mode. */
export function useDshChat(
  api: NotebookApi,
  sessions: SessionsServiceLike | undefined,
  view: NotebookView | null,
  onRefresh: () => Promise<void>,
): DshChat {
  const [binding, setBinding] = useState<SessionBindingLike | null>(null)
  const [window, setWindow] = useState<SessionEventWindowLike | null>(null)
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [overrideSessionId, setOverrideSessionId] = useState<string | undefined>(undefined)
  const sessionId = view?.notebook.chats.dsh.sessionId ?? overrideSessionId
  const notebookId = view?.notebook.id
  const turns = view?.notebook.chats.dsh.turns ?? []

  useEffect(() => {
    if (sessions === undefined || sessionId === undefined) {
      setBinding(null)
      return
    }
    let cancelled = false
    let reference: SessionReferenceLike
    try {
      reference = sessions.retain(sessionId, { source: 'dsh-notebook' })
    } catch (cause: unknown) {
      setError(messageOf(cause))
      setBinding(null)
      return
    }
    reference.ready.then(next => {
      if (!cancelled) setBinding(next)
    }).catch((cause: unknown) => {
      if (!cancelled) {
        setError(`无法打开 DSH 会话：${messageOf(cause)}`)
        setBinding(null)
      }
    })
    return () => {
      cancelled = true
      reference.release()
    }
  }, [sessionId, sessions])

  useEffect(() => {
    if (binding === null) {
      setWindow(null)
      setRunning(false)
      return
    }
    const events = binding.eventSource
    setWindow(events.getSnapshot())
    setRunning(binding.session.getSnapshot().running)
    const stopEvents = events.subscribe(() => setWindow(events.getSnapshot()))
    const stopSession = binding.session.subscribe(() => setRunning(binding.session.getSnapshot().running))
    return () => {
      stopEvents()
      stopSession()
    }
  }, [binding])

  const messages = useMemo(
    () => projectEvents(window?.entries ?? [], turns),
    [window, turns],
  )
  const outcomes = useMemo(
    () => projectTurnOutcomes(window?.entries ?? []),
    [window],
  )
  const settling = useRef(new Set<string>())

  useEffect(() => {
    if (view === null || notebookId === undefined) return
    for (const turn of turns) {
      if (turn.status === 'done' || settling.current.has(turn.requestId)) continue
      const outcome = outcomes.get(turn.requestId)
      if (outcome === undefined) continue
      if (turn.status === 'error' && outcome.status !== 'done') continue
      settling.current.add(turn.requestId)
      void api.setDshTurnStatus(notebookId, turn.requestId, outcome.status, outcome.error)
        .then(() => onRefresh())
        .catch(() => { settling.current.delete(turn.requestId) })
    }
  }, [api, notebookId, onRefresh, outcomes, turns, view])

  const ensureWorkspace = useCallback(async (): Promise<string> => {
    if (view === null || notebookId === undefined) {
      throw new NotebookError('notebook/dsh-unavailable', '笔记本尚未加载完成。')
    }
    const workspace = view.notebook.workspace
    if (workspace.status === 'registered' && workspace.workspaceId !== undefined) {
      return workspace.workspaceId
    }
    const next = await api.retryWorkspace(notebookId)
    await onRefresh()
    const current = next.notebook.workspace
    if (current.status !== 'registered' || current.workspaceId === undefined) {
      throw new NotebookError('notebook/workspace-unavailable', current.error ?? '笔记本工作区暂不可用，请重试或切换到 Notebook 会话。')
    }
    return current.workspaceId
  }, [api, notebookId, onRefresh, view])

  const send = useCallback(async (
    question: string,
    evidence: readonly Evidence[],
    gaps: readonly EvidenceGap[],
  ): Promise<void> => {
    if (sessions === undefined) {
      throw new NotebookError('notebook/dsh-unavailable', '当前 DSH 未提供会话服务，请切换到 Notebook 会话。')
    }
    if (view === null || notebookId === undefined) {
      throw new NotebookError('notebook/dsh-unavailable', '笔记本尚未加载完成。')
    }
    setBusy(true)
    setError(null)
    let reference: SessionReferenceLike | undefined
    try {
      const workspaceId = await ensureWorkspace()
      let current = sessionId
      if (current === undefined) {
        current = await sessions.create({ workspaceId })
        await api.setDshSession(notebookId, current)
        setOverrideSessionId(current)
      }
      reference = sessions.retain(current, { source: 'dsh-notebook' })
      const ready = await reference.ready
      const requestId = newRequestId()
      await api.recordDshTurn(notebookId, { requestId, question, evidence, gaps })
      await onRefresh()
      const result = await ready.session.prompt(
        [{ type: 'text', text: turnText(question, evidence, gaps) }],
        'queue',
        undefined,
        requestId,
      )
      if (!result.ok) {
        const message = result.error.message ?? result.error.code ?? 'DSH 会话未能接受本次请求。'
        await api.setDshTurnStatus(notebookId, requestId, 'error', message)
        await onRefresh()
        throw new NotebookError(result.error.code ?? 'notebook/dsh-send-failed', message)
      }
      await onRefresh()
    } catch (cause: unknown) {
      setError(messageOf(cause))
      throw cause
    } finally {
      reference?.release()
      setBusy(false)
    }
  }, [api, ensureWorkspace, notebookId, onRefresh, sessionId, sessions, view])

  const retry = useCallback(async (turn: DshTurn): Promise<void> => {
    await send(turn.question, turn.evidence, turn.gaps)
  }, [send])

  return {
    available: sessions !== undefined,
    ...(sessions === undefined ? { unavailableReason: '当前 DSH 未提供会话服务，请切换到 Notebook 会话。' } : {}),
    messages,
    running,
    busy,
    error,
    clearError: () => setError(null),
    send,
    retry,
  }
}

export { NotebookError }

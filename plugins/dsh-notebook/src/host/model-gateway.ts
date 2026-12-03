import { turnText } from '../shared/format.ts'
import type { ChatTurnInput } from '../shared/types.ts'
import { StoreError } from './errors.ts'

export interface LlmStreamLike {
  stream(options: Record<string, unknown>): AsyncIterable<unknown>
}

export interface DefaultModelLike {
  currentSelection(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }
}

export interface ModelServices {
  readonly llm: LlmStreamLike
  readonly defaultModel: DefaultModelLike
}

const SYSTEM_PROMPT = [
  'You are Notebook, a source-grounded research assistant inside DeepSeek Harness.',
  'Answer in the language of the user question. Use only the supplied evidence for factual claims.',
  'Refer to evidence with bracketed numbers such as [1] and [2] that match the supplied order.',
  'If a selected source has no evidence, say which source is missing instead of guessing.',
  'You cannot call tools, open files, or access anything outside the supplied text.',
].join(' ')

function textBlock(text: string): { type: 'text'; text: string } {
  return { type: 'text', text }
}


/** Build the request messages for one Notebook-owned turn. */
export function buildExchanges(
  turn: ChatTurnInput,
  selection?: { readonly provider: string; readonly model: string },
): unknown[] {
  return [
    ...turn.history
      .filter(item => item.text.trim() !== '')
      .map(item => item.role === 'assistant'
        ? {
            role: 'assistant',
            content: [textBlock(item.text)],
            ...(selection === undefined
              ? {}
              : { source: { kind: 'model', provider: selection.provider, model: selection.model } }),
          }
        : { role: item.role, content: [textBlock(item.text)] }),
    { role: 'user', content: [textBlock(turnText(turn.question, turn.evidence, turn.gaps))] },
  ]
}

/** Ask the DSH default model for one complete answer over the supplied evidence. */
export async function generateReply(services: ModelServices, turn: ChatTurnInput): Promise<string> {
  let selection: { provider: string; model: string; reasoningEffort?: string }
  try {
    selection = services.defaultModel.currentSelection()
  } catch {
    throw new StoreError('notebook/model-unavailable', '没有可用的 DSH 模型，请先在 DSH 中配置模型。')
  }
  if (selection.provider === '' || selection.model === '') {
    throw new StoreError('notebook/model-unavailable', '没有可用的 DSH 模型，请先在 DSH 中配置模型。')
  }
  let text = ''
  let finishKind: string | undefined
  let failure = ''
  const stream = services.llm.stream({
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    system: SYSTEM_PROMPT,
    messages: buildExchanges(turn, selection),
  })
  for await (const raw of stream) {
    if (typeof raw !== 'object' || raw === null) continue
    const chunk = raw as {
      type?: unknown
      text?: unknown
      reason?: { kind?: unknown; failure?: { code?: unknown; message?: unknown } }
    }
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    if (chunk.type === 'finish' && typeof chunk.reason?.kind === 'string') {
      finishKind = chunk.reason.kind
      const code = typeof chunk.reason.failure?.code === 'string' ? chunk.reason.failure.code : ''
      const message = typeof chunk.reason.failure?.message === 'string' ? chunk.reason.failure.message : ''
      failure = [code, message].filter(value => value !== '').join(' ')
      const structured = /^CONTEXT(_WINDOW|_LENGTH)_EXCEEDED$/i.test(code)
      const textual = /context[_ ]?(length|window)|maximum context|too many tokens|input is too long/i.test(message)
      if (structured || textual) {
        throw new StoreError('notebook/model-context-exceeded', '本轮证据超出模型上下文，请减少所选资料后重试。')
      }
    }
  }
  if (finishKind !== 'stop') {
    throw new StoreError('notebook/model-failed', `模型请求未完成${failure === '' ? '' : `：${failure}`}`)
  }
  if (text.trim() === '') {
    throw new StoreError('notebook/model-empty', '模型没有返回可显示的回答，请重试。')
  }
  return text
}

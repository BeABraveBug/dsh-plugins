import type { IndependentChat, IndependentChatView, IndependentStatus, ModelChoice, ModelCatalog, ModelCatalogEntry, ModelReasoning } from '../shared/independent.ts'
import type { DefaultModelLike, LlmStreamLike } from './model-gateway.ts'
import { generateReply } from './model-gateway.ts'
import { IndependentStore, IndependentStoreError } from './independent-store.ts'

export class IndependentService {
  private readonly reasoningCache = new Map<string, ModelReasoning | undefined>()
  private readonly inFlight = new Map<string, Promise<IndependentChatView | undefined>>()

  constructor(
    private readonly store: IndependentStore,
    private readonly llm: LlmStreamLike,
    private readonly defaultModel: DefaultModelLike,
  ) {
    this.finishRecoveredArchives()
  }

  private finishRecoveredArchives(): void {
    for (const chat of this.store.archived()) {
      if (chat.status !== 'archiving') continue
      if (!this.store.hasPending(chat.id)) this.store.setStatus(chat.id, 'archived', chat.archivedReason ?? 'manual')
    }
  }

  list(parentId: string) { return this.store.listParent(parentId) }
  create(parentId: string, title?: string): IndependentChat { return this.store.createChat(parentId, title === undefined ? {} : { title }) }
  get(chatId: string) { return this.store.view(chatId) }
  setActive(parentId: string, chatId?: string): void { this.store.setActive(parentId, chatId) }
  draft(chatId: string, text: string): void { this.store.updateDraft(chatId, text) }
  addQuote(chatId: string, quote: Parameters<IndependentStore['addQuote']>[1]): void { this.store.addQuote(chatId, quote) }
  removeQuote(chatId: string, quoteId: string): void { this.store.removeQuote(chatId, quoteId) }
  clearQuotes(chatId: string): void { this.store.clearQuotes(chatId) }
  setModel(chatId: string, model?: ModelChoice): void { this.store.setModel(chatId, model) }
  archived(): readonly IndependentChat[] { return this.store.archived() }

  async models(): Promise<ModelCatalog> {
    const entries: ModelCatalogEntry[] = []
    for (const provider of this.llm.listProviders?.() ?? []) {
      try {
        for (const model of await this.llm.listModels?.(provider.id) ?? []) {
          const reasoning = await this.reasoningOf(model.provider, model.id)
          entries.push({
            provider: model.provider,
            model: model.id,
            name: model.name,
            ...(model.description === undefined ? {} : { description: model.description }),
            ...(reasoning === undefined ? {} : { reasoning }),
          })
        }
      } catch {
        // Unlisted providers remain selectable by explicit id through existing chat state.
      }
    }
    const defaultSelection = this.defaultModel.currentSelection()
    if (!entries.some(entry => entry.provider === defaultSelection.provider && entry.model === defaultSelection.model)) {
      const reasoning = await this.reasoningOf(defaultSelection.provider, defaultSelection.model)
      entries.unshift({
        provider: defaultSelection.provider,
        model: defaultSelection.model,
        name: defaultSelection.model,
        ...(reasoning === undefined ? {} : { reasoning }),
      })
    }
    return { default: defaultSelection, models: entries }
  }

  private async reasoningOf(provider: string, model: string): Promise<ModelReasoning | undefined> {
    const key = `${provider}/${model}`
    if (this.reasoningCache.has(key)) return this.reasoningCache.get(key)
    let reasoning: ModelReasoning | undefined
    try {
      const info = await this.llm.resolveModelInfo?.(provider, model)
      const raw = info?.reasoning
      if (raw !== undefined) {
        reasoning = {
          ...(raw.defaultEffort === undefined ? {} : { defaultEffort: raw.defaultEffort }),
          efforts: (raw.efforts ?? []).map(effort => ({
            id: effort.id,
            name: effort.name,
            ...(effort.description === undefined ? {} : { description: effort.description }),
          })),
        }
      }
    } catch {
      reasoning = undefined
    }
    this.reasoningCache.set(key, reasoning)
    return reasoning
  }

  /** Host-owned management state: archived is terminal; archive waits for in-flight work. */
  setStatus(chatId: string, status: IndependentStatus, reason?: 'manual' | 'parent-removed'): void {
    const chat = this.store.getChat(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    if (status === 'archived' || status === 'archiving') {
      if (chat.status === 'archived') return
      const busy = this.store.hasPending(chatId)
      this.store.setStatus(chatId, busy ? 'archiving' : 'archived', reason ?? chat.archivedReason ?? 'manual')
      return
    }
    if (status === 'open' || status === 'saved') {
      if (chat.status === 'archived' || chat.status === 'archiving') {
        throw new IndependentStoreError('side-chat/archive-terminal', '已归档侧聊不能恢复编辑。')
      }
      this.store.setStatus(chatId, status)
      return
    }
    throw new IndependentStoreError('side-chat/bad-status', '不支持的侧聊状态。')
  }

  delete(chatId: string): void {
    const chat = this.store.getChat(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    if (chat.status !== 'archived') throw new IndependentStoreError('side-chat/not-archived', '只能永久删除已归档侧聊。')
    if (this.store.hasPending(chatId)) {
      throw new IndependentStoreError('side-chat/busy', '侧聊仍在生成，不能删除。')
    }
    this.store.deleteChat(chatId)
  }

  archiveParent(parentId: string): void {
    this.store.archiveParent(parentId)
  }

  async send(chatId: string, input: { requestId: string; text: string; quoteIds?: readonly string[]; background?: { text: string; fromSeq?: number; toSeq?: number } }): Promise<IndependentChatView | undefined> {
    const key = `${chatId}\u0000${input.requestId}`
    const existing = this.store.requestMessage(chatId, input.requestId)
    if (existing?.status === 'complete') return this.store.view(chatId)
    const inFlight = this.inFlight.get(key)
    if (inFlight !== undefined) return inFlight
    if (existing?.status === 'pending') {
      this.store.failSend(chatId, input.requestId, 'side-chat/request-abandoned')
      return this.store.view(chatId)
    }
    const promise = this.runSend(chatId, input, existing?.status === 'error')
    this.inFlight.set(key, promise)
    try {
      return await promise
    } finally {
      this.inFlight.delete(key)
    }
  }

  private async runSend(chatId: string, input: { requestId: string; text: string; quoteIds?: readonly string[]; background?: { text: string; fromSeq?: number; toSeq?: number } }, retry: boolean): Promise<IndependentChatView | undefined> {
    const chat = this.store.getChat(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    if (chat.status !== 'open') throw new IndependentStoreError('side-chat/not-open', '侧聊当前不可发送。')
    const text = input.text.trim()
    if (text === '') throw new IndependentStoreError('side-chat/empty', '问题不能为空。')
    if (retry) this.store.retrySend(chatId, input.requestId)
    else this.store.beginSend(chatId, { ...input, text })
    try {
      const selection = chat.model ?? this.defaultModel.currentSelection()
      if (selection.provider === '' || selection.model === '') throw new IndependentStoreError('side-chat/model-unavailable', '没有可用的默认模型。')
      const reply = await generateReply(this.llm, { selection, messages: this.store.messages(chatId) })
      this.store.completeSend(chatId, input.requestId, reply)
      return await this.finish(chatId, input.requestId)
    } catch (error) {
      this.store.failSend(chatId, input.requestId, error instanceof Error ? error.message : String(error))
      await this.finish(chatId, input.requestId)
      throw error
    }
  }

  private async finish(chatId: string, _requestId: string): Promise<IndependentChatView | undefined> {
    const chat = this.store.getChat(chatId)
    if (chat?.status === 'archiving' && !this.store.hasPending(chatId)) this.store.setStatus(chatId, 'archived', chat.archivedReason ?? 'manual')
    return this.store.view(chatId)
  }
}

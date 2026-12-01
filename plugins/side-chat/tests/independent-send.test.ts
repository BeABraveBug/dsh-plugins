import { describe, expect, it } from 'vitest'
import { IndependentStore } from '../src/host/independent-store.ts'
import { IndependentService } from '../src/host/independent-service.ts'
import { buildExchanges, generateReply } from '../src/host/model-gateway.ts'
import type { LlmStreamLike } from '../src/host/model-gateway.ts'

function fakeLlm(reply = 'answer', finish = 'stop'): LlmStreamLike & { calls: any[] } {
  const calls: any[] = []
  return {
    calls,
    stream: (options: any) => {
      calls.push(options)
      return (async function* () {
        yield { type: 'text-delta', text: reply }
        yield { type: 'finish', reason: { kind: finish } }
      })()
    },
  }
}

function service(llm: LlmStreamLike, model = 'deepseek-flash') {
  const store = new IndependentStore(':memory:', { now: () => 100 })
  return {
    store,
    service: new IndependentService(store, llm, { currentSelection: () => ({ provider: 'deepseek-official', model }) }),
  }
}

describe('independent model gateway', () => {
  it('builds full history with background and quotes on the user turn', () => {
    const exchanges = buildExchanges([
      { id: 1, chatId: 'c', role: 'user', text: 'q', quotes: [{ id: 'q1', text: 'quote', createdAt: 1 }], backgroundText: 'bg', status: 'complete', createdAt: 1 },
      { id: 2, chatId: 'c', role: 'assistant', text: 'a', quotes: [], status: 'complete', createdAt: 2 },
    ]) as { role: string; content: { type: string; text: string }[] }[]
    expect(exchanges).toHaveLength(2)
    expect(exchanges[0].content[0].text).toContain('【主会话背景】')
    expect(exchanges[0].content[0].text).toContain('【引用 1】')
    expect(exchanges[0].content[0].text).toContain('【问题】')
    expect(exchanges[1]).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'a' }] })
  })

  it('reports a context-length rejection distinctly', async () => {
    const llm: LlmStreamLike = { stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'context_length_exceeded', message: 'too long' } } }
    })() }
    await expect(generateReply(llm, { selection: { provider: 'p', model: 'm' }, messages: [] }))
      .rejects.toThrow('side-chat/model-context-exceeded')
  })

  it('maps a structured context-window failure to the context error', async () => {
    const llm: LlmStreamLike = { stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'input is too long for this model' } } }
    })() }
    await expect(generateReply(llm, { selection: { provider: 'p', model: 'm' }, messages: [] }))
      .rejects.toThrow('side-chat/model-context-exceeded')
  })

  it('does not treat a credential error containing "too long" as context overflow', async () => {
    const llm: LlmStreamLike = { stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'invalid_api_key', message: 'API key is too long' } } }
    })() }
    await expect(generateReply(llm, { selection: { provider: 'p', model: 'm' }, messages: [] }))
      .rejects.toThrow('side-chat/model-error')
  })

  it('collects the reply and rejects non-stop finishes', async () => {
    const llm = fakeLlm('reply')
    await expect(generateReply(llm, { selection: { provider: 'p', model: 'm' }, messages: [] }))
      .resolves.toBe('reply')
    await expect(generateReply(fakeLlm('partial', 'max-tokens'), { selection: { provider: 'p', model: 'm' }, messages: [] }))
      .rejects.toThrow('side-chat/model-max-tokens')
  })
})

describe('IndependentService.send', () => {
  it('sends all history, persists the reply and clears used quotes and draft', async () => {
    const llm = fakeLlm('answer')
    const { service: api, store } = service(llm)
    const chat = store.createChat('parent-a')
    store.updateDraft(chat.id, 'question')
    store.addQuote(chat.id, { id: 'q1', text: 'quoted', createdAt: 1 })
    const first = await api.send(chat.id, { requestId: 'req-1', text: 'question', quoteIds: ['q1'], background: { text: 'bg' } })
    expect(first?.messages.map(message => message.text)).toEqual(['question', 'answer'])
    expect(first?.chat.draftText).toBe('')
    expect(first?.chat.pendingQuotes).toEqual([])
    expect(first?.chat.firstSendDone).toBe(true)
    const sent = llm.calls[0]
    expect(sent.messages).toHaveLength(1)
    expect(sent.messages[0].content[0].text).toContain('quoted')
    expect(sent.messages[0].content[0].text).toContain('bg')

    const second = await api.send(chat.id, { requestId: 'req-2', text: 'follow up' })
    expect(second?.messages).toHaveLength(4)
    expect(llm.calls[1].messages).toHaveLength(3)
  })

  it('uses the per-chat model override', async () => {
    const llm = fakeLlm()
    const { service: api, store } = service(llm, 'default-model')
    const chat = store.createChat('parent-a')
    store.setModel(chat.id, { provider: 'other', model: 'override' })
    await api.send(chat.id, { requestId: 'req-1', text: 'q' })
    expect(llm.calls[0]).toMatchObject({ provider: 'other', model: 'override' })
  })

  it('records model failures and refuses archived chats', async () => {
    const { service: api, store } = service(fakeLlm('x', 'error'))
    const chat = store.createChat('parent-a')
    await expect(api.send(chat.id, { requestId: 'req-1', text: 'q' })).rejects.toThrow('side-chat/model-error')
    expect(store.messages(chat.id)[0]).toMatchObject({ status: 'error', error: 'side-chat/model-error' })
    store.setStatus(chat.id, 'archived', 'manual')
    await expect(api.send(chat.id, { requestId: 'req-2', text: 'q' })).rejects.toThrow('侧聊当前不可发送')
  })
})

describe('submission idempotency and archive authority', () => {
  it('does not call the model again for a completed request id', async () => {
    const llm = fakeLlm('answer')
    const { service: api, store } = service(llm)
    const chat = store.createChat('parent-a')
    const first = await api.send(chat.id, { requestId: 'req-1', text: 'q' })
    const again = await api.send(chat.id, { requestId: 'req-1', text: 'q' })
    expect(first?.messages).toHaveLength(2)
    expect(again?.messages).toHaveLength(2)
    expect(llm.calls).toHaveLength(1)
  })

  it('retries an error with the same request id without adding another question', async () => {
    let attempt = 0
    const llm: LlmStreamLike = { stream: () => (async function* () {
      attempt += 1
      if (attempt === 1) {
        yield { type: 'finish', reason: { kind: 'error' } }
        return
      }
      yield { type: 'text-delta', text: 'recovered' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })() }
    const { service: api, store } = service(llm)
    const chat = store.createChat('parent-a')
    await expect(api.send(chat.id, { requestId: 'req-1', text: 'q' })).rejects.toThrow('side-chat/model-error')
    const recovered = await api.send(chat.id, { requestId: 'req-1', text: 'q' })
    expect(recovered?.messages.filter(message => message.role === 'user')).toHaveLength(1)
    expect(recovered?.messages.filter(message => message.role === 'assistant')).toHaveLength(1)
    expect(attempt).toBe(2)
  })

  it('archives after the current request finishes and rejects reopening', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const llm: LlmStreamLike = { stream: () => (async function* () {
      await gate
      yield { type: 'text-delta', text: 'done' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })() }
    const { service: api, store } = service(llm)
    const chat = store.createChat('parent-a')
    const sending = api.send(chat.id, { requestId: 'req-1', text: 'q' })
    api.setStatus(chat.id, 'archived', 'manual')
    expect(store.getChat(chat.id)?.status).toBe('archiving')
    release?.()
    await sending
    expect(store.getChat(chat.id)?.status).toBe('archived')
    expect(() => api.setStatus(chat.id, 'open')).toThrow('已归档侧聊不能恢复编辑')
  })

  it('only deletes archived chats', () => {
    const { service: api, store } = service(fakeLlm())
    const chat = store.createChat('parent-a')
    expect(() => api.delete(chat.id)).toThrow('只能永久删除已归档侧聊')
    store.setStatus(chat.id, 'archived', 'manual')
    api.delete(chat.id)
    expect(store.getChat(chat.id)).toBeUndefined()
  })
})

describe('abnormal pending recovery', () => {
  it('does not call the model for an orphaned pending request', async () => {
    const llm = fakeLlm()
    const { service: api, store } = service(llm)
    const chat = store.createChat('parent-a')
    store.beginSend(chat.id, { requestId: 'req-1', text: 'q' })
    const view = await api.send(chat.id, { requestId: 'req-1', text: 'q' })
    expect(llm.calls).toHaveLength(0)
    expect(view?.messages[0]).toMatchObject({ status: 'error' })
  })
})

describe('v1 migration', () => {
  it('rebuilds messages with a foreign key before deleting a chat', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'side-chat-v1-'))
    const file = join(dir, 'db.sqlite')
    const raw = new DatabaseSync(file)
    raw.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta VALUES ('schema_version','1');
      CREATE TABLE chats (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
        archived_reason TEXT, draft_text TEXT NOT NULL DEFAULT '', pending_quotes TEXT NOT NULL DEFAULT '[]',
        model_provider TEXT, model_id TEXT, model_reasoning TEXT, background_text TEXT, background_from_seq INTEGER,
        background_to_seq INTEGER, background_created_at INTEGER, first_send_done INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, quotes TEXT NOT NULL DEFAULT '[]', background_text TEXT, status TEXT NOT NULL,
        error TEXT, request_id TEXT, created_at INTEGER NOT NULL);
      INSERT INTO chats (id,parent_id,title,status,created_at,updated_at) VALUES ('c1','p','t','archived',1,1);
      INSERT INTO messages (chat_id,role,text,status,created_at) VALUES ('c1','user','q','complete',1);
    `)
    raw.close()
    try {
      const db = new IndependentStore(file, { now: () => 2 })
      db.deleteChat('c1')
      expect(db.messages('c1')).toEqual([])
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('in-flight request ownership', () => {
  it('does not return another chat result for the same request id', async () => {
    const gates = new Map<string, () => void>()
    const llm: LlmStreamLike = {
      stream: (options: any) => {
        const last = options.messages[options.messages.length - 1].content[0].text as string
        return (async function* () {
          await new Promise<void>(resolve => gates.set(last.includes('A') ? 'A' : 'B', resolve))
          yield { type: 'text-delta', text: last.includes('A') ? 'answer A' : 'answer B' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const { service: api, store } = service(llm)
    const a = store.createChat('parent-a')
    const b = store.createChat('parent-b')
    const sendA = api.send(a.id, { requestId: 'same-id', text: 'question A' })
    const sendB = api.send(b.id, { requestId: 'same-id', text: 'question B' })
    await new Promise(resolve => setTimeout(resolve, 10))
    gates.get('B')?.()
    gates.get('A')?.()
    const [viewA, viewB] = await Promise.all([sendA, sendB])
    expect(viewA?.chat.id).toBe(a.id)
    expect(viewB?.chat.id).toBe(b.id)
    expect(viewA?.messages.map(message => message.text)).toContain('answer A')
    expect(viewB?.messages.map(message => message.text)).toContain('answer B')
    expect(viewB?.messages.some(message => message.text.includes('A'))).toBe(false)
  })
})

describe('model catalog reasoning', () => {
  it('keeps the default model with its reasoning even when no provider lists it', async () => {
    const llm: LlmStreamLike = {
      stream: () => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })(),
      listProviders: () => [],
      resolveModelInfo: async () => ({ reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High' }] } }),
    }
    const db = new IndependentStore(':memory:', { now: () => 1 })
    const api = new IndependentService(db, llm, { currentSelection: () => ({ provider: 'p', model: 'default' }) })
    await expect(api.models()).resolves.toEqual({
      default: { provider: 'p', model: 'default' },
      models: [{ provider: 'p', model: 'default', name: 'default', reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: 'High' }] } }],
    })
  })

  it('includes reasoning efforts and default effort from the host resolver', async () => {
    const llm: LlmStreamLike = {
      stream: () => (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })(),
      listProviders: () => [{ id: 'p', name: 'P' }],
      listModels: async () => [{ provider: 'p', id: 'm', name: 'Model M' }],
      resolveModelInfo: async () => ({ reasoning: { defaultEffort: 'medium', efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }] } }),
    }
    const db = new IndependentStore(':memory:', { now: () => 1 })
    const api = new IndependentService(db, llm, { currentSelection: () => ({ provider: 'p', model: 'm' }) })
    await expect(api.models()).resolves.toEqual({
      default: { provider: 'p', model: 'm' },
      models: [{
        provider: 'p', model: 'm', name: 'Model M',
        reasoning: { defaultEffort: 'medium', efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }] },
      }],
    })
  })
})

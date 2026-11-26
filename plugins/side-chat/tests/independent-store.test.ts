import { describe, expect, it } from 'vitest'
import { IndependentStore } from '../src/host/independent-store.ts'

function store(): IndependentStore {
  let now = 100
  return new IndependentStore(':memory:', { now: () => now++ })
}

describe('IndependentStore', () => {
  it('creates a chat, sets it active and keeps drafts and quotes', () => {
    const db = store()
    const chat = db.createChat('parent-a', { title: '侧聊 1' })
    expect(chat).toMatchObject({ parentSessionId: 'parent-a', status: 'open', draftText: '', firstSendDone: false })
    db.updateDraft(chat.id, 'hello')
    db.addQuote(chat.id, { id: 'q1', text: 'quoted', createdAt: 1 })
    const state = db.listParent('parent-a')
    expect(state.activeId).toBe(chat.id)
    expect(state.chats[0]).toMatchObject({ draftText: 'hello', pendingQuotes: [{ id: 'q1' }] })
    db.removeQuote(chat.id, 'q1')
    expect(db.getChat(chat.id)?.pendingQuotes).toEqual([])
  })

  it('marks the first send and records user/assistant messages idempotently', () => {
    const db = store()
    const chat = db.createChat('parent-a')
    db.addQuote(chat.id, { id: 'q1', text: 'quoted', createdAt: 1 })
    const user = db.beginSend(chat.id, { requestId: 'req-1', text: 'question', quoteIds: ['q1'], background: { text: 'bg' } })
    expect(user).toMatchObject({ role: 'user', text: 'question', status: 'pending' })
    expect(user.quotes.map(quote => quote.id)).toEqual(['q1'])
    expect(db.beginSend(chat.id, { requestId: 'req-1', text: 'question' }).id).toBe(user.id)
    db.completeSend(chat.id, 'req-1', 'answer')
    expect(db.messages(chat.id)[1]).toMatchObject({ role: 'assistant', text: 'answer', status: 'complete' })
    expect(db.getChat(chat.id)?.firstSendDone).toBe(true)
    expect(db.messages(chat.id).map(message => message.status)).toEqual(['complete', 'complete'])
  })

  it('records failures, archives across parents and deletes plugin data', () => {
    const db = store()
    const first = db.createChat('parent-a')
    const second = db.createChat('parent-b')
    db.beginSend(first.id, { requestId: 'req-1', text: 'q' })
    db.failSend(first.id, 'req-1', 'model failed')
    expect(db.messages(first.id)[0]).toMatchObject({ status: 'error', error: 'model failed' })
    db.setStatus(first.id, 'archived', 'manual')
    db.setStatus(second.id, 'archiving', 'manual')
    expect(db.archived().map(chat => chat.id).sort()).toEqual([first.id, second.id].sort())
    db.deleteChat(first.id)
    expect(db.getChat(first.id)).toBeUndefined()
    expect(db.messages(first.id)).toEqual([])
  })

  it('persists model overrides and background snapshots', () => {
    const db = store()
    const chat = db.createChat('parent-a')
    db.setModel(chat.id, { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' })
    db.setBackground(chat.id, { text: 'bg', fromSeq: 1, toSeq: 2 })
    expect(db.getChat(chat.id)).toMatchObject({
      model: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' },
      backgroundText: 'bg',
      backgroundFromSeq: 1,
      backgroundToSeq: 2,
    })
  })
})

describe('IndependentStore integrity', () => {
  it('reports corrupt quotes instead of returning an empty list', () => {
    const db = new IndependentStore(':memory:', { now: () => 1 })
    const chat = db.createChat('parent-a')
    ;(db as any).db.prepare('UPDATE chats SET pending_quotes = ? WHERE id = ?').run('{bad', chat.id)
    expect(() => db.getChat(chat.id)).toThrow('侧聊引用记录损坏')
  })

  it('rejects an unknown stored status', () => {
    const db = new IndependentStore(':memory:', { now: () => 1 })
    const chat = db.createChat('parent-a')
    ;(db as any).db.prepare("UPDATE chats SET status = 'broken' WHERE id = ?").run(chat.id)
    expect(() => db.listParent('parent-a')).toThrow('侧聊状态无效')
  })

  it('rejects an unsupported schema version', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'side-chat-version-'))
    const file = join(dir, 'db.sqlite')
    const raw = new DatabaseSync(file)
    raw.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO meta VALUES ('schema_version','99');")
    raw.close()
    try {
      expect(() => new IndependentStore(file, { now: () => 1 })).toThrow('不支持的侧聊数据版本')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('active chat handoff', () => {
  it('activates another open chat when the active one is closed or archived', () => {
    const db = store()
    const first = db.createChat('parent-a')
    const second = db.createChat('parent-a')
    expect(db.listParent('parent-a').activeId).toBe(second.id)
    db.setStatus(second.id, 'saved')
    expect(db.listParent('parent-a').activeId).toBe(first.id)
    db.setStatus(first.id, 'archived', 'manual')
    expect(db.listParent('parent-a').activeId).toBeUndefined()
  })
})

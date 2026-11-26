import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import type {
  IndependentChat,
  IndependentMessage,
  IndependentParentState,
  IndependentQuote,
  IndependentStatus,
  ModelChoice,
} from '../shared/independent.ts'

export const SCHEMA_VERSION = 2

interface ChatRow {
  id: string
  parent_id: string
  title: string
  status: string
  archived_reason: string | null
  draft_text: string
  pending_quotes: string
  model_provider: string | null
  model_id: string | null
  model_reasoning: string | null
  background_text: string | null
  background_from_seq: number | null
  background_to_seq: number | null
  background_created_at: number | null
  first_send_done: number
  created_at: number
  updated_at: number
}

interface MessageRow {
  id: number
  chat_id: string
  role: string
  text: string
  quotes: string
  background_text: string | null
  status: string
  error: string | null
  request_id: string | null
  created_at: number
}

const STATUSES: readonly IndependentStatus[] = ['open', 'saved', 'archiving', 'archived']

export class IndependentStoreError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'IndependentStoreError'
  }
}

function quotesOf(raw: string): readonly IndependentQuote[] {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new IndependentStoreError('side-chat/corrupt-record', '侧聊引用记录损坏。')
  }
  if (!Array.isArray(value)) throw new IndependentStoreError('side-chat/corrupt-record', '侧聊引用记录格式无效。')
  return value as IndependentQuote[]
}

function chatOf(row: ChatRow): IndependentChat {
  if (!STATUSES.includes(row.status as IndependentStatus)) {
    throw new IndependentStoreError('side-chat/corrupt-record', `侧聊状态无效：${row.status}`)
  }
  const status = row.status as IndependentStatus
  const model: ModelChoice | undefined = row.model_provider === null || row.model_id === null
    ? undefined
    : {
        provider: row.model_provider,
        model: row.model_id,
        ...(row.model_reasoning === null ? {} : { reasoningEffort: row.model_reasoning }),
      }
  return {
    id: row.id,
    parentSessionId: row.parent_id,
    title: row.title,
    status,
    ...(row.archived_reason === null ? {} : { archivedReason: row.archived_reason as 'manual' | 'parent-removed' }),
    draftText: row.draft_text,
    pendingQuotes: quotesOf(row.pending_quotes),
    ...(model === undefined ? {} : { model }),
    ...(row.background_text === null ? {} : { backgroundText: row.background_text }),
    ...(row.background_from_seq === null ? {} : { backgroundFromSeq: row.background_from_seq }),
    ...(row.background_to_seq === null ? {} : { backgroundToSeq: row.background_to_seq }),
    ...(row.background_created_at === null ? {} : { backgroundCreatedAt: row.background_created_at }),
    firstSendDone: row.first_send_done === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function messageOf(row: MessageRow): IndependentMessage {
  const role = row.role === 'assistant' ? 'assistant' : row.role === 'user' ? 'user' : undefined
  if (role === undefined) throw new IndependentStoreError('side-chat/corrupt-record', `消息角色无效：${row.role}`)
  if (row.status !== 'pending' && row.status !== 'complete' && row.status !== 'error') {
    throw new IndependentStoreError('side-chat/corrupt-record', `消息状态无效：${row.status}`)
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    role,
    text: row.text,
    quotes: quotesOf(row.quotes),
    ...(row.background_text === null ? {} : { backgroundText: row.background_text }),
    status: row.status,
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.request_id === null ? {} : { requestId: row.request_id }),
    createdAt: row.created_at,
  }
}

/** SQLite owner of independent side-chat sessions and messages. */
export class IndependentStore {
  private readonly db: DatabaseSync
  private readonly now: () => number

  constructor(path: string, options: { now?: () => number } = {}) {
    this.db = new DatabaseSync(path)
    this.now = options.now ?? (() => Date.now())
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.migrate()
    this.recoverPending()
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);')
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined
    if (row === undefined) {
      this.createSchema()
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION))
      return
    }
    if (row.value !== '1' && row.value !== String(SCHEMA_VERSION)) {
      throw new IndependentStoreError('side-chat/schema-unsupported', `不支持的侧聊数据版本：${row.value}`)
    }
    if (row.value === '1') {
      this.migrateV1()
      this.db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION))
      return
    }
    this.createSchema()
  }

  private createSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS parents (
        parent_id TEXT PRIMARY KEY,
        active_id TEXT,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        parent_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        archived_reason TEXT,
        draft_text TEXT NOT NULL DEFAULT '',
        pending_quotes TEXT NOT NULL DEFAULT '[]',
        model_provider TEXT,
        model_id TEXT,
        model_reasoning TEXT,
        background_text TEXT,
        background_from_seq INTEGER,
        background_to_seq INTEGER,
        background_created_at INTEGER,
        first_send_done INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chats_parent ON chats(parent_id, created_at);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        quotes TEXT NOT NULL DEFAULT '[]',
        background_text TEXT,
        status TEXT NOT NULL,
        error TEXT,
        request_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
      CREATE UNIQUE INDEX IF NOT EXISTS messages_request_role
        ON messages(chat_id, request_id, role) WHERE request_id IS NOT NULL;
    `)
  }

  private migrateV1(): void {
    this.db.exec('PRAGMA foreign_keys = OFF;')
    try {
      this.db.exec('BEGIN')
      this.db.exec('ALTER TABLE messages RENAME TO messages_v1;')
      this.createSchema()
      this.db.exec(`INSERT INTO messages (id, chat_id, role, text, quotes, background_text, status, error, request_id, created_at)
        SELECT id, chat_id, role, text, quotes, background_text, status, error, request_id, created_at FROM messages_v1;`)
      this.db.exec('DROP TABLE messages_v1;')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;')
    }
  }

  close(): void { this.db.close() }

  private recoverPending(): void {
    this.db.prepare("UPDATE messages SET status = 'error', error = COALESCE(error, '上次生成未完成') WHERE status = 'pending'").run()
  }

  private row(id: string): ChatRow | undefined {
    return this.db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as ChatRow | undefined
  }

  listParent(parentId: string): IndependentParentState {
    const chats = this.db.prepare('SELECT * FROM chats WHERE parent_id = ? ORDER BY created_at ASC').all(parentId) as unknown as ChatRow[]
    const parent = this.db.prepare('SELECT active_id FROM parents WHERE parent_id = ?').get(parentId) as { active_id: string | null } | undefined
    const mapped = chats.map(chatOf)
    const activeId = parent?.active_id == null ? undefined : mapped.find(chat => chat.id === parent.active_id)?.id
    return { ...(activeId === undefined ? {} : { activeId }), chats: mapped }
  }

  getChat(chatId: string): IndependentChat | undefined {
    const row = this.row(chatId)
    return row === undefined ? undefined : chatOf(row)
  }

  createChat(parentId: string, options: { id?: string; title?: string } = {}): IndependentChat {
    const id = options.id ?? `side-chat-${randomUUID()}`
    const now = this.now()
    this.db.prepare(`INSERT INTO chats
      (id, parent_id, title, status, draft_text, pending_quotes, first_send_done, created_at, updated_at)
      VALUES (?, ?, ?, 'open', '', '[]', 0, ?, ?)`).run(id, parentId, options.title ?? '新侧聊', now, now)
    this.setActive(parentId, id)
    return this.getChat(id)!
  }

  setActive(parentId: string, chatId?: string): void {
    this.db.prepare(`INSERT INTO parents (parent_id, active_id, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(parent_id) DO UPDATE SET active_id = excluded.active_id, updated_at = excluded.updated_at`)
      .run(parentId, chatId ?? null, this.now())
  }

  updateDraft(chatId: string, text: string): void {
    this.requireOpen(chatId)
    this.db.prepare('UPDATE chats SET draft_text = ?, updated_at = ? WHERE id = ?').run(text, this.now(), chatId)
  }

  setStatus(chatId: string, status: IndependentStatus, reason?: 'manual' | 'parent-removed'): void {
    const chat = this.row(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    this.transaction(() => {
      this.db.prepare('UPDATE chats SET status = ?, archived_reason = ?, updated_at = ? WHERE id = ?')
        .run(status, reason ?? null, this.now(), chatId)
      if (status === 'open') return
      const next = this.db.prepare("SELECT id FROM chats WHERE parent_id = ? AND id <> ? AND status = 'open' ORDER BY created_at ASC LIMIT 1")
        .get(chat.parent_id, chatId) as { id: string } | undefined
      this.db.prepare('UPDATE parents SET active_id = ?, updated_at = ? WHERE parent_id = ? AND active_id = ?')
        .run(next?.id ?? null, this.now(), chat.parent_id, chatId)
    })
  }

  setModel(chatId: string, model?: ModelChoice): void {
    this.requireOpen(chatId)
    this.db.prepare('UPDATE chats SET model_provider = ?, model_id = ?, model_reasoning = ?, updated_at = ? WHERE id = ?')
      .run(model?.provider ?? null, model?.model ?? null, model?.reasoningEffort ?? null, this.now(), chatId)
  }

  setBackground(chatId: string, background: { text: string; fromSeq?: number; toSeq?: number }): void {
    const now = this.now()
    this.db.prepare(`UPDATE chats SET background_text = ?, background_from_seq = ?, background_to_seq = ?,
      background_created_at = ?, updated_at = ? WHERE id = ?`)
      .run(background.text, background.fromSeq ?? null, background.toSeq ?? null, now, now, chatId)
  }

  private requireOpen(chatId: string): IndependentChat {
    const chat = this.getChat(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    if (chat.status !== 'open') throw new IndependentStoreError('side-chat/not-open', '侧聊当前不可编辑。')
    return chat
  }

  addQuote(chatId: string, quote: IndependentQuote): void {
    const chat = this.requireOpen(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    const next = [...chat.pendingQuotes.filter(item => item.id !== quote.id), quote]
    this.db.prepare('UPDATE chats SET pending_quotes = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), this.now(), chatId)
  }

  removeQuote(chatId: string, quoteId: string): void {
    const chat = this.requireOpen(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    this.db.prepare('UPDATE chats SET pending_quotes = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(chat.pendingQuotes.filter(item => item.id !== quoteId)), this.now(), chatId)
  }

  clearQuotes(chatId: string): void {
    this.requireOpen(chatId)
    this.db.prepare("UPDATE chats SET pending_quotes = '[]', updated_at = ? WHERE id = ?").run(this.now(), chatId)
  }

  messages(chatId: string): readonly IndependentMessage[] {
    return (this.db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC').all(chatId) as unknown as MessageRow[])
      .map(messageOf)
  }

  view(chatId: string): { chat: IndependentChat; messages: readonly IndependentMessage[] } | undefined {
    const chat = this.getChat(chatId)
    return chat === undefined ? undefined : { chat, messages: this.messages(chatId) }
  }

  archived(): readonly IndependentChat[] {
    return (this.db.prepare("SELECT * FROM chats WHERE status IN ('archiving','archived') ORDER BY updated_at DESC").all() as unknown as ChatRow[])
      .map(chatOf)
  }

  requestMessage(chatId: string, requestId: string): IndependentMessage | undefined {
    const row = this.db.prepare("SELECT * FROM messages WHERE chat_id = ? AND request_id = ? AND role = 'user'").get(chatId, requestId) as MessageRow | undefined
    return row === undefined ? undefined : messageOf(row)
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN')
    try {
      const value = operation()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Accept a submission atomically: record it and clear the draft/used quotes. */
  beginSend(chatId: string, input: {
    requestId: string
    text: string
    quoteIds?: readonly string[]
    background?: { text: string; fromSeq?: number; toSeq?: number }
  }): IndependentMessage {
    const existing = this.requestMessage(chatId, input.requestId)
    if (existing !== undefined) return existing
    const chat = this.getChat(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    if (chat.status !== 'open') throw new IndependentStoreError('side-chat/not-open', '侧聊当前不可发送。')
    const wanted = input.quoteIds === undefined ? chat.pendingQuotes : chat.pendingQuotes.filter(quote => input.quoteIds!.includes(quote.id))
    const now = this.now()
    const message = this.transaction(() => {
      const result = this.db.prepare(`INSERT INTO messages (chat_id, role, text, quotes, background_text, status, request_id, created_at)
        VALUES (?, 'user', ?, ?, ?, 'pending', ?, ?)`)
        .run(chatId, input.text, JSON.stringify(wanted), input.background?.text ?? null, input.requestId, now)
      const remaining = chat.pendingQuotes.filter(quote => !wanted.some(used => used.id === quote.id))
      this.db.prepare('UPDATE chats SET draft_text = ?, pending_quotes = ?, updated_at = ? WHERE id = ?')
        .run('', JSON.stringify(remaining), now, chatId)
      if (input.background !== undefined) {
        this.db.prepare(`UPDATE chats SET background_text = ?, background_from_seq = ?, background_to_seq = ?,
          background_created_at = ? WHERE id = ?`)
          .run(input.background.text, input.background.fromSeq ?? null, input.background.toSeq ?? null, now, chatId)
      }
      return messageOf(this.db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(result.lastInsertRowid)) as unknown as MessageRow)
    })
    return message
  }

  retrySend(chatId: string, requestId: string): void {
    this.db.prepare("UPDATE messages SET status = 'pending', error = NULL WHERE chat_id = ? AND request_id = ? AND role = 'user'").run(chatId, requestId)
  }

  completeSend(chatId: string, requestId: string, text: string): void {
    this.transaction(() => {
      this.db.prepare("UPDATE messages SET status = 'complete' WHERE chat_id = ? AND request_id = ? AND role = 'user'").run(chatId, requestId)
      this.db.prepare(`INSERT OR IGNORE INTO messages (chat_id, role, text, quotes, status, request_id, created_at)
        VALUES (?, 'assistant', ?, '[]', 'complete', ?, ?)`).run(chatId, text, requestId, this.now())
      this.db.prepare('UPDATE chats SET first_send_done = 1, updated_at = ? WHERE id = ?').run(this.now(), chatId)
    })
  }

  failSend(chatId: string, requestId: string, error: string): void {
    this.db.prepare("UPDATE messages SET status = 'error', error = ? WHERE chat_id = ? AND request_id = ? AND role = 'user'").run(error, chatId, requestId)
  }

  hasPending(chatId: string): boolean {
    return this.db.prepare("SELECT 1 FROM messages WHERE chat_id = ? AND status = 'pending' LIMIT 1").get(chatId) !== undefined
  }

  deleteChat(chatId: string): void {
    const chat = this.getChat(chatId)
    if (chat === undefined) throw new IndependentStoreError('side-chat/not-found', '侧聊不存在。')
    if (chat.status !== 'archived') throw new IndependentStoreError('side-chat/not-archived', '只能永久删除已归档侧聊。')
    this.transaction(() => {
      this.db.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
      this.db.prepare('UPDATE parents SET active_id = NULL WHERE active_id = ?').run(chatId)
    })
  }

  archiveParent(parentId: string, reason: 'manual' | 'parent-removed' = 'parent-removed'): void {
    this.transaction(() => {
      this.db.prepare(`UPDATE chats SET status = CASE
          WHEN EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = chats.id AND m.status = 'pending')
            THEN 'archiving' ELSE 'archived' END,
        archived_reason = ?, updated_at = ? WHERE parent_id = ? AND status IN ('open','saved','archiving')`)
        .run(reason, this.now(), parentId)
      this.db.prepare('UPDATE parents SET active_id = NULL WHERE parent_id = ?').run(parentId)
    })
  }

  pendingRequests(): readonly { chatId: string; requestId: string }[] {
    return this.db.prepare("SELECT chat_id as chatId, request_id as requestId FROM messages WHERE status = 'pending' AND request_id IS NOT NULL")
      .all() as unknown as { chatId: string; requestId: string }[]
  }
}

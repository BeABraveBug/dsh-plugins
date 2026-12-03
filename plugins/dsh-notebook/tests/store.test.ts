import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NotebookStore } from '../src/host/store.ts'
import { StoreError } from '../src/host/errors.ts'

let home: string
let store: NotebookStore
let root: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'dsh-notebook-store-'))
  store = new NotebookStore(home)
  root = join(home, 'data')
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

async function choose(): Promise<void> {
  await store.chooseStorage(root)
}

async function addPdfs(): Promise<{ first: string; second: string }> {
  const dir = join(home, 'pdfs')
  await mkdir(dir, { recursive: true })
  const first = join(dir, 'alpha.pdf')
  const second = join(dir, 'beta.pdf')
  await writeFile(first, 'pdf-one')
  await writeFile(second, 'pdf-two')
  const result = await store.addSources([first, second])
  return { first: result.added[0]?.id ?? '', second: result.added[1]?.id ?? '' }
}

describe('settings and library', () => {
  it('starts unconfigured and persists the confirmed storage root', async () => {
    const initial = await store.getSettings()
    expect(initial.configured).toBe(false)
    expect(initial.storageRoot).toBe(join(home, 'Documents', 'dsh-notebook'))

    const chosen = await store.chooseStorage(root)
    expect(chosen.configured).toBe(true)
    expect(chosen.storageRoot).toBe(root)
    expect(chosen.available).toBe(true)
    await expect(stat(join(root, 'library.json'))).rejects.toMatchObject({ code: 'ENOENT' })

    const reopened = new NotebookStore(home)
    const state = await reopened.getSettings()
    expect(state.storageRoot).toBe(root)
  })

  it('rejects a storage path that cannot be a directory', async () => {
    const file = join(home, 'not-a-dir')
    await writeFile(file, 'x')
    await expect(store.chooseStorage(file)).rejects.toMatchObject({ code: 'notebook/storage-unavailable' })
  })

  it('registers PDFs once and reports skipped entries', async () => {
    await choose()
    const { first, second } = await addPdfs()
    expect(first).not.toBe('')
    expect(second).not.toBe('')

    const duplicate = await store.addSources([join(home, 'pdfs', 'alpha.pdf')])
    expect(duplicate.added).toHaveLength(0)
    expect(duplicate.skipped[0]?.reason).toContain('已在资料库')

    const missing = await store.addSources([join(home, 'pdfs', 'missing.pdf')])
    expect(missing.skipped[0]?.reason).toContain('文件不可用')

    const sources = await store.listSources()
    expect(sources).toHaveLength(2)
    expect(sources.every(source => source.available)).toBe(true)
    expect(sources[0]?.fingerprint).toContain(':')
  })

  it('keeps the source id when the file is relocated', async () => {
    await choose()
    const { first } = await addPdfs()
    const replacement = join(home, 'pdfs', 'replacement.pdf')
    await writeFile(replacement, 'pdf-replacement')
    const relocated = await store.relocateSource(first, replacement)
    expect(relocated.id).toBe(first)
    expect(relocated.path).toBe(replacement)
    const library = await store.listSources()
    expect(library.find(source => source.id === first)?.name).toBe('replacement.pdf')
  })
})

describe('notebook records', () => {
  it('creates, renames and persists a notebook without a session', async () => {
    await choose()
    const { record, dir } = await store.createNotebook('  Research  ')
    expect(record.title).toBe('Research')
    expect(record.workspace.status).toBe('pending')
    expect(record.chats.dsh.sessionId).toBeUndefined()
    await expect(stat(join(dir, 'notebook.json'))).resolves.toBeTruthy()

    const renamed = await store.renameNotebook(record.id, 'Renamed')
    expect(renamed.title).toBe('Renamed')
    const list = await store.listNotebooks()
    expect(list.items[0]?.title).toBe('Renamed')
  })

  it('associates and removes sources without touching the library', async () => {
    await choose()
    const { first, second } = await addPdfs()
    const { record } = await store.createNotebook('Sources')
    await store.addSource(record.id, first)
    await store.addSource(record.id, second)
    let view = await store.readView(record.id)
    expect(view.notebook.sourceIds).toEqual([first, second])
    expect(view.sources).toHaveLength(2)

    await store.removeSource(record.id, first)
    view = await store.readView(record.id)
    expect(view.notebook.sourceIds).toEqual([second])
    expect(view.sources.map(source => source.id)).toEqual([second])
    expect(await store.listSources()).toHaveLength(2)
  })

  it('saves, updates and keeps note citations', async () => {
    await choose()
    const { record } = await store.createNotebook('Notes')
    const created = await store.saveNote(record.id, {
      title: '',
      body: '第一行标题\n正文',
      citations: [{ sourceId: 's1', sourceName: 'alpha.pdf', page: 2, text: '原文' }],
    })
    expect(created.title).toBe('第一行标题')
    expect(created.citations[0]?.page).toBe(2)
    expect(created.version).toBe(1)

    const updated = await store.saveNote(record.id, {
      id: created.id,
      baseVersion: created.version,
      title: '更新标题',
      body: '更新正文',
      citations: [],
    })
    expect(updated.id).toBe(created.id)
    expect(updated.title).toBe('更新标题')
    expect(updated.version).toBe(2)
    const view = await store.readView(record.id)
    expect(view.notebook.notes).toHaveLength(1)
    expect(view.notebook.notes[0]?.body).toBe('更新正文')

    await expect(store.saveNote(record.id, {
      id: created.id,
      baseVersion: created.version,
      title: '过期写入',
      body: '不应覆盖',
      citations: [],
    })).rejects.toMatchObject({ code: 'notebook/note-conflict' })
    expect((await store.readView(record.id)).notebook.notes[0]?.body).toBe('更新正文')
  })

  it('rejects a corrupt notebook file instead of replacing it', async () => {
    await choose()
    const { record, dir } = await store.createNotebook('Corrupt')
    await writeFile(join(dir, 'notebook.json'), '{not json')
    await expect(store.readView(record.id)).rejects.toMatchObject({ code: 'notebook/corrupt-record' })
    expect(await readFile(join(dir, 'notebook.json'), 'utf8')).toBe('{not json')
  })

  it('records both modes and the last mode choice', async () => {
    await choose()
    const { first } = await addPdfs()
    const { record } = await store.createNotebook('Modes')
    await store.addSource(record.id, first)
    await store.setMode(record.id, 'dsh')
    await store.setDshSession(record.id, 'session-1')
    await store.recordDshTurn(record.id, {
      requestId: 'req-1',
      question: '为什么？',
      evidence: [{ sourceId: first, sourceName: 'alpha.pdf', page: 1, text: '证据' }],
      gaps: [],
      status: 'pending',
      createdAt: new Date().toISOString(),
    })
    await store.setDshTurnStatus(record.id, 'req-1', 'done')
    const view = await store.readView(record.id)
    expect(view.notebook.chats.mode).toBe('dsh')
    expect(view.notebook.chats.dsh.sessionId).toBe('session-1')
    expect(view.notebook.chats.dsh.turns[0]?.status).toBe('done')
  })
})

describe('Notebook-owned chat', () => {
  it('keeps a failed question and retries the same evidence', async () => {
    await choose()
    const { first } = await addPdfs()
    const { record } = await store.createNotebook('Chat')
    await store.addSource(record.id, first)
    const evidence = [{ sourceId: first, sourceName: 'alpha.pdf', page: 1, text: '原始证据' }]
    const start = await store.beginChat(record.id, ' 问题 ', evidence, [])
    await store.failChat(record.id, start.assistantId, '模型失败')

    const view = await store.readView(record.id)
    expect(view.notebook.chats.notebook).toHaveLength(2)
    expect(view.notebook.chats.notebook[0]?.text).toBe('问题')
    expect(view.notebook.chats.notebook[1]?.status).toBe('error')

    const retry = await store.beginChatRetry(record.id)
    expect(retry?.assistantId).toBe(start.assistantId)
    expect(retry?.turn.question).toBe('问题')
    expect(retry?.turn.evidence[0]?.text).toBe('原始证据')
    await store.finishChat(record.id, start.assistantId, '回答', [{
      sourceId: first,
      sourceName: 'alpha.pdf',
      page: 1,
      text: '原始证据',
    }])
    const done = await store.readView(record.id)
    expect(done.notebook.chats.notebook[1]?.status).toBe('done')
    expect(done.notebook.chats.notebook[1]?.citations).toHaveLength(1)
  })

  it('rejects evidence from a source outside the notebook', async () => {
    await choose()
    const { first } = await addPdfs()
    const { record } = await store.createNotebook('Scope')
    await expect(store.beginChat(record.id, 'q', [{
      sourceId: first,
      sourceName: 'alpha.pdf',
      page: 1,
      text: '未关联',
    }], [])).rejects.toBeInstanceOf(StoreError)
  })
})

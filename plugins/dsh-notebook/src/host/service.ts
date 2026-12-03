import type {
  AddSourcesResult,
  ChatMode,
  Citation,
  DshTurn,
  Evidence,
  EvidenceGap,
  MessageStatus,
  Note,
  NoteInput,
  NotebookList,
  NotebookRecord,
  NotebookView,
  SettingsState,
  SourceInfo,
} from '../shared/types.ts'
import { browseDirectory } from './browse.ts'
import { StoreError } from './errors.ts'
import { generateReply, type ModelServices } from './model-gateway.ts'
import { notebookDir } from './paths.ts'
import type { NotebookStore } from './store.ts'
import type { WorkspaceRegistrar } from './workspace.ts'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Coordinates storage, DSH Workspaces, the default model and both conversation modes. */
export class NotebookService {
  constructor(
    private readonly store: NotebookStore,
    private readonly workspace: WorkspaceRegistrar,
    private readonly models: () => ModelServices | null,
  ) {}

  settings(): Promise<SettingsState> {
    return this.store.getSettings()
  }

  chooseStorage(path?: string): Promise<SettingsState> {
    return this.store.chooseStorage(path)
  }

  listSources(): Promise<SourceInfo[]> {
    return this.store.listSources()
  }

  browse(path?: string) {
    return browseDirectory(path)
  }

  addSources(paths: readonly string[]): Promise<AddSourcesResult> {
    return this.store.addSources(paths)
  }

  relocateSource(sourceId: string, path: string): Promise<SourceInfo> {
    return this.store.relocateSource(sourceId, path)
  }

  listNotebooks(): Promise<NotebookList> {
    return this.store.listNotebooks()
  }

  async createNotebook(title: string): Promise<NotebookView> {
    const created = await this.store.createNotebook(title)
    return this.registerWorkspace(created.record.id, created.dir)
  }

  async getNotebook(id: string): Promise<NotebookView> {
    const view = await this.store.readView(id)
    if (view.notebook.workspace.status !== 'pending') return view
    return this.retryWorkspace(id, view)
  }

  async renameNotebook(id: string, title: string): Promise<NotebookView> {
    await this.store.renameNotebook(id, title)
    return this.store.readView(id)
  }

  async addSource(id: string, sourceId: string): Promise<NotebookView> {
    await this.store.addSource(id, sourceId)
    return this.store.readView(id)
  }

  async removeSource(id: string, sourceId: string): Promise<NotebookView> {
    await this.store.removeSource(id, sourceId)
    return this.store.readView(id)
  }

  async retryWorkspaceRequest(id: string): Promise<NotebookView> {
    return this.retryWorkspace(id)
  }

  async saveNote(id: string, note: NoteInput): Promise<Note> {
    return this.store.saveNote(id, note)
  }

  async setMode(id: string, mode: ChatMode): Promise<NotebookRecord> {
    return this.store.setMode(id, mode)
  }

  async setDshSession(id: string, sessionId: string): Promise<NotebookRecord> {
    if (sessionId.trim() === '') throw new StoreError('notebook/bad-request', '会话标识不能为空。')
    return this.store.setDshSession(id, sessionId.trim())
  }

  async recordDshTurn(id: string, turn: Omit<DshTurn, 'status' | 'createdAt' | 'error'>): Promise<NotebookRecord> {
    if (turn.requestId.trim() === '') throw new StoreError('notebook/bad-request', '请求标识不能为空。')
    if (turn.question.trim() === '') throw new StoreError('notebook/bad-request', '问题不能为空。')
    return this.store.recordDshTurn(id, {
      ...turn,
      status: 'pending',
      createdAt: new Date().toISOString(),
    })
  }

  async setDshTurnStatus(id: string, requestId: string, status: MessageStatus, error?: string): Promise<NotebookRecord> {
    return this.store.setDshTurnStatus(id, requestId, status, error)
  }

  async sendChat(
    id: string,
    question: string,
    evidence: readonly Evidence[],
    gaps: readonly EvidenceGap[],
  ): Promise<NotebookView> {
    const models = this.requireModels()
    const start = await this.store.beginChat(id, question, evidence, gaps)
    return this.runChat(id, start.assistantId, start.turn, models)
  }

  async retryChat(id: string): Promise<NotebookView> {
    const models = this.requireModels()
    const start = await this.store.beginChatRetry(id)
    if (start === null) throw new StoreError('notebook/bad-request', '没有可重试的失败请求。')
    return this.runChat(id, start.assistantId, start.turn, models)
  }

  private async runChat(
    id: string,
    assistantId: string,
    turn: Parameters<typeof generateReply>[1],
    models: ModelServices,
  ): Promise<NotebookView> {
    let answer: string
    try {
      answer = await generateReply(models, turn)
    } catch (error: unknown) {
      await this.store.failChat(id, assistantId, messageOf(error)).catch(() => undefined)
      throw error
    }
    try {
      const citations = citationsFor(answer, turn.evidence)
      await this.store.finishChat(id, assistantId, answer, citations)
    } catch (error: unknown) {
      await this.store.failChat(id, assistantId, messageOf(error)).catch(() => undefined)
      throw error
    }
    return this.store.readView(id)
  }

  private requireModels(): ModelServices {
    let services: ModelServices | null
    try {
      services = this.models()
    } catch {
      services = null
    }
    if (services === null) {
      throw new StoreError('notebook/model-unavailable', '当前 DSH 未提供可用模型，请检查模型配置。')
    }
    return services
  }

  private async retryWorkspace(id: string, existing?: NotebookView): Promise<NotebookView> {
    const view = existing ?? await this.store.readView(id)
    const root = await this.store.storageRoot()
    const result = await this.workspace.ensure(notebookDir(root, id))
    if ('workspaceId' in result) {
      await this.store.setWorkspace(id, { status: 'registered', workspaceId: result.workspaceId })
    } else if (view.notebook.workspace.error !== result.error) {
      await this.store.setWorkspace(id, { status: 'pending', error: result.error })
    }
    return this.store.readView(id)
  }

  private async registerWorkspace(id: string, dir: string): Promise<NotebookView> {
    const result = await this.workspace.ensure(dir)
    if ('workspaceId' in result) {
      await this.store.setWorkspace(id, { status: 'registered', workspaceId: result.workspaceId })
    } else {
      await this.store.setWorkspace(id, { status: 'pending', error: result.error })
    }
    return this.store.readView(id)
  }
}

/** Map the evidence actually supplied this turn to clickable answer references. */
export function citationsFor(
  answer: string,
  evidence: readonly Evidence[],
): Citation[] {
  const markers = new Set<number>()
  for (const match of answer.matchAll(/\[(\d{1,3})\]/g)) {
    const index = Number(match[1])
    if (index >= 1 && index <= evidence.length) markers.add(index)
  }
  const picked = markers.size > 0
    ? [...markers].sort((left, right) => left - right).map(index => evidence[index - 1])
    : [...evidence]
  const seen = new Set<string>()
  const result: Citation[] = []
  for (const item of picked) {
    if (item === undefined) continue
    const key = `${item.sourceId}\u0000${item.page}\u0000${item.text.slice(0, 80)}`
    if (seen.has(key)) continue
    seen.add(key)
    const fingerprint = item.fingerprint
    result.push({
      sourceId: item.sourceId,
      sourceName: item.sourceName,
      page: item.page,
      text: item.text,
      ...(fingerprint === undefined ? {} : { fingerprint }),
    })
  }
  return result
}

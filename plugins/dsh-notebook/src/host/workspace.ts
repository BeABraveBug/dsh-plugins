/** Injectable seam over the DSH Workspace controller used during notebook creation. */
export interface WorkspaceControllerLike {
  create(request: { readonly path: string }): Promise<{
    readonly workspace: { readonly workspaceId: string; readonly path: string; readonly title: string }
    readonly created: boolean
  }>
}

export type WorkspaceResult =
  | { readonly workspaceId: string }
  | { readonly error: string }

/** Creates or reuses the DSH Workspace that owns one notebook directory. */
export class WorkspaceRegistrar {
  constructor(private readonly controller: () => WorkspaceControllerLike | undefined) {}

  async ensure(path: string): Promise<WorkspaceResult> {
    const controller = this.controller()
    if (controller === undefined) {
      return { error: '当前 DSH 未提供工作区服务，笔记本目录已保留，待服务可用后重试。' }
    }
    try {
      const result = await controller.create({ path })
      const workspaceId = result.workspace.workspaceId
      if (typeof workspaceId !== 'string' || workspaceId === '') {
        return { error: '工作区服务未返回工作区标识。' }
      }
      return { workspaceId }
    } catch (error: unknown) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
}

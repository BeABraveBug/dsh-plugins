import { NotebookStore } from './store.ts'
import { registerRoutes } from './routes.ts'

export const name = 'notebook'

interface HostContext {
  readonly inject: (names: readonly string[], callback: (ctx: any) => void) => unknown
  readonly effect: (effect: () => () => void, label?: string) => unknown
  readonly get: (name: string) => unknown
}

/**
 * Host half: owns the notebook records, registers one DSH Workspace per
 * notebook, and serves the Web half through authenticated Connection routes.
 */
export function apply(ctx: HostContext): void {
  const store = new NotebookStore()
  registerRoutes(ctx, store)
}

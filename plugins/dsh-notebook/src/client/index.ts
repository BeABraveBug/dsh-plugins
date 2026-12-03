import { createElement as h } from 'react'
import { createNotebookApi } from './api.ts'
import { NotebookApp } from './App.tsx'
import { readDeepLink } from './deeplink.ts'
import type { SessionsServiceLike } from './dsh-session.ts'
import { DICT_EN, DICT_ZH, NAMESPACE } from './i18n.ts'
import { NotebookIcon } from './icons.tsx'
import './styles/app.css'

export const name = 'notebook'
export const inject = ['layout', 'locale', 'slots']

interface ClientContext {
  readonly slots: {
    inject(name: string, callback: () => unknown): unknown
    register(registration: Record<string, unknown>, component: (props: any) => unknown): unknown
  }
  readonly locale: {
    register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): () => void
    bind(namespace: string): (key: string) => string
  }
  readonly sessions: SessionsServiceLike
  readonly layout: {
    readonly panelInfo?: { getSnapshot(): { readonly activePanelId: string | null } }
    selectPanel(panelId: string | null): void
  }
  readonly effect: (effect: () => () => void, label?: string) => unknown
}

/**
 * Browser half: one sidebar entry opens the Notebook `main` page. Both
 * conversation modes share the same sources, notes, and citation entry points.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NAMESPACE, { zh: DICT_ZH, en: DICT_EN }), 'notebook: dictionaries')
  const t = ctx.locale.bind(NAMESPACE)
  const api = createNotebookApi()
  let sessions: SessionsServiceLike | undefined
  try {
    sessions = ctx.sessions as SessionsServiceLike | undefined
  } catch {
    sessions = undefined
  }

  ctx.slots.inject('main', () => {
    const dispose = ctx.slots.register(
      { name: 'main', key: 'notebook', locale: NAMESPACE },
      () => h(NotebookApp, { t, api, ...(sessions === undefined ? {} : { sessions }) }),
    )
    if (readDeepLink() !== null) activateNotebookPanel(ctx)
    return dispose
  })

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { name: 'sidebar.panellist', id: 'notebook', order: 40, locale: NAMESPACE, label: () => t('panel.title') },
    (props: { size?: number }) => h(NotebookIcon, { size: props.size ?? 20 }),
  ))
}

/**
 * Select the Notebook main panel for a deep link. Registration order can race
 * the layout store, so retry briefly; a user-selected panel is never overridden.
 */
function activateNotebookPanel(ctx: ClientContext): void {
  let attempts = 0
  const activate = (): void => {
    try {
      if (ctx.layout.panelInfo?.getSnapshot().activePanelId === 'notebook') return
      ctx.layout.selectPanel('notebook')
    } catch {
      if (attempts < 5) {
        attempts += 1
        window.setTimeout(activate, 60)
      }
    }
  }
  activate()
  window.setTimeout(activate, 200)
}

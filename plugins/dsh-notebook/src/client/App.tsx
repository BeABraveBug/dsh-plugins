import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { NotebookApi, SettingsState } from './api.ts'
import type { SessionsServiceLike } from './dsh-session.ts'
import type { Translate } from './i18n.ts'
import { clearDeepLink, readDeepLink, replaceDeepLink, type DeepLink } from './deeplink.ts'
import { HomeScreen } from './HomeScreen.tsx'
import { NotebookScreen } from './NotebookScreen.tsx'
import { SetupScreen } from './SetupScreen.tsx'

type Route =
  | { readonly kind: 'home' }
  | { readonly kind: 'notebook'; readonly id: string; readonly standalone: DeepLink | null }

interface NotebookAppProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly sessions?: SessionsServiceLike
}

/** Top-level browser app: storage setup, notebook list, and one notebook workspace. */
export function NotebookApp({ t, api, sessions }: NotebookAppProps): ReactElement | null {
  const [settings, setSettings] = useState<SettingsState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [route, setRoute] = useState<Route>(() => {
    const link = readDeepLink()
    return link === null
      ? { kind: 'home' }
      : { kind: 'notebook', id: link.notebookId, standalone: link.view === undefined ? null : link }
  })
  const [homeVersion, setHomeVersion] = useState(0)

  const loadSettings = (): void => {
    setError(null)
    api.getSettings().then(setSettings).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  useEffect(loadSettings, [])

  if (error !== null) {
    return (
      <div className="dshnb dshnb-setup">
        <section className="dshnb-setup-card">
          <h1>{t('common.error')}</h1>
          <p className="dshnb-error" role="alert">{error}</p>
          <button type="button" className="dshnb-primary" onClick={loadSettings}>{t('common.retry')}</button>
        </section>
      </div>
    )
  }
  if (settings === null) {
    return <div className="dshnb dshnb-setup"><p className="dshnb-muted">{t('home.loading')}</p></div>
  }
  if (!settings.configured || !settings.available) {
    return (
      <SetupScreen
        t={t}
        api={api}
        settings={settings}
        onConfigured={next => {
          setSettings(next)
          setHomeVersion(value => value + 1)
        }}
      />
    )
  }
  if (route.kind === 'notebook') {
    return (
      <NotebookScreen
        key={`${route.id}:${route.standalone?.view ?? 'full'}`}
        t={t}
        api={api}
        {...(sessions === undefined ? {} : { sessions })}
        notebookId={route.id}
        {...(route.standalone === null ? {} : { standalone: route.standalone })}
        onOpenNotebook={() => {
          const link: DeepLink = { notebookId: route.id }
          setRoute({ kind: 'notebook', id: route.id, standalone: null })
          replaceDeepLink(link)
        }}
        onBack={() => {
          setRoute({ kind: 'home' })
          clearDeepLink()
          setHomeVersion(value => value + 1)
        }}
      />
    )
  }
  return (
    <HomeScreen
      key={homeVersion}
      t={t}
      api={api}
      onOpen={id => {
        const link: DeepLink = { notebookId: id }
        setRoute({ kind: 'notebook', id, standalone: null })
        replaceDeepLink(link)
      }}
    />
  )
}

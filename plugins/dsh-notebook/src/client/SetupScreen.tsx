import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import type { NotebookApi, SettingsState } from './api.ts'
import type { Translate } from './i18n.ts'

interface SetupScreenProps {
  readonly t: Translate
  readonly api: NotebookApi
  readonly settings: SettingsState
  readonly onConfigured: (settings: SettingsState) => void
}

/** First-open storage confirmation and recovery when the saved directory is unavailable. */
export function SetupScreen({ t, api, settings, onConfigured }: SetupScreenProps): ReactElement | null {
  const [mode, setMode] = useState<'default' | 'custom'>(settings.configured ? 'custom' : 'default')
  const [path, setPath] = useState(settings.configured ? settings.storageRoot : settings.defaultRoot)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(settings.configured && !settings.available ? settings.error ?? t('setup.unavailable') : null)

  useEffect(() => {
    if (settings.configured) {
      setPath(settings.storageRoot)
      if (!settings.available) setError(settings.error ?? t('setup.unavailable'))
    }
  }, [settings])

  const confirm = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await api.chooseStorage(mode === 'default' ? undefined : path)
      onConfigured(next)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dshnb dshnb-setup">
      <section className="dshnb-setup-card" aria-label={t('setup.title')}>
        <h1>{t('setup.title')}</h1>
        <p className="dshnb-muted">{t('setup.intro')}</p>
        {settings.configured && !settings.available && (
          <div className="dshnb-banner dshnb-banner--error" role="alert">
            <strong>{t('setup.unavailable')}</strong>
            <p>{error}</p>
            <div className="dshnb-actions">
              <button
                type="button"
                className="dshnb-text-button"
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  setError(null)
                  api.getSettings().then(onConfigured).catch((cause: unknown) => {
                    setError(cause instanceof Error ? cause.message : String(cause))
                  }).finally(() => setBusy(false))
                }}
              >
                {t('setup.retry')}
              </button>
              <button type="button" className="dshnb-text-button" onClick={() => { setError(null); setMode('custom') }}>{t('setup.rechoose')}</button>
            </div>
          </div>
        )}
        <div className="dshnb-choice" role="radiogroup" aria-label={t('setup.path')}>
          <label className={mode === 'default' ? 'dshnb-choice-row is-active' : 'dshnb-choice-row'}>
            <input type="radio" name="notebook-storage" checked={mode === 'default'} onChange={() => { setMode('default'); setPath(settings.defaultRoot) }} />
            <span>
              <strong>{t('setup.default')}</strong>
              <small className="dshnb-muted">{settings.defaultRoot}</small>
            </span>
          </label>
          <label className={mode === 'custom' ? 'dshnb-choice-row is-active' : 'dshnb-choice-row'}>
            <input type="radio" name="notebook-storage" checked={mode === 'custom'} onChange={() => setMode('custom')} />
            <span>
              <strong>{t('setup.custom')}</strong>
              <small className="dshnb-muted">{t('setup.path')}</small>
            </span>
          </label>
        </div>
        {mode === 'custom' && (
          <input
            className="dshnb-path-input"
            type="text"
            aria-label={t('setup.path')}
            value={path}
            spellCheck={false}
            onChange={event => setPath(event.target.value)}
          />
        )}
        {error !== null && <p className="dshnb-error" role="alert">{error}</p>}
        <div className="dshnb-actions">
          <button type="button" className="dshnb-primary" disabled={busy || (mode === 'custom' && path.trim() === '')} onClick={() => void confirm()}>
            {busy ? t('setup.checking') : t('setup.confirm')}
          </button>
        </div>
        <p className="dshnb-muted dshnb-small">{t('setup.defaultHint')}</p>
      </section>
    </div>
  )
}

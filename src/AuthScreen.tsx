import { useState, type FormEvent } from 'react'
import { appTranslations } from './appTranslations'
import { LanguagePicker, useI18n } from './i18n'

export type AuthSubmission =
  | { mode: 'signup'; companyName: string; name: string; email: string; password: string }
  | { mode: 'login'; email: string; password: string }
  | { mode: 'invite'; token: string; name: string; email: string; password: string }

interface AuthScreenProps {
  invite: string | null
  initialNotice?: string
  onSubmit: (submission: AuthSubmission) => Promise<string | void>
}

export function Brand() {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden="true"><span /></span>
      <span>Jug Ledger</span>
    </span>
  )
}

export function AuthScreen({ invite, initialNotice, onSubmit }: AuthScreenProps) {
  const { t } = useI18n(appTranslations)
  const [signup, setSignup] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(initialNotice ?? '')
  const mode = invite ? 'invite' : signup ? 'signup' : 'login'
  const heading = { signup: 'Create a company account', login: 'Sign in', invite: 'Join your delivery team' }[mode]

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const password = String(values.get('password') ?? '')
    const name = String(values.get('name') ?? '').trim()
    const email = String(values.get('email') ?? '').trim()
    const companyName = String(values.get('companyName') ?? '').trim()
    setNotice('')

    if (!email || !password || (mode !== 'login' && !name) || (mode === 'signup' && !companyName)) {
      setError('Fill in all fields.')
      return
    }
    if ((form.elements.namedItem('email') as HTMLInputElement).validity.typeMismatch) {
      setError('Enter a valid email address.')
      return
    }
    if (mode !== 'login' && password.length < 8) {
      setError('Use at least 8 characters.')
      return
    }

    const submission: AuthSubmission = invite
      ? { mode: 'invite', token: invite, name, email, password }
      : signup
        ? { mode: 'signup', companyName, name, email, password }
        : { mode: 'login', email, password }

    setBusy(true)
    setError('')
    try {
      const result = await onSubmit(submission)
      if (result) setNotice(result)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not sign in. Try again.')
    } finally {
      setBusy(false)
    }
  }

  function toggleMode() {
    setSignup(!signup)
    setError('')
    setNotice('')
  }

  return (
    <main className="auth-screen">
      <aside className="auth-intro" aria-labelledby="intro-heading">
        <Brand />
        <div className="auth-intro-content">
          <p className="auth-headline" id="intro-heading">{t('Know where your jugs are.')}</p>
          <p>{t('Track stock from the warehouse to your drivers and customers.')}</p>
          <ol className="custody-track" aria-label={t('Jug custody')}>
            <li><span aria-hidden="true" />{t('Warehouse')}</li>
            <li><span aria-hidden="true" />{t('Vehicles')}</li>
            <li><span aria-hidden="true" />{t('Customers')}</li>
          </ol>
        </div>
      </aside>

      <section className="auth-panel" aria-labelledby="auth-heading">
        <div className="auth-language"><LanguagePicker /></div>
        <div className="auth-form-wrap">
          <h1 id="auth-heading">{t(heading)}</h1>
          <form key={mode} className="auth-form" onSubmit={handleSubmit} noValidate>
            {mode === 'signup' && (
              <label className="field">
                <span>{t('Company name')}</span>
                <input name="companyName" autoComplete="organization" maxLength={120} required />
              </label>
            )}
            {mode !== 'login' && (
              <label className="field">
                <span>{t('Your name')}</span>
                <input name="name" autoComplete="name" maxLength={120} required />
              </label>
            )}
            <label className="field">
              <span>{t(mode === 'invite' ? 'Invited email' : 'Email')}</span>
              <input name="email" type="email" autoComplete="username" maxLength={254} required />
            </label>
            <label className="field">
              <span>{t('Password')}</span>
              <input name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'login' ? undefined : 8} maxLength={128} required />
              {mode !== 'login' && <small>{t('Use at least 8 characters.')}</small>}
            </label>
            {error && <p className="form-error" role="alert">{t(error)}</p>}
            {notice && <p className="form-status" role="status">{t(notice)}</p>}
            <button className="button" type="submit" disabled={busy}>
              {t(busy ? 'Please wait…' : { signup: 'Create company account', login: 'Sign in', invite: 'Join company' }[mode])}
            </button>
          </form>
          {mode !== 'invite' && (
            <p className="auth-switch">
              {t(signup ? 'Already have an account?' : 'New to Jug Ledger?')}{' '}
              <button type="button" className="text-button" disabled={busy} onClick={toggleMode}>
                {t(signup ? 'Sign in' : 'Create a company account')}
              </button>
            </p>
          )}
          {mode === 'invite' && <p className="auth-switch"><a href="/">{t('Back to sign in')}</a></p>}
        </div>
      </section>
    </main>
  )
}

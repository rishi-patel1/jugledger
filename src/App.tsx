import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AuthScreen, Brand, type AuthSubmission } from './AuthScreen'
import { appTranslations } from './appTranslations'
import type { EventInput, Workspace } from './contract'
import { readDriverSnapshot, saveDriverSnapshot } from './driverSnapshot'
import { LanguagePicker, useI18n } from './i18n'
import type { OwnerView } from './owner/OwnerWorkspace'
import { ApiFailure, workspaceApi } from './workspaceApi'

const DriverWorkspace = lazy(() => import('./driver/DriverWorkspace').then(({ DriverWorkspace }) => ({ default: DriverWorkspace })))
const OwnerWorkspace = lazy(() => import('./owner/OwnerWorkspace').then(({ OwnerWorkspace }) => ({ default: OwnerWorkspace })))

const ownerViews: { value: OwnerView; label: string }[] = [
  { value: 'inventory', label: 'Inventory' },
  { value: 'customers', label: 'Customers' },
  { value: 'drivers', label: 'Drivers' },
  { value: 'activity', label: 'Activity' },
]

function sameIdentity(first: Workspace, second: Workspace) {
  return first.user.id === second.user.id && first.company.id === second.company.id
}

export default function App() {
  const { t } = useI18n(appTranslations)
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.search).get('invite'))
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const currentWorkspace = useRef<Workspace | null>(null)
  const [loading, setLoading] = useState(!invite)
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<OwnerView>('inventory')
  const [signingOut, setSigningOut] = useState(false)

  const applyWorkspace = useCallback((snapshot: Workspace | null) => {
    currentWorkspace.current = snapshot
    setWorkspace(snapshot)
    void saveDriverSnapshot(snapshot)
  }, [])

  useEffect(() => {
    if (invite) return
    let active = true

    async function openWorkspace() {
      try {
        const snapshot = navigator.onLine ? await workspaceApi.getWorkspace() : await readDriverSnapshot()
        if (active) applyWorkspace(snapshot)
      } catch (error) {
        const mayBeOffline = !(error instanceof ApiFailure) || error.status >= 500
        const cached = mayBeOffline ? await readDriverSnapshot() : null
        if (active && cached) applyWorkspace(cached)
        else if (active) setNotice('Could not open your workspace. Sign in again to retry.')
      } finally {
        if (active) setLoading(false)
      }
    }

    void openWorkspace()
    return () => { active = false }
  }, [applyWorkspace, invite])

  useEffect(() => workspaceApi.onSignOut(() => applyWorkspace(null)), [applyWorkspace])

  useEffect(() => {
    async function refreshWorkspace() {
      const beforeRefresh = currentWorkspace.current
      if (!beforeRefresh || !navigator.onLine || document.hidden) return
      try {
        const refreshed = await workspaceApi.getWorkspace()
        if (currentWorkspace.current !== beforeRefresh) return
        if (refreshed && sameIdentity(refreshed, beforeRefresh)) {
          applyWorkspace(refreshed)
        } else {
          applyWorkspace(null)
          setNotice('Your sign-in has changed. Sign in again to continue.')
        }
      } catch (error) {
        if (currentWorkspace.current === beforeRefresh && error instanceof ApiFailure && [401, 403].includes(error.status)) {
          applyWorkspace(null)
          setNotice('Your sign-in has changed. Sign in again to continue.')
        }
      }
    }
    window.addEventListener('online', refreshWorkspace)
    document.addEventListener('visibilitychange', refreshWorkspace)
    const refreshTimer = window.setInterval(refreshWorkspace, 20_000)
    return () => {
      window.removeEventListener('online', refreshWorkspace)
      document.removeEventListener('visibilitychange', refreshWorkspace)
      window.clearInterval(refreshTimer)
    }
  }, [applyWorkspace])

  const onWorkspace = useCallback((snapshot: Workspace) => {
    const current = currentWorkspace.current
    if (current && sameIdentity(snapshot, current)) applyWorkspace(snapshot)
  }, [applyWorkspace])

  const userId = workspace?.user.id
  const companyId = workspace?.company.id
  const postEvent = useCallback((event: EventInput) => {
    const current = currentWorkspace.current
    if (!current || current.user.id !== userId || current.company.id !== companyId) {
      throw new ApiFailure('Your sign-in has changed. Sign in again to continue.', 401)
    }
    return workspaceApi.postEvent(event, current)
  }, [companyId, userId])

  async function submitAuth(submission: AuthSubmission) {
    const account = await workspaceApi.authenticate(submission)
    if (account) {
      applyWorkspace(account)
      setNotice('')
      setView('inventory')
      if (invite) {
        window.history.replaceState(null, '', window.location.pathname)
        setInvite(null)
      }
      return
    }
    return 'Check your email to confirm your account, then sign in.'
  }

  async function signOut() {
    setSigningOut(true)
    setNotice('')
    try {
      await workspaceApi.signOut()
      await saveDriverSnapshot(null)
      applyWorkspace(null)
    } catch {
      setNotice('Could not sign out. Reconnect and try again.')
    } finally {
      setSigningOut(false)
    }
  }

  if (loading) return <main className="loading-screen"><p role="status">{t('Opening your workspace…')}</p></main>
  if (!workspace || invite) return <AuthScreen key={notice} invite={invite} initialNotice={notice} onSubmit={submitAuth} />

  const signOutButton = <button type="button" className="text-button" onClick={signOut} disabled={signingOut}>{t('Sign out')}</button>
  const errorNotice = notice ? <p className="form-error shell-notice" role="alert">{t(notice)}</p> : null
  const workspaceLoading = <p role="status">{t('Opening your workspace…')}</p>

  if (workspace.user.role === 'driver') {
    return (
      <div className="driver-shell">
        <header className="driver-header">
          <span className="driver-company">{workspace.company.name}</span>
          <div className="driver-header-actions"><LanguagePicker />{signOutButton}</div>
        </header>
        <div className="driver-content">
          {errorNotice}
          <Suspense fallback={workspaceLoading}>
            <DriverWorkspace key={workspace.user.id} workspace={workspace} onWorkspace={onWorkspace} postEvent={postEvent} />
          </Suspense>
        </div>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <aside className="app-rail">
        <Brand />
        <p className="app-company">{workspace.company.name}</p>
        <nav className="app-nav" aria-label={t('Company navigation')}>
          {ownerViews.map(({ value, label }) => (
            <button key={value} type="button" aria-current={view === value ? 'page' : undefined} onClick={() => setView(value)}>{t(label)}</button>
          ))}
        </nav>
        <div className="app-account">
          <span>{workspace.user.name}</span>
          <LanguagePicker />
          {signOutButton}
        </div>
      </aside>
      <main className="app-content">
        {errorNotice}
        <Suspense fallback={workspaceLoading}>
          <OwnerWorkspace
            workspace={workspace}
            view={view}
            setView={setView}
            onWorkspace={onWorkspace}
            postEvent={postEvent}
            addCustomer={workspaceApi.addCustomer}
            addAssignment={workspaceApi.addAssignment}
            makeInvite={workspaceApi.invite}
          />
        </Suspense>
      </main>
    </div>
  )
}

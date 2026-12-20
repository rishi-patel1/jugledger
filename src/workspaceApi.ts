import { createClient } from '@supabase/supabase-js'
import type { AuthSubmission } from './AuthScreen'
import type { EventInput, NewAssignment, NewCustomer, Workspace } from './contract'

const url: string | undefined = import.meta.env.VITE_SUPABASE_URL
const publishableKey: string | undefined = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const client = url && publishableKey ? createClient(url, publishableKey, {
  global: {
    fetch: (input, options) => {
      const timeout = AbortSignal.timeout(15_000)
      const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout
      return fetch(input, { ...options, signal })
    },
  },
}) : null

export class ApiFailure extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = 'ApiFailure'
  }
}

export const connectionError = 'Unable to connect. Check your internet connection and try again.'

function connectedClient() {
  if (!client) throw new ApiFailure('This app needs a Supabase connection before you can sign in.', 503)
  return client
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error, status } = await connectedClient().rpc(name, args)
  if (error) {
    if (!status) throw new ApiFailure(connectionError, 503)
    throw new ApiFailure(error.message, status, error.code)
  }
  return data as T
}

async function getWorkspace(): Promise<Workspace | null> {
  if (!client) return null
  const { data, error } = await client.auth.getSession()
  if (error) {
    if (!error.status || error.status >= 500) throw new ApiFailure(connectionError, 503)
    return null
  }
  return data.session ? rpc<Workspace>('jug_workspace') : null
}

function authError(error: { code?: string; status?: number }, mode: AuthSubmission['mode']): ApiFailure {
  const status = error.status || 503
  switch (error.code) {
    case 'invalid_credentials': return new ApiFailure('Email or password is incorrect.', status)
    case 'email_not_confirmed': return new ApiFailure('Confirm your email address before signing in.', status)
    case 'email_address_not_authorized':
    case 'over_email_send_rate_limit': return new ApiFailure('Email confirmation is unavailable. Contact the app administrator.', status)
    case 'user_already_exists': return new ApiFailure('An account already exists for this email. Sign in to continue.', status)
    case 'weak_password': return new ApiFailure('Choose a stronger password and try again.', status)
    case 'unexpected_failure':
      if (mode === 'invite') return new ApiFailure('Ask the owner for a new invite and use the email address they invited.', status)
      break
  }
  return new ApiFailure(status >= 500 ? connectionError : 'Could not sign in. Try again.', status)
}

async function authenticate(submission: AuthSubmission): Promise<Workspace | null> {
  const { mode, email, password } = submission
  const { auth } = connectedClient()
  const result = mode === 'login' ? await auth.signInWithPassword({ email, password }) : await auth.signUp({
    email,
    password,
    options: {
      data: mode === 'signup'
        ? { name: submission.name, company_name: submission.companyName }
        : { name: submission.name, invite_token: submission.token },
      emailRedirectTo: window.location.origin,
    },
  })
  if (result.error) throw authError(result.error, mode)
  return result.data.session ? rpc<Workspace>('jug_workspace') : null
}

export const workspaceApi = {
  getWorkspace,
  authenticate,
  async signOut() {
    const { error } = await connectedClient().auth.signOut({ scope: 'local' })
    if (error) throw new ApiFailure('Could not sign out. Reconnect and try again.', error.status ?? 503)
  },
  onSignOut(callback: () => void) {
    const subscription = client?.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') callback()
    }).data.subscription
    return () => subscription?.unsubscribe()
  },
  addCustomer: (customer: NewCustomer) => rpc<Workspace>('jug_create_customer', { p_customer: customer }),
  addAssignment: (assignment: NewAssignment) => rpc<Workspace>('jug_assign_stop', { p_assignment: assignment }),
  invite: (email: string) => rpc<{ token: string }>('jug_invite_driver', { p_email: email }),
  postEvent(event: EventInput, workspace: Workspace) {
    return rpc<Workspace>('jug_post_event', {
      p_event: event,
      p_company_id: workspace.company.id,
      p_user_id: workspace.user.id,
    })
  },
}

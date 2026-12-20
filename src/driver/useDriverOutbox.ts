import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { EventInput, Workspace } from '../contract'
import { readOutbox, updateOutbox, type DriverEvent, type OutboxEntry } from './outboxStore'

interface OutboxActions {
  save: (event: DriverEvent, editingId?: string) => Promise<void>
  discard: (id: string) => Promise<void>
  retry: () => Promise<void>
}

type OutboxMessage = { workspace?: Workspace }

const syncedWithDifferentDetails = 'This entry was already synced with different details. Ask the owner to correct it.'

function subscribeOnline(callback: () => void) {
  window.addEventListener('online', callback)
  window.addEventListener('offline', callback)

  return () => {
    window.removeEventListener('online', callback)
    window.removeEventListener('offline', callback)
  }
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
    return error.status
  }
}

function isRejected(error: unknown, status: number | undefined) {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code === '22023' || error.code === '23514'
  }
  return status === 400 || status === 409 || status === 422
}

function canSend(entry: OutboxEntry | undefined, retryRejected: boolean) {
  return entry && entry.state !== 'conflict' && (entry.state !== 'rejected' || retryRejected)
}

export function useDriverOutbox(
  workspace: Workspace,
  onWorkspace: (updated: Workspace) => void,
  postEvent: (event: EventInput) => Promise<Workspace>,
) {
  const companyId = workspace.company.id
  const userId = workspace.user.id
  const scope = JSON.stringify([companyId, userId])
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
  const [snapshot, setSnapshot] = useState<{ scope: string; entries: OutboxEntry[] }>()
  const [syncing, setSyncing] = useState(false)
  const [notice, setNotice] = useState('')
  const actions = useRef<OutboxActions | null>(null)
  const api = useRef({ onWorkspace, postEvent })

  useEffect(() => {
    api.current = { onWorkspace, postEvent }
  }, [onWorkspace, postEvent])

  useEffect(() => {
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`jug-outbox:${scope}`)
    let active = true
    let running = false

    function publish(entries: OutboxEntry[]) {
      if (active) setSnapshot({ scope, entries })
    }

    function storageError() {
      if (active) setNotice('This phone could not access saved entries. Check browser storage and retry.')
    }

    function matchesAccount(next: Workspace) {
      return next.user.id === userId && next.company.id === companyId
    }

    async function update(change: (entries: OutboxEntry[]) => OutboxEntry[]) {
      const entries = await updateOutbox(scope, change)
      publish(entries)
      if (active) channel?.postMessage({} satisfies OutboxMessage)
      return entries
    }

    function changeEntry(
      id: string,
      change: (entry: OutboxEntry) => OutboxEntry[],
    ) {
      return update((entries) => entries.flatMap((entry) => entry.event.id === id ? change(entry) : [entry]))
    }

    async function drain(retryRejected: boolean) {
      while (active && navigator.onLine) {
        const [first] = await readOutbox(scope)
        if (!first || !canSend(first, retryRejected)) return

        const queued = await update((entries) => {
          const [current, ...remaining] = entries
          if (!current || current.event.id !== first.event.id || !canSend(current, retryRejected)) return entries
          return [{ event: current.event, state: 'sending' }, ...remaining]
        })
        const head = queued[0]
        if (!head || head.event.id !== first.event.id || head.state !== 'sending') continue
        if (!active) return
        retryRejected = false

        let next: Workspace
        try {
          next = await api.current.postEvent(head.event)
        } catch (error) {
          const status = errorStatus(error)
          const message = error instanceof Error ? error.message : 'The entry could not be synced. Check the counts or ask the owner for help.'
          if (message === syncedWithDifferentDetails || isRejected(error, status)) {
            const state = message === syncedWithDifferentDetails ? 'conflict' : 'rejected'
            await changeEntry(head.event.id, (entry) => [{ ...entry, state, error: message }])
          } else if (active) {
            setNotice(status === 401 || status === 403
              ? 'Sign in to this account again to sync saved entries.'
              : 'Sync is unavailable. Your entries are still saved on this phone.')
          }
          return
        }

        if (!matchesAccount(next)) {
          if (active) setNotice('Sign in to this account again to sync saved entries.')
          return
        }

        if (active) {
          api.current.onWorkspace(next)
          channel?.postMessage({ workspace: next } satisfies OutboxMessage)
        }
        await changeEntry(head.event.id, () => [])
      }
    }

    async function sync(retryRejected = false) {
      if (!active || running || !navigator.onLine) return
      running = true
      try {
        const entries = await readOutbox(scope)
        publish(entries)
        if (!active) return
        setNotice('')
        if (!canSend(entries[0], retryRejected)) return
        setSyncing(true)
        if (navigator.locks) {
          await navigator.locks.request(`jug-sync:${scope}`, () => drain(retryRejected))
        } else {
          await drain(retryRejected)
        }
      } catch {
        storageError()
      } finally {
        running = false
        if (active) setSyncing(false)
      }
    }

    async function refresh() {
      try {
        publish(await readOutbox(scope))
      } catch {
        storageError()
      }
    }

    actions.current = {
      async save(event, editingId) {
        await update((entries) => {
          if (!editingId) return [...entries, { event, state: 'pending' }]

          const previous = entries.find((entry) => entry.event.id === editingId)
          if (previous?.state === 'conflict') throw new Error(syncedWithDifferentDetails)
          if (!previous || previous.state === 'sending') {
            throw new Error('This entry is syncing. Ask the owner to correct it once it syncs.')
          }
          return entries.map((entry) => entry === previous ? { event, state: 'pending' } : entry)
        })
        void sync()
      },
      async discard(id) {
        await changeEntry(id, (entry) => {
          if (entry.state === 'sending') throw new Error('This entry is syncing and cannot be discarded.')
          return []
        })
        void sync()
      },
      async retry() {
        await refresh()
        await sync(true)
      },
    }

    if (channel) {
      channel.onmessage = ({ data }: MessageEvent<OutboxMessage>) => {
        if (active && data.workspace && matchesAccount(data.workspace)) api.current.onWorkspace(data.workspace)
        void refresh()
      }
    }

    const onOnline = () => { void sync() }
    window.addEventListener('online', onOnline)
    const timer = window.setInterval(onOnline, 20_000)
    void refresh().then(onOnline)

    return () => {
      active = false
      actions.current = null
      channel?.close()
      window.removeEventListener('online', onOnline)
      window.clearInterval(timer)
    }
  }, [companyId, scope, userId])

  function currentActions() {
    if (!actions.current) throw new Error('Saved entries are still loading. Try again in a moment.')
    return actions.current
  }

  return {
    entries: snapshot?.scope === scope ? snapshot.entries : [],
    ready: snapshot?.scope === scope,
    online,
    syncing,
    notice,
    save: (event: DriverEvent, editingId?: string) => currentActions().save(event, editingId),
    discard: (id: string) => currentActions().discard(id),
    retry: () => currentActions().retry(),
  }
}

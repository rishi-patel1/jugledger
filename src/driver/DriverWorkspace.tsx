import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Activity, Assignment, Customer, EventInput, Workspace } from '../contract'
import { useI18n } from '../i18n'
import type { DriverEvent, OutboxEntry } from './outboxStore'
import { driverTranslations } from './translations'
import { useDriverOutbox } from './useDriverOutbox'
import './driver.css'

interface DriverWorkspaceProps {
  workspace: Workspace
  onWorkspace: (workspace: Workspace) => void
  postEvent: (event: EventInput) => Promise<Workspace>
}

type EntryMode =
  | { type: 'load' | 'return' }
  | { type: 'delivery'; customer: Customer; assignmentId?: string }

interface Editor {
  mode: EntryMode
  existing?: DriverEvent
}

type I18n = ReturnType<typeof useI18n>

const timeFormat = { hour: 'numeric', minute: '2-digit' } as const
const dateFormat = { weekday: 'long', month: 'long', day: 'numeric' } as const
const dateTimeFormat = { month: 'short', day: 'numeric', ...timeFormat } as const

function localDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function entryTime(value: string, today: string, i18n: I18n) {
  const date = new Date(value)
  return i18n.date(date, localDate(date) === today ? timeFormat : dateTimeFormat)
}

function entryTitle(entry: DriverEvent | Activity, t: I18n['t'], customerName?: string) {
  switch (entry.type) {
    case 'load': return t('Loaded at warehouse')
    case 'return': return t('Returned to warehouse')
    case 'correction': return customerName ? t('Delivery correction for {name}', { name: customerName }) : t('Delivery correction')
    default: return customerName ?? t('Customer delivery')
  }
}

function entrySummary(entry: DriverEvent | Activity, { t, number }: I18n) {
  switch (entry.type) {
    case 'load': return t('{full} full loaded', { full: number(entry.full ?? 0) })
    case 'return': return t('{full} full, {empty} empty returned', { full: number(entry.full ?? 0), empty: number(entry.empty ?? 0) })
    default: return t('{full} full delivered, {empty} empty collected', { full: number(entry.delivered ?? 0), empty: number(entry.collected ?? 0) })
  }
}

function formFailure(error: unknown, fallback: string) {
  return error instanceof Error && Object.hasOwn(driverTranslations, error.message) ? error.message : fallback
}

function rejectionMessage(message: string | undefined, { t, language }: I18n) {
  if (message && Object.hasOwn(driverTranslations, message)) return t(message)
  if (message && language === 'en') return message
  return t('The entry could not be synced. Check the counts or ask the owner for help.')
}

function projectedCounts(workspace: Workspace, pending: OutboxEntry[]) {
  const van = workspace.drivers.find((driver) => driver.id === workspace.user.id)
  let full = van?.full ?? 0
  let empty = van?.empty ?? 0
  let projected = false
  const balances = new Map(workspace.customers.map((customer) => [customer.id, customer.balance]))

  for (const { event, state } of pending) {
    if (state === 'rejected' || state === 'conflict') break
    projected = true
    switch (event.type) {
      case 'load':
        full += event.full
        break
      case 'return':
        full -= event.full
        empty -= event.empty
        break
      case 'delivery':
        full -= event.delivered
        empty += event.collected
        balances.set(event.customerId, (balances.get(event.customerId) ?? 0) + event.delivered - event.collected)
        break
    }
  }

  return { full, empty, balances, projected }
}

function EntryDialog({ editor, save, close, i18n }: {
  editor: Editor
  save: (event: DriverEvent, editingId?: string) => Promise<void>
  close: () => void
  i18n: I18n
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { mode, existing } = editor
  const { t } = i18n
  const title = mode.type === 'load' ? 'Log a load' : mode.type === 'return' ? 'Log a return' : 'Log delivery'

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [])

  function closeDialog() {
    dialog.current?.close()
    close()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setError('')

    const values = new FormData(event.currentTarget)
    const full = Number(values.get('full'))
    const empty = Number(values.get('empty'))
    const badInput = Array.from(event.currentTarget.elements).some((element) => (
      element instanceof HTMLInputElement && element.validity.badInput
    ))
    if (badInput || ![full, empty].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000)) {
      setError('Enter whole numbers from 0 to {limit}.')
      return
    }
    if (full + empty === 0) {
      setError('Enter at least one jug.')
      return
    }

    const identity = { id: crypto.randomUUID(), occurredAt: existing?.occurredAt ?? new Date().toISOString() }
    let entry: DriverEvent
    switch (mode.type) {
      case 'load':
        entry = { ...identity, type: 'load', full }
        break
      case 'return':
        entry = { ...identity, type: 'return', full, empty }
        break
      case 'delivery':
        entry = {
          ...identity, type: 'delivery', delivered: full, collected: empty,
          customerId: mode.customer.id, assignmentId: mode.assignmentId,
        }
        break
    }

    setSaving(true)
    try {
      await save(entry, existing?.id)
      closeDialog()
    } catch (failure) {
      setError(formFailure(failure, 'The entry could not be saved on this phone. Try again.'))
      setSaving(false)
    }
  }

  return (
    <dialog ref={dialog} className="driver-dialog" aria-labelledby="driver-dialog-title" onCancel={(event) => {
      event.preventDefault()
      if (!saving) closeDialog()
    }}>
      <form noValidate onSubmit={(event) => { void submit(event) }}>
        <h2 id="driver-dialog-title">{t(existing ? 'Edit saved entry' : title)}</h2>
        {mode.type === 'delivery' && (
          <div className="driver-dialog-customer">
            <strong>{mode.customer.name}</strong>
            {mode.customer.address && <span>{mode.customer.address}</span>}
          </div>
        )}
        <div className="driver-dialog-counts">
          <label className="field">
            <span>{t(mode.type === 'delivery' ? 'Full jugs delivered' : mode.type === 'return' ? 'Full jugs returned' : 'Full jugs loaded')}</span>
            <input name="full" type="number" min="0" step="1" inputMode="numeric" defaultValue={existing?.type === 'delivery' ? existing.delivered : existing?.full} />
          </label>
          {mode.type !== 'load' && (
            <label className="field">
              <span>{t(mode.type === 'delivery' ? 'Empty jugs collected' : 'Empty jugs returned')}</span>
              <input name="empty" type="number" min="0" step="1" inputMode="numeric" defaultValue={existing?.type === 'delivery' ? existing.collected : existing?.type === 'return' ? existing.empty : undefined} />
            </label>
          )}
        </div>
        {error && <p className="form-error" role="alert">{t(error, { limit: i18n.number(1_000_000) })}</p>}
        <div className="driver-dialog-actions">
          <button type="button" className="button secondary" disabled={saving} onClick={closeDialog}>{t('Cancel')}</button>
          <button className="button" disabled={saving}>{t(saving ? 'Saving…' : existing ? 'Save changes' : title)}</button>
        </div>
      </form>
    </dialog>
  )
}

function CustomerRow({ customer, balance, assignment, pending, ready, log, i18n }: {
  customer: Customer
  balance: number
  assignment?: Assignment
  pending?: OutboxEntry
  ready: boolean
  log: () => void
  i18n: I18n
}) {
  const { t, number } = i18n
  return (
    <li className="driver-customer-row">
      <div className="driver-row-main">
        <strong>{customer.name}</strong>
        {customer.address && <span>{customer.address}</span>}
        <span>{t(balance === 1 ? '{count} jug with customer' : '{count} jugs with customer', { count: number(balance) })}</span>
      </div>
      {assignment?.completed ? <span className="driver-badge">{t('Completed')}</span>
        : pending ? <a href="#driver-saved-entries" className="driver-badge">{t(pending.error ? 'Review entry' : 'Saved on phone')}</a>
        : <button type="button" className="button secondary" disabled={!ready} onClick={log} aria-label={t('Log delivery for {name}', { name: customer.name })}>{t('Log delivery')}</button>}
    </li>
  )
}

export function DriverWorkspace({ workspace, onWorkspace, postEvent }: DriverWorkspaceProps) {
  const i18n = useI18n(driverTranslations)
  const { t, number, date } = i18n
  const outbox = useDriverOutbox(workspace, onWorkspace, postEvent)
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState('')
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const now = new Date()
  const today = localDate(now)
  const customerById = new Map(workspace.customers.map((customer) => [customer.id, customer]))
  const accepted = new Set(workspace.activities.map(({ id }) => id))
  const pending = outbox.entries.filter(({ event, state }) => state === 'conflict' || !accepted.has(event.id))
  const projected = projectedCounts(workspace, pending)
  const todaysStops = workspace.assignments.filter(({ date, driverId, customerId }) => (
    date === today && driverId === workspace.user.id && customerById.has(customerId)
  ))
  const recent = workspace.activities.filter((activity) => (
    activity.driverId === workspace.user.id
    && (activity.type === 'load' || activity.type === 'return' || activity.type === 'delivery' || activity.type === 'correction')
  )).sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
  const search = query.trim().toLocaleLowerCase()
  const matching = workspace.customers.filter(({ name, address, phone }) => (
    [name, address, phone].some((value) => value.toLocaleLowerCase().includes(search))
  ))
  const assignmentEntries = new Map<string, OutboxEntry>()
  for (const entry of pending) {
    if (entry.event.type === 'delivery' && entry.event.assignmentId) assignmentEntries.set(entry.event.assignmentId, entry)
  }

  function logDelivery(customer: Customer, assignmentId?: string) {
    setEditor({ mode: { type: 'delivery', customer, assignmentId } })
  }

  function edit(event: DriverEvent) {
    if (event.type === 'delivery') {
      const customer = customerById.get(event.customerId)
      if (!customer) {
        setError('This customer is unavailable. Discard the saved entry or ask the owner to review it.')
        return
      }
      setEditor({ mode: { type: 'delivery', customer, assignmentId: event.assignmentId }, existing: event })
    } else {
      setEditor({ mode: { type: event.type }, existing: event })
    }
  }

  async function discard(id: string, conflict: boolean) {
    setError('')
    try {
      await outbox.discard(id)
      setConfirmDiscard('')
      setFeedback(conflict ? 'Local copy dismissed.' : 'Entry discarded.')
    } catch (failure) {
      setError(formFailure(failure, 'The entry could not be discarded.'))
    }
  }

  async function save(event: DriverEvent, editingId?: string) {
    setError('')
    await outbox.save(event, editingId)
    setFeedback(editingId ? 'Changes saved on this phone.' : 'Entry saved on this phone.')
  }

  return (
    <main className="driver-workspace">
      <header className="driver-heading">
        <div>
          <h1>{t('Deliveries')}</h1>
          <p>{date(now, dateFormat)}</p>
        </div>
        <p className="driver-connection" role="status" data-online={outbox.online}>{t(outbox.online ? 'Online' : 'Offline')}</p>
      </header>

      <section className="driver-stock" aria-labelledby="driver-stock-title">
        <div className="driver-stock-counts">
          <h2 id="driver-stock-title">{t('On your vehicle')}</h2>
          <dl>
            <div><dt>{t('Full jugs')}</dt><dd>{number(projected.full)}</dd></div>
            <div><dt>{t('Empty jugs')}</dt><dd>{number(projected.empty)}</dd></div>
          </dl>
          {projected.projected && <p>{t('Includes entries waiting to sync.')}</p>}
        </div>
        <div className="driver-stock-actions">
          <button type="button" className="button" disabled={!outbox.ready} onClick={() => setEditor({ mode: { type: 'load' } })}>{t('Log a load')}</button>
          <button type="button" className="button secondary" disabled={!outbox.ready} onClick={() => setEditor({ mode: { type: 'return' } })}>{t('Log a return')}</button>
        </div>
      </section>

      <div className="driver-notices">
        {feedback && <p className="form-status" role="status">{t(feedback)}</p>}
        {error && <p className="form-error" role="alert">{t(error)}</p>}
        {outbox.notice && <p className="form-error" role="status">{t(outbox.notice)}</p>}
        {!outbox.online && <p>{t('Entries save on this phone and sync when you reconnect.')}</p>}
      </div>

      <div className="driver-columns">
        <div className="driver-stops">
          {todaysStops.length > 0 && (
            <section aria-labelledby="driver-stops-title">
              <h2 id="driver-stops-title">{t("Today's assigned stops")}</h2>
              <ul className="driver-rows">
                {todaysStops.map((assignment) => {
                  const customer = customerById.get(assignment.customerId)
                  if (!customer) return null
                  return <CustomerRow key={assignment.id} customer={customer} balance={projected.balances.get(customer.id) ?? customer.balance} assignment={assignment} pending={assignmentEntries.get(assignment.id)} ready={outbox.ready} log={() => logDelivery(customer, assignment.id)} i18n={i18n} />
                })}
              </ul>
            </section>
          )}

          <section aria-labelledby="driver-customers-title">
            <h2 id="driver-customers-title">{t('Find a customer')}</h2>
            <label className="field driver-search">
              <span>{t('Search customers')}</span>
              <input type="search" value={query} placeholder={t('Name, phone, or address')} onChange={(event) => setQuery(event.target.value)} />
            </label>
            {matching.length ? (
              <ul className="driver-rows driver-results">
                {matching.map((customer) => {
                  const assignment = todaysStops.find((stop) => stop.customerId === customer.id && !stop.completed && !assignmentEntries.has(stop.id))
                  return <CustomerRow key={customer.id} customer={customer} balance={projected.balances.get(customer.id) ?? customer.balance} ready={outbox.ready} log={() => logDelivery(customer, assignment?.id)} i18n={i18n} />
                })}
              </ul>
            ) : (
              <p className="driver-empty">{t(workspace.customers.length ? 'No matching customers. Try a different name, phone, or address.' : 'Ask the owner to add customers before you log a delivery.')}</p>
            )}
          </section>
        </div>

        <section className="driver-log" aria-labelledby="driver-log-title">
          <h2 id="driver-log-title">{t('Delivery log')}</h2>
          <div className="driver-log-heading" id="driver-saved-entries">
            <h3>{t('Waiting to sync ({count})', { count: number(pending.length) })}</h3>
            {(pending.length > 0 || outbox.notice) && <button type="button" className="button secondary" disabled={!outbox.online || outbox.syncing || pending[0]?.state === 'conflict'} onClick={() => { void outbox.retry() }}>{t(outbox.syncing ? 'Syncing…' : 'Retry sync')}</button>}
          </div>
          {!outbox.ready && <p className="driver-empty">{t('Opening entries saved on this phone…')}</p>}
          {outbox.ready && !pending.length && <p className="driver-empty">{t('All saved entries are synced.')}</p>}
          <ul className="driver-rows">
            {pending.map(({ event, state, error: rejection }) => {
              const customerName = event.type === 'delivery' ? customerById.get(event.customerId)?.name : undefined
              const conflict = state === 'conflict'
              const discardLabel = conflict ? 'Dismiss local copy' : 'Discard entry'
              return (
                <li key={event.id} className="driver-entry">
                  <div className="driver-entry-heading">
                    <strong>{entryTitle(event, t, customerName)}</strong>
                    <time dateTime={event.occurredAt}>{entryTime(event.occurredAt, today, i18n)}</time>
                  </div>
                  <span>{entrySummary(event, i18n)}</span>
                  {state === 'sending' && <span>{t(outbox.syncing ? 'Syncing' : 'Waiting for confirmation')}</span>}
                  {(state === 'rejected' || conflict) && <p className="form-error">{rejectionMessage(rejection, i18n)}</p>}
                  {state !== 'sending' && (
                    <div className="driver-entry-actions">
                      {confirmDiscard === event.id ? (
                        <>
                          <span>{t(conflict ? 'Dismiss this copy from the phone?' : 'Discard this saved entry?')}</span>
                          <button type="button" className="button secondary" onClick={() => { void discard(event.id, conflict) }}>{t(discardLabel)}</button>
                          <button type="button" className="button secondary" onClick={() => setConfirmDiscard('')}>{t('Keep entry')}</button>
                        </>
                      ) : (
                        <>
                          {!conflict && <button type="button" className="button secondary" onClick={() => edit(event)}>{t('Edit entry')}</button>}
                          <button type="button" className="button secondary" onClick={() => setConfirmDiscard(event.id)}>{t(conflict ? discardLabel : 'Discard')}</button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>

          <h3>{t('Synced')}</h3>
          {recent.length ? (
            <ul className="driver-rows driver-results">
              {recent.map((entry) => (
                <li key={entry.id} className="driver-entry">
                  <div className="driver-entry-heading">
                    <strong>{entryTitle(entry, t, entry.customerName ?? (entry.customerId ? customerById.get(entry.customerId)?.name : undefined))}</strong>
                    <time dateTime={entry.occurredAt}>{entryTime(entry.occurredAt, today, i18n)}</time>
                  </div>
                  <span>{entrySummary(entry, i18n)}</span>
                  {entry.type === 'correction' && entry.reason && <span>{entry.reason}</span>}
                </li>
              ))}
            </ul>
          ) : <p className="driver-empty">{t('Your synced entries will appear here.')}</p>}
        </section>
      </div>

      {editor && <EntryDialog editor={editor} close={() => setEditor(null)} save={save} i18n={i18n} />}
    </main>
  )
}

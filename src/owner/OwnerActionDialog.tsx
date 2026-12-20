import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Activity, EventInput, NewAssignment, NewCustomer, Workspace } from '../contract'
import { useI18n } from '../i18n'
import { ownerTranslations } from './ownerTranslations'

export type OwnerAction =
  | { kind: 'receive' | 'refill' | 'customer' | 'invite' | 'assignment' | 'writeoff' }
  | { kind: 'correction'; activity: Activity }

interface OwnerActionDialogProps {
  action: OwnerAction
  workspace: Workspace
  onWorkspace: (workspace: Workspace) => void
  onDismiss: () => void
  postEvent: (event: EventInput) => Promise<Workspace>
  addCustomer: (customer: NewCustomer) => Promise<Workspace>
  addAssignment: (assignment: NewAssignment) => Promise<Workspace>
  makeInvite: (email: string) => Promise<{ token: string }>
}

type EventPayload<T extends EventInput> = T extends EventInput ? Omit<T, 'id' | 'occurredAt'> : never
type WriteoffLocation = Extract<EventInput, { type: 'writeoff' }>['location']

const actionLabels = {
  receive: 'Add warehouse stock',
  refill: 'Record a refill',
  customer: 'Add customer',
  invite: 'Invite a driver',
  assignment: 'Assign a stop',
  correction: 'Correct a delivery',
  writeoff: 'Write off jugs',
}

const maxJugsPerEntry = 1_000_000

function integerField(form: FormData, name: string) {
  const value = form.get(name)
  const integer = Number(value)
  if (typeof value !== 'string' || value.trim() === '' || !Number.isSafeInteger(integer) || integer < 0 || integer > maxJugsPerEntry) {
    throw new Error('Enter a whole number of jugs for each count.')
  }
  return integer
}

function textField(form: FormData, name: string) {
  return String(form.get(name) ?? '').trim()
}

function requiredText(form: FormData, name: string, message: string) {
  const value = textField(form, name)
  if (value === '') throw new Error(message)
  return value
}

function today() {
  const date = new Date()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function CountField({ name, label, value = 0, min = 0, max }: {
  name: string
  label: string
  value?: number
  min?: number
  max?: number
}) {
  const { t } = useI18n(ownerTranslations)
  return (
    <label className="field">
      {t(label)}
      <input type="number" name={name} min={min} max={Math.min(max ?? maxJugsPerEntry, maxJugsPerEntry)}
        defaultValue={value} step={1} inputMode="numeric" required />
    </label>
  )
}

function ReasonField() {
  const { t } = useI18n(ownerTranslations)
  return (
    <label className="field">
      {t('Reason')}
      <textarea name="reason" rows={3} maxLength={500} required />
    </label>
  )
}

function WriteoffFields({ workspace, location, setLocation }: {
  workspace: Workspace
  location: WriteoffLocation
  setLocation: (value: WriteoffLocation) => void
}) {
  const { t } = useI18n(ownerTranslations)
  const [locationId, setLocationId] = useState('')
  const driver = workspace.drivers.find((record) => record.id === locationId)
  const customer = workspace.customers.find((record) => record.id === locationId)
  const stock = location === 'warehouse' ? workspace.warehouse : driver

  return (
    <>
      <p>{t('Write off lost or damaged jugs to remove them from circulation.')}</p>
      <label className="field">
        {t('Where were the jugs?')}
        <select name="location" value={location} onChange={(event) => {
          setLocation(event.target.value as WriteoffLocation)
          setLocationId('')
        }}>
          <option value="warehouse">{t('Warehouse')}</option>
          <option value="driver" disabled={workspace.drivers.length === 0}>{t('Vehicle')}</option>
          <option value="customer" disabled={workspace.customers.length === 0}>{t('With a customer')}</option>
        </select>
      </label>
      {location !== 'warehouse' && (
        <label className="field">
          {t(location === 'driver' ? 'Driver' : 'Customer')}
          <select name="locationId" value={locationId} onChange={(event) => setLocationId(event.target.value)} required>
            <option value="">{t(location === 'driver' ? 'Choose a driver' : 'Choose a customer')}</option>
            {(location === 'driver' ? workspace.drivers : workspace.customers).map((record) => (
              <option key={record.id} value={record.id}>{record.name}</option>
            ))}
          </select>
        </label>
      )}
      <div className="owner-form-counts" key={`${location}:${locationId}`}>
        {location === 'customer' ? <CountField name="empty" label="Jugs held" max={customer?.balance} /> : (
          <>
            <CountField name="full" label="Full jugs" max={stock?.full} />
            <CountField name="empty" label="Empty jugs" max={stock?.empty} />
          </>
        )}
      </div>
      <ReasonField />
    </>
  )
}

function latestDeliveryValues(workspace: Workspace, delivery: Activity) {
  const latest = workspace.activities.reduce((current, entry) => (
    entry.type === 'correction' && entry.targetId === delivery.id && entry.createdAt >= current.createdAt ? entry : current
  ), delivery)
  return { delivered: latest.delivered ?? 0, collected: latest.collected ?? 0 }
}

export function OwnerActionDialog(props: OwnerActionDialogProps) {
  const { t, number, language } = useI18n(ownerTranslations)
  const { action, workspace, onWorkspace, onDismiss } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const inFlight = useRef(false)
  const lastEvent = useRef<{ key: string; event: EventInput } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [link, setLink] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [location, setLocation] = useState<WriteoffLocation>('warehouse')
  const label = actionLabels[action.kind]
  const original = action.kind === 'correction' ? latestDeliveryValues(workspace, action.activity) : null

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
  }, [])

  function dismiss() {
    if (inFlight.current) return
    dialog.current?.close()
    onDismiss()
  }

  async function submitEvent(details: EventPayload<EventInput>) {
    const key = JSON.stringify(details)
    if (lastEvent.current?.key !== key) {
      lastEvent.current = { key, event: { ...details, id: crypto.randomUUID(), occurredAt: new Date().toISOString() } }
    }
    onWorkspace(await props.postEvent(lastEvent.current.event))
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current) return
    const form = new FormData(event.currentTarget)
    inFlight.current = true
    setBusy(true)
    setError('')
    let close = true

    try {
      switch (action.kind) {
        case 'receive': {
          const full = integerField(form, 'full')
          const empty = integerField(form, 'empty')
          if (full + empty === 0) throw new Error('Enter at least one full or empty jug.')
          await submitEvent({ type: 'receive', full, empty })
          break
        }
        case 'refill': {
          const quantity = integerField(form, 'quantity')
          if (quantity < 1) throw new Error('Enter at least one jug to refill.')
          if (quantity > workspace.warehouse.empty) {
            throw new Error('That exceeds the recorded warehouse stock. Check the full and empty counts.')
          }
          await submitEvent({ type: 'refill', quantity })
          break
        }
        case 'customer': {
          const name = requiredText(form, 'name', 'Enter the customer’s name.')
          const phone = textField(form, 'phone')
          const address = textField(form, 'address')
          const openingBalance = integerField(form, 'openingBalance')
          onWorkspace(await props.addCustomer({ name, phone, address, openingBalance }))
          break
        }
        case 'invite': {
          const email = requiredText(form, 'email', 'Enter the driver’s email address.')
          const { token } = await props.makeInvite(email)
          const url = new URL('/', window.location.origin)
          url.searchParams.set('invite', token)
          setLink(url.toString())
          close = false
          break
        }
        case 'assignment': {
          const driverId = requiredText(form, 'driverId', 'Choose a driver.')
          const customerId = requiredText(form, 'customerId', 'Choose a customer.')
          const date = requiredText(form, 'date', 'Choose a date.')
          onWorkspace(await props.addAssignment({ driverId, customerId, date }))
          break
        }
        case 'correction': {
          const delivered = integerField(form, 'delivered')
          const collected = integerField(form, 'collected')
          if (delivered === original?.delivered && collected === original.collected) {
            throw new Error('Change the delivered or collected count to record a correction.')
          }
          const reason = requiredText(form, 'reason', 'Explain why the delivery counts changed.')
          await submitEvent({ type: 'correction', targetId: action.activity.id, delivered, collected, reason })
          break
        }
        case 'writeoff': {
          const full = location === 'customer' ? 0 : integerField(form, 'full')
          const empty = integerField(form, 'empty')
          if (full + empty === 0) throw new Error('Enter at least one jug to write off.')
          const locationId = location === 'warehouse' ? undefined : requiredText(form, 'locationId', 'Choose where the jugs were held.')
          const reason = requiredText(form, 'reason', 'Explain why the jugs are being written off.')
          await submitEvent({ type: 'writeoff', location, locationId, full, empty, reason })
          break
        }
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Try saving again.'
      setError(message)
      close = false
    } finally {
      inFlight.current = false
      setBusy(false)
    }

    if (close) dismiss()
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(link)
      setCopyStatus('Invite link copied.')
    } catch {
      setCopyStatus('Select and copy the invite link.')
    }
  }

  let fields: ReactNode
  switch (action.kind) {
    case 'receive':
      fields = (
        <>
          <p>{t('Enter the jugs you’re bringing into the warehouse, including any opening stock.')}</p>
          <div className="owner-form-counts">
            <CountField name="full" label="Full jugs" />
            <CountField name="empty" label="Empty jugs" />
          </div>
        </>
      )
      break
    case 'refill':
      fields = (
        <>
          <p>{t('The warehouse has {count} empty jugs available to refill.', { count: number(workspace.warehouse.empty) })}</p>
          <CountField name="quantity" label="Jugs refilled" min={1} value={1} max={workspace.warehouse.empty} />
        </>
      )
      break
    case 'customer':
      fields = (
        <>
          <label className="field">{t('Customer name')}<input name="name" maxLength={120} autoComplete="off" required /></label>
          <label className="field">{t('Phone (optional)')}<input name="phone" type="tel" maxLength={40} /></label>
          <label className="field">{t('Delivery address (optional)')}<textarea name="address" rows={2} maxLength={400} /></label>
          <CountField name="openingBalance" label="Jugs the customer already holds" />
        </>
      )
      break
    case 'invite':
      fields = (
        <>
          <p>{t('Create a link to share with your driver so they can join this company.')}</p>
          <label className="field">{t('Driver email')}<input name="email" type="email" maxLength={254} required /></label>
        </>
      )
      break
    case 'assignment':
      fields = (
        <>
          <label className="field">
            {t('Driver')}
            <select name="driverId" required defaultValue="">
              <option value="">{t('Choose a driver')}</option>
              {workspace.drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
            </select>
          </label>
          <label className="field">
            {t('Customer')}
            <select name="customerId" required defaultValue="">
              <option value="">{t('Choose a customer')}</option>
              {workspace.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
          </label>
          <label className="field">{t('Date')}<input name="date" type="date" required defaultValue={today()} /></label>
        </>
      )
      break
    case 'correction':
      fields = (
        <>
          <p>{t('Enter the actual counts for this stop. Your correction will appear alongside the original delivery.')}</p>
          <div className="owner-form-counts">
            <CountField name="delivered" label="Full jugs delivered" value={original?.delivered} />
            <CountField name="collected" label="Empties collected" value={original?.collected} />
          </div>
          <ReasonField />
        </>
      )
      break
    case 'writeoff':
      fields = <WriteoffFields workspace={workspace} location={location} setLocation={setLocation} />
      break
  }

  return (
    <dialog className="owner-dialog" ref={dialog} aria-labelledby="owner-action-title" onCancel={(event) => {
      event.preventDefault()
      dismiss()
    }}>
      <h2 id="owner-action-title">{t(link ? 'Driver invite ready' : label)}</h2>
      {link ? (
        <div className="owner-dialog-form">
          <p>{t('Share this link with the driver you invited.')}</p>
          <label className="field">
            {t('Invite link')}
            <input readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
          </label>
          {copyStatus && <p className="form-status" role="status">{t(copyStatus)}</p>}
          <div className="owner-actions">
            <button className="button secondary" type="button" onClick={dismiss}>{t('Done')}</button>
            <button className="button" type="button" onClick={() => void copyInvite()}>{t('Copy invite link')}</button>
          </div>
        </div>
      ) : (
        <form className="owner-dialog-form" onSubmit={handleSubmit}>
          {fields}
          {error && <p className="form-error" role="alert">{t(language === 'en' || Object.hasOwn(ownerTranslations, error)
            ? error : 'Could not save the change. Try again.')}</p>}
          <div className="owner-actions">
            <button className="button secondary" type="button" onClick={dismiss} disabled={busy}>{t('Cancel')}</button>
            <button className="button" type="submit" disabled={busy}>
              {t(busy ? 'Saving…' : action.kind === 'invite' ? 'Create invite link' : action.kind === 'correction' ? 'Save correction' : label)}
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}

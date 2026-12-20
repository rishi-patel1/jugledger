import { useState } from 'react'
import type { Activity, EventInput, NewAssignment, NewCustomer, Stock, Workspace } from '../contract'
import { useI18n } from '../i18n'
import { OwnerActionDialog, type OwnerAction } from './OwnerActionDialog'
import { ownerTranslations } from './ownerTranslations'
import './owner.css'

export type OwnerView = 'inventory' | 'customers' | 'drivers' | 'activity'

interface OwnerWorkspaceProps {
  workspace: Workspace
  view: OwnerView
  setView: (view: OwnerView) => void
  onWorkspace: (workspace: Workspace) => void
  postEvent: (event: EventInput) => Promise<Workspace>
  addCustomer: (customer: NewCustomer) => Promise<Workspace>
  addAssignment: (assignment: NewAssignment) => Promise<Workspace>
  makeInvite: (email: string) => Promise<{ token: string }>
}

type OwnerCopy = ReturnType<typeof useI18n>

function jugCount(value: number, { t, number }: OwnerCopy) {
  return t(value === 1 ? '{count} jug' : '{count} jugs', { count: number(value) })
}

function stockTotal(stock: Stock) {
  return stock.full + stock.empty
}

function activityTitle(activity: Activity, workspace: Workspace, { t }: OwnerCopy) {
  const corrected = activity.targetId ? workspace.activities.find((item) => item.id === activity.targetId) : undefined
  const customerId = activity.customerId ?? corrected?.customerId
  const customerName = activity.customerName ?? corrected?.customerName
    ?? workspace.customers.find((customer) => customer.id === customerId)?.name

  switch (activity.type) {
    case 'opening': return customerName ? t('Opening balance for {name}', { name: customerName }) : t('Customer opening balance')
    case 'receive': return t('Stock added to warehouse')
    case 'refill': return t('Warehouse jugs refilled')
    case 'load': return t('Vehicle loaded')
    case 'return': return t('Jugs returned to warehouse')
    case 'delivery': return customerName ? t('Delivery to {name}', { name: customerName }) : t('Delivery recorded')
    case 'correction': return customerName ? t('Delivery corrected for {name}', { name: customerName }) : t('Delivery corrected')
    case 'writeoff': return t('Jugs written off')
  }
}

function activityDetail(activity: Activity, copy: OwnerCopy) {
  const { t, number } = copy
  const full = number(activity.full ?? 0)
  const empty = number(activity.empty ?? 0)
  switch (activity.type) {
    case 'delivery':
    case 'correction':
      return t('{delivered} full delivered, {collected} empties collected', {
        delivered: number(activity.delivered ?? 0), collected: number(activity.collected ?? 0),
      })
    case 'refill': return t('{count} refilled', { count: jugCount(activity.quantity ?? 0, copy) })
    case 'opening': return t('{count} already with customer', { count: jugCount(activity.quantity ?? activity.empty ?? 0, copy) })
    case 'load': return t('{count} loaded', { count: jugCount(activity.full ?? 0, copy) })
    case 'writeoff':
      if (activity.location === 'customer') {
        return t('{count} at customer', { count: jugCount((activity.full ?? 0) + (activity.empty ?? 0), copy) })
      }
      return t(activity.location === 'driver' ? '{full} full, {empty} empty at vehicle' : '{full} full, {empty} empty at warehouse', { full, empty })
    case 'receive':
    case 'return': return t('{full} full, {empty} empty', { full, empty })
  }
}

function ActivityList({ activities, workspace, onCorrect }: {
  activities: Activity[]
  workspace: Workspace
  onCorrect?: (activity: Activity) => void
}) {
  const copy = useI18n(ownerTranslations)
  const { t, date } = copy
  if (activities.length === 0) {
    return <p className="owner-empty">{t('Stock changes and synced deliveries will appear here.')}</p>
  }

  const correctedIds = new Set(workspace.activities.filter((item) => item.type === 'correction').map((item) => item.targetId))

  return (
    <ul className="owner-records owner-activity">
      {activities.map((activity) => {
        const actionDate = activity.type === 'correction' || activity.type === 'writeoff'
          ? activity.createdAt : activity.occurredAt
        const title = activityTitle(activity, workspace, copy)
        const detail = activityDetail(activity, copy)
        const actionDateLabel = date(actionDate, { dateStyle: 'medium', timeStyle: 'short' })
        return (
          <li key={activity.id}>
            <div className="owner-record-main">
              <strong>{title}</strong>
              <span>{correctedIds.has(activity.id) ? t('Originally recorded {detail}', { detail }) : detail}</span>
              {activity.reason && <span className="owner-reason">{activity.reason}</span>}
            </div>
            <div className="owner-activity-time">
              <span>{activity.actorName || t('Workspace member')}</span>
              <time dateTime={actionDate}>{actionDateLabel}</time>
            </div>
            {activity.type === 'delivery' && onCorrect && (
              <button className="button secondary" type="button" onClick={() => onCorrect(activity)}
                aria-label={t('{title}. Correct delivery dated {date}', { title, date: actionDateLabel })}>
                {t('Correct delivery')}
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function InventoryView({ workspace, activities, open, setView }: {
  workspace: Workspace
  activities: Activity[]
  open: (action: OwnerAction) => void
  setView: (view: OwnerView) => void
}) {
  const { t, number } = useI18n(ownerTranslations)
  const { warehouse, drivers, customers } = workspace
  const warehouseTotal = stockTotal(warehouse)
  const onVehicles = drivers.reduce((total, driver) => total + stockTotal(driver), 0)
  const withCustomers = customers.reduce((total, customer) => total + customer.balance, 0)
  const total = warehouseTotal + onVehicles + withCustomers
  const locations = [
    { label: 'At warehouse', quantity: warehouseTotal, className: 'owner-segment-warehouse' },
    { label: 'On vehicles', quantity: onVehicles, className: 'owner-segment-vehicle' },
    { label: 'With customers', quantity: withCustomers, className: 'owner-segment-customer' },
  ]

  return (
    <>
      <header className="owner-page-heading">
        <div>
          <h1>{t('Inventory')}</h1>
          <p>{t('See where your jugs are and what’s ready to deliver.')}</p>
        </div>
        <div className="owner-actions">
          <button className="button secondary" type="button" onClick={() => open({ kind: 'refill' })}
            disabled={warehouse.empty === 0}>
            {t('Record refill')}
          </button>
          <button className="button" type="button" onClick={() => open({ kind: 'receive' })}>{t('Add stock')}</button>
        </div>
      </header>

      <section className="owner-tally" aria-labelledby="owner-tally-title">
        <div className="owner-tally-total">
          <h2 id="owner-tally-title">{t('Total jugs')}</h2>
          <strong>{number(total)}</strong>
        </div>
        <div className="owner-tally-locations">
          {total > 0 && (
            <div className="owner-custody-bar" aria-hidden="true">
              {locations.filter((location) => location.quantity > 0).map((location) => (
                <span className={location.className} key={location.label}
                  style={{ flexGrow: location.quantity }} />
              ))}
            </div>
          )}
          <dl className="owner-location-counts">
            {locations.map((location) => (
              <div key={location.label}>
                <dt><span className={location.className} aria-hidden="true" />{t(location.label)}</dt>
                <dd>{number(location.quantity)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <div className="owner-inventory-detail">
        <section className="owner-section" aria-labelledby="owner-warehouse-title">
          <h2 id="owner-warehouse-title">{t('Warehouse stock')}</h2>
          <dl className="owner-stock-detail">
            <div><dt>{t('Full and ready to load')}</dt><dd>{number(warehouse.full)}</dd></div>
            <div><dt>{t('Empty and ready to refill')}</dt><dd>{number(warehouse.empty)}</dd></div>
          </dl>
          {total === 0 && <p className="owner-empty">{t('Add the full and empty jugs already at your warehouse.')}</p>}
        </section>
        <section className="owner-section" aria-labelledby="owner-vehicle-title">
          <h2 id="owner-vehicle-title">{t('Vehicle stock')}</h2>
          {drivers.length === 0 ? (
            <p className="owner-empty">{t('Drivers will appear here after they accept an invitation.')}</p>
          ) : (
            <ul className="owner-records owner-vehicle-stock">
              {drivers.map((driver) => (
                <li key={driver.id}>
                  <strong>{driver.name}</strong>
                  <span>{t('{full} full, {empty} empty', { full: number(driver.full), empty: number(driver.empty) })}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="owner-section" aria-labelledby="owner-movements-title">
        <div className="owner-section-heading">
          <h2 id="owner-movements-title">{t('Recent activity')}</h2>
          <button className="button secondary" type="button" onClick={() => setView('activity')}>{t('View activity')}</button>
        </div>
        <ActivityList activities={activities.slice(0, 4)} workspace={workspace} />
      </section>
    </>
  )
}

function CustomersView({ workspace, open }: { workspace: Workspace; open: (action: OwnerAction) => void }) {
  const { t, number } = useI18n(ownerTranslations)
  const [query, setQuery] = useState('')
  const matches = workspace.customers.filter((customer) =>
    [customer.name, customer.phone, customer.address].some((value) => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
  )

  return (
    <>
      <header className="owner-page-heading">
        <div><h1>{t('Customers')}</h1><p>{t('See which customers are holding jugs.')}</p></div>
        <button className="button" type="button" onClick={() => open({ kind: 'customer' })}>{t('Add customer')}</button>
      </header>
      <section className="owner-section" aria-label={t('Customer balances')}>
        {workspace.customers.length > 0 && (
          <label className="field owner-search">
            {t('Find a customer')}
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder={t('Name, phone, or address')} />
          </label>
        )}
        {matches.length > 0 ? (
          <ul className="owner-records owner-customers">
            {matches.map((customer) => (
              <li key={customer.id}>
                <div className="owner-record-main">
                  <strong>{customer.name}</strong>
                  {customer.address && <span>{customer.address}</span>}
                  {customer.phone && <a href={`tel:${customer.phone}`}>{customer.phone}</a>}
                </div>
                <strong className="owner-balance">{t(customer.balance === 1 ? '{count} jug held' : '{count} jugs held', { count: number(customer.balance) })}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="owner-empty">{t(workspace.customers.length === 0
            ? 'Add a customer and enter the jugs they already have. Drivers can then find them when they make a delivery.'
            : 'No customers match your search.')}</p>
        )}
      </section>
    </>
  )
}

function DriversView({ workspace, open }: { workspace: Workspace; open: (action: OwnerAction) => void }) {
  const { t, number, date } = useI18n(ownerTranslations)
  const assignments = [...workspace.assignments].sort((first, second) => second.date.localeCompare(first.date))

  return (
    <>
      <header className="owner-page-heading">
        <div><h1>{t('Drivers')}</h1><p>{t('Invite drivers and schedule stops when needed.')}</p></div>
        <button className="button" type="button" onClick={() => open({ kind: 'invite' })}>{t('Invite driver')}</button>
      </header>
      <section className="owner-section" aria-labelledby="owner-driver-list-title">
        <h2 id="owner-driver-list-title">{t('Active drivers')}</h2>
        {workspace.drivers.length > 0 ? (
          <ul className="owner-records owner-driver-list">
            {workspace.drivers.map((driver) => (
              <li key={driver.id}>
                <div className="owner-record-main"><strong>{driver.name}</strong><span>{driver.email}</span></div>
                <span>{t('{full} full, {empty} empty on vehicle', { full: number(driver.full), empty: number(driver.empty) })}</span>
              </li>
            ))}
          </ul>
        ) : <p className="owner-empty">{t('Invite your first driver so they can record loads, deliveries, and returns.')}</p>}
      </section>
      <section className="owner-section" aria-labelledby="owner-assignment-title">
        <div className="owner-section-heading">
          <h2 id="owner-assignment-title">{t('Assigned stops')}</h2>
          <button className="button secondary" type="button" onClick={() => open({ kind: 'assignment' })}
            disabled={workspace.drivers.length === 0 || workspace.customers.length === 0}>
            {t('Assign stop')}
          </button>
        </div>
        {assignments.length > 0 ? (
          <ul className="owner-records owner-assignment-list">
            {assignments.map((assignment) => (
              <li key={assignment.id}>
                <div className="owner-record-main">
                  <strong>{workspace.customers.find((customer) => customer.id === assignment.customerId)?.name ?? t('Customer')}</strong>
                  <span>{workspace.drivers.find((driver) => driver.id === assignment.driverId)?.name ?? t('Driver')}</span>
                </div>
                <time dateTime={assignment.date}>{date(`${assignment.date}T12:00:00`, { dateStyle: 'medium' })}</time>
                <span className={assignment.completed ? 'owner-done' : undefined}>{t(assignment.completed ? 'Completed' : 'Scheduled')}</span>
              </li>
            ))}
          </ul>
        ) : <p className="owner-empty">{t(workspace.drivers.length === 0 || workspace.customers.length === 0
          ? 'Add a customer and an active driver to assign a stop.'
          : 'Assign a stop to put it on a driver’s list for that day.')}</p>}
      </section>
    </>
  )
}

export function OwnerWorkspace(props: OwnerWorkspaceProps) {
  const { t } = useI18n(ownerTranslations)
  const { workspace, view, setView } = props
  const [action, setAction] = useState<OwnerAction | null>(null)
  const activities = [...workspace.activities].sort((first, second) => second.createdAt.localeCompare(first.createdAt))
  const hasStock = workspace.warehouse.full + workspace.warehouse.empty > 0
    || workspace.drivers.some((driver) => stockTotal(driver) > 0)
    || workspace.customers.some((customer) => customer.balance > 0)

  return (
    <div className="owner-workspace">
      {view === 'inventory' && <InventoryView workspace={workspace} open={setAction} setView={setView} activities={activities} />}
      {view === 'customers' && <CustomersView workspace={workspace} open={setAction} />}
      {view === 'drivers' && <DriversView workspace={workspace} open={setAction} />}
      {view === 'activity' && (
        <>
          <header className="owner-page-heading">
            <div><h1>{t('Activity')}</h1><p>{t('Review deliveries, stock movements, and corrections.')}</p></div>
            <button className="button secondary" type="button" onClick={() => setAction({ kind: 'writeoff' })}
              disabled={!hasStock}>
              {t('Write off jugs')}
            </button>
          </header>
          <section className="owner-section" aria-label={t('Stock and delivery activity')}>
            <ActivityList activities={activities} workspace={workspace}
              onCorrect={(activity) => setAction({ kind: 'correction', activity })} />
          </section>
        </>
      )}
      {action && <OwnerActionDialog {...props} action={action} onDismiss={() => setAction(null)} />}
    </div>
  )
}

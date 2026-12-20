export type Role = 'owner' | 'driver'

export interface AppUser {
  id: string
  name: string
  email: string
  role: Role
}

export interface Stock {
  full: number
  empty: number
}

export interface Driver extends Stock {
  id: string
  name: string
  email: string
}

export interface Customer {
  id: string
  name: string
  phone: string
  address: string
  balance: number
}

export interface Assignment {
  id: string
  customerId: string
  driverId: string
  date: string
  completed: boolean
}

type EventDetails =
  | { type: 'receive'; full: number; empty: number }
  | { type: 'refill'; quantity: number }
  | { type: 'load'; full: number }
  | { type: 'return'; full: number; empty: number }
  | { type: 'delivery'; customerId: string; delivered: number; collected: number; assignmentId?: string }
  | { type: 'correction'; targetId: string; delivered: number; collected: number; reason: string }
  | { type: 'writeoff'; location: 'warehouse' | 'driver' | 'customer'; locationId?: string; full: number; empty: number; reason: string }

export type EventInput = EventDetails & { id: string; occurredAt: string }

export interface Activity {
  id: string
  type: EventDetails['type'] | 'opening'
  occurredAt: string
  createdAt: string
  actorName: string
  driverId?: string
  driverName?: string
  customerId?: string
  customerName?: string
  full?: number
  empty?: number
  quantity?: number
  delivered?: number
  collected?: number
  targetId?: string
  reason?: string
  location?: 'warehouse' | 'driver' | 'customer'
}

export interface Workspace {
  user: AppUser
  company: { id: string; name: string }
  warehouse: Stock
  drivers: Driver[]
  customers: Customer[]
  assignments: Assignment[]
  activities: Activity[]
}

export interface NewCustomer {
  name: string
  phone: string
  address: string
  openingBalance: number
}

export interface NewAssignment {
  customerId: string
  driverId: string
  date: string
}

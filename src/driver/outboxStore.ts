import type { EventInput } from '../contract'

export type DriverEvent = Extract<EventInput, { type: 'load' | 'delivery' | 'return' }>

export interface OutboxEntry {
  event: DriverEvent
  state: 'pending' | 'sending' | 'rejected' | 'conflict'
  error?: string
}

let connection: Promise<IDBDatabase> | undefined

function openDatabase() {
  if (connection) return connection

  connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('water-jug-driver', 1)

    request.onupgradeneeded = () => {
      request.result.createObjectStore('outboxes')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => {
        database.close()
        connection = undefined
      }
      resolve(database)
    }
  })

  void connection.catch(() => {
    connection = undefined
  })
  return connection
}

export async function readOutbox(scope: string): Promise<OutboxEntry[]> {
  const database = await openDatabase()

  return new Promise((resolve, reject) => {
    const request = database.transaction('outboxes').objectStore('outboxes').get(scope)
    request.onsuccess = () => resolve(request.result ?? [])
    request.onerror = () => reject(request.error)
  })
}

export async function updateOutbox(
  scope: string,
  update: (entries: OutboxEntry[]) => OutboxEntry[],
): Promise<OutboxEntry[]> {
  const database = await openDatabase()

  return new Promise((resolve, reject) => {
    const transaction = database.transaction('outboxes', 'readwrite', { durability: 'strict' })
    const store = transaction.objectStore('outboxes')
    const request = store.get(scope)
    let entries: OutboxEntry[] = []

    request.onsuccess = () => {
      try {
        entries = update(request.result ?? [])
        store.put(entries, scope)
      } catch (error) {
        reject(error)
        transaction.abort()
      }
    }
    transaction.oncomplete = () => resolve(entries)
    transaction.onabort = () => reject(transaction.error ?? new Error('The entry could not be saved.'))
  })
}

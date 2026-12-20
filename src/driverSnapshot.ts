import type { Workspace } from './contract'

const database = 'jug-ledger-workspace'
const store = 'snapshots'
const key = 'active-driver'

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(store)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function writeSnapshot(workspace?: Workspace) {
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, 'readwrite')
      const snapshots = transaction.objectStore(store)
      if (workspace) snapshots.put(workspace, key)
      else snapshots.delete(key)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

export function saveDriverSnapshot(workspace: Workspace | null) {
  return writeSnapshot(workspace?.user.role === 'driver' ? workspace : undefined).catch(() => undefined)
}

export async function readDriverSnapshot(): Promise<Workspace | null> {
  try {
    const db = await openDatabase()
    try {
      return await new Promise<Workspace | null>((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).get(key)
        request.onsuccess = () => resolve(request.result ?? null)
        request.onerror = () => reject(request.error)
      })
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

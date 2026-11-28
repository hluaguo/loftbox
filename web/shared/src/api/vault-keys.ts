export interface VaultKeys {
  get(id: string): Promise<string | null>
  claim(id: string): Promise<string>
  replace(id: string): Promise<string>
}

const DB_NAME = "loftbox-vault"
const STORE = "keys"

export function newVaultKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

export function createMemoryVaultKeys(): VaultKeys {
  const keys = new Map<string, string>()
  return {
    get: (id) => Promise.resolve(keys.get(id) ?? null),
    claim(id) {
      const existing = keys.get(id)
      if (existing !== undefined) return Promise.resolve(existing)
      const key = newVaultKey()
      keys.set(id, key)
      return Promise.resolve(key)
    },
    replace(id) {
      const key = newVaultKey()
      keys.set(id, key)
      return Promise.resolve(key)
    },
  }
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result))
    request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB request failed")))
  })
}

function openDb(): Promise<IDBDatabase> {
  const request = indexedDB.open(DB_NAME, 1)
  request.addEventListener("upgradeneeded", () => request.result.createObjectStore(STORE))
  return settle(request)
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.addEventListener("complete", () => resolve())
    tx.addEventListener("error", () => reject(tx.error ?? new Error("IndexedDB transaction failed")))
    tx.addEventListener("abort", () => reject(tx.error ?? new Error("IndexedDB transaction aborted")))
  })
}

function indexedVaultKeys(): VaultKeys {
  let db: Promise<IDBDatabase> | null = null
  const database = () => (db ??= openDb())
  const read = async (id: string) => {
    const tx = (await database()).transaction(STORE, "readonly")
    const value: unknown = await settle(tx.objectStore(STORE).get(id))
    return typeof value === "string" ? value : null
  }
  return {
    get: read,
    async claim(id) {
      const tx = (await database()).transaction(STORE, "readwrite")
      const store = tx.objectStore(STORE)
      const existing: unknown = await settle(store.get(id))
      const key = typeof existing === "string" ? existing : newVaultKey()
      if (typeof existing !== "string") store.put(key, id)
      await done(tx)
      return key
    },
    async replace(id) {
      const key = newVaultKey()
      const tx = (await database()).transaction(STORE, "readwrite")
      tx.objectStore(STORE).put(key, id)
      await done(tx)
      return key
    },
  }
}

export function createVaultKeys(): VaultKeys {
  if (typeof indexedDB === "undefined") return createMemoryVaultKeys()
  return indexedVaultKeys()
}

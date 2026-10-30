import { db } from './db.ts'

// Dashboard aggregates over a decade of history take a few hundred ms each, but the data only changes
// on import, sync, or enrichment. Results are memoized against a version that changes on any write:
// a local counter for this process, plus SQLite's `PRAGMA data_version` for commits made by other
// connections (the CLI importer, the import worker).

let localVersion = 0
const MAX_ENTRIES = 200
const entries = new Map<string, { version: string; value: unknown }>()

export function bumpDataVersion() {
  localVersion++
}

function currentVersion() {
  let { data_version } = db.query<{ data_version: number }, []>('PRAGMA data_version').get()!
  return `${localVersion}:${data_version}`
}

export function memo<T>(key: string, compute: () => T): T {
  let version = currentVersion()
  let hit = entries.get(key)
  if (hit && hit.version === version) {
    // Refresh recency for LRU eviction.
    entries.delete(key)
    entries.set(key, hit)
    return hit.value as T
  }
  let value = compute()
  entries.set(key, { version, value })
  if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!)
  return value
}

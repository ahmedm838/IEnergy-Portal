import { getDataVersion } from './supabase'

/*
 * A few minutes of memory for reads that every page repeats.
 *
 * The tracker is one page: moving between Attendance, the reports and
 * Settings re-mounted every hook, and each one asked the database the
 * same question again -- the employee list alone was the most requested
 * thing on the project. Answers are kept here, at module scope, for
 * TTL_MS, and shared by every caller. Two callers asking at once share
 * one request.
 *
 * Never stale after a save: an entry remembers the data version it was
 * made under (see supabase.js), and any write made through the client
 * moves that on, so the next read goes back to the database. A reload
 * of the tab starts empty. Sign-out clears everything.
 */
const TTL_MS = 3 * 60 * 1000
const entries = new Map()

export function cachedQuery(key, fetcher, { force = false, ttl = TTL_MS } = {}) {
  const hit = entries.get(key)
  if (!force && hit && hit.version === getDataVersion() && Date.now() - hit.at < ttl) {
    return hit.promise
  }
  const entry = { at: Date.now(), version: getDataVersion(), promise: null }
  entry.promise = Promise.resolve().then(fetcher).catch((err) => {
    // A failed read is not remembered: the next caller asks again.
    if (entries.get(key) === entry) entries.delete(key)
    throw err
  })
  entries.set(key, entry)
  return entry.promise
}

/** Settled value for a key, if one is fresh, so a page can draw at once. */
export function peekCached(key, { ttl = TTL_MS } = {}) {
  const hit = entries.get(key)
  if (!hit || hit.version !== getDataVersion() || Date.now() - hit.at >= ttl) return undefined
  return hit.value
}

/** Remember the settled value beside its promise, for peekCached. */
export function settle(key, value) {
  const hit = entries.get(key)
  if (hit) hit.value = value
  return value
}

export function clearQueryCache() {
  entries.clear()
}

import { createClient } from '@supabase/supabase-js'

/**
 * Strip a byte-order mark and surrounding whitespace.
 *
 * CI secrets are easy to set with an invisible BOM or trailing newline —
 * piping a value into `gh secret set` from Windows PowerShell does exactly
 * that. The build then succeeds and the app dies at runtime on
 * `new URL(...)`, which is a miserable thing to debug from a stack trace in
 * minified code. Normalising here costs nothing.
 */
const clean = (value) => (value ?? '').replace(/^﻿/, '').trim()

const url = clean(import.meta.env.VITE_SUPABASE_URL)
const anonKey = clean(import.meta.env.VITE_SUPABASE_ANON_KEY)

// Fail loudly at startup rather than with a confusing network error later.
export const isConfigured = Boolean(url && anonKey)

if (!isConfigured && import.meta.env.DEV) {
  console.error(
    'Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Copy .env.example to .env.local and fill them in.',
  )
}

/* Short-lived read caches (employees, locked periods, the employee
   report) are only safe if any write empties them. Rather than trust
   every save button to remember, the client itself notices writes: any
   request to the database that is not a read moves dataVersion on, and
   a cache made under an older version is thrown away.

   RPCs are POSTs whether they read or write, so the read-only ones are
   named here by prefix. An unknown RPC counts as a write: the cost of a
   wrong guess that way is one extra request, not stale figures. */
let dataVersion = 0
export const getDataVersion = () => dataVersion
const READ_RPC = /\/rest\/v1\/rpc\/(report_|app_lookups|employee_directory|list_|is_|default_|verify_)/

function trackingFetch(input, init) {
  try {
    const target = typeof input === 'string' ? input : input?.url ?? ''
    const method = String(init?.method ?? (typeof input === 'object' && input?.method) ?? 'GET').toUpperCase()
    if (target.includes('/rest/v1/') && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
      && !READ_RPC.test(target)) {
      dataVersion += 1
    }
  } catch { /* counting is a nicety; the request goes ahead regardless */ }
  return fetch(input, init)
}

export const supabase = isConfigured
  ? createClient(url, anonKey, {
      global: { fetch: trackingFetch },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Off, and now simply because nothing arrives in a URL: there
        // are no recovery or invite links to catch. It stays off rather
        // than being deleted, because HashRouter owns the fragment and
        // would race anything that did.
        detectSessionInUrl: false,
      },
    })
  : null

/**
 * Supabase returns `{ data, error }` rather than throwing. Wrapping every
 * call in this keeps the pages free of repeated error plumbing and means a
 * failed RLS check surfaces as a real exception the UI can catch.
 */
export async function run(query) {
  const { data, error } = await query
  if (error) throw new Error(error.message ?? 'Request failed')
  return data
}

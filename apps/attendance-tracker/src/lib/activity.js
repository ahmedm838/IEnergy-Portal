import { useEffect } from 'react'

/*
 * Printing and WhatsApp, written to the change log. The portal's other
 * pages do the same with activity-log.js at the root.
 *
 * Neither changes a row, so the database's own log cannot see them.
 * log_activity() writes the line as the signed-in user. Sent straight
 * with fetch and keepalive rather than through the client, so it leaves
 * before a phone hands over to the WhatsApp app, and does not count as
 * a data change that would empty the read caches.
 */
const clean = (value) => (value ?? '').replace(/^\uFEFF/, '').trim()
const env = import.meta.env ?? {}
const url = clean(env.VITE_SUPABASE_URL).replace(/\/+$/, '')
const anonKey = clean(env.VITE_SUPABASE_ANON_KEY)

function token() {
  try {
    const ref = new URL(url).hostname.split('.')[0]
    return JSON.parse(localStorage.getItem(`sb-${ref}-auth-token`))?.access_token ?? null
  } catch {
    return null
  }
}

async function send(body, retry) {
  const jwt = token()
  if (!jwt) return
  try {
    const res = await fetch(`${url}/rest/v1/rpc/log_activity`, {
      method: 'POST',
      keepalive: true,
      headers: { apikey: anonKey, Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
      body,
    })
    // A sign-in being renewed: once more when the new token is in.
    if (res.status === 401 && retry) setTimeout(() => send(body, false), 4000)
    else if (!res.ok) console.warn('Change log:', res.status, await res.text())
  } catch (err) {
    console.warn('Change log:', err)
  }
}

/** action: 'print' or 'whatsapp'. A failure never stops either. */
export function logActivity({ page, action, item, code }) {
  send(JSON.stringify({
    p_page: page,
    p_action: action,
    p_item: item ?? null,
    p_codes: code == null || code === '' ? null : [Number(code)],
  }), true)
}

let describe = null

/** Says what a print of this page is, for its Print button and Ctrl+P. */
export function usePrintLog(page, item, code) {
  useEffect(() => {
    const mine = { page, item, code }
    describe = mine
    return () => { if (describe === mine) describe = null }
  }, [page, item, code])
}

/** Once, at start-up: every print of the app's pages is logged. */
export function startPrintLog() {
  let last = 0
  window.addEventListener('beforeprint', () => {
    // Some browsers fire it twice for one print.
    if (Date.now() - last < 1500) return
    last = Date.now()
    logActivity({ page: 'Attendance Tracker', ...describe, action: 'print' })
  })
}

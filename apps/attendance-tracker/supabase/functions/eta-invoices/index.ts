// =====================================================================
// eta-invoices
//
// The ETA Invoices page's link to the Egyptian Tax Authority e-invoicing
// API, for the company's own ERP registration ("Invoices Web App" on
// profile.eta.gov.eg > Taxpayer Profile > ERP).
//
//   { action: 'sync' }            Get latest invoices: asks ETA for every
//                                 document submitted since the last sync
//                                 (with a 3-day overlap, so a status that
//                                 changed just after is caught too) and
//                                 adds or updates eta_invoices.
//   { action: 'sync', from: ISO } The same from a chosen date, e.g. to
//                                 refresh statuses further back. Works in
//                                 30-day windows (ETA's limit) and stops
//                                 before the function's time runs out,
//                                 returning `resume` to call again with.
//   { action: 'details' }         Reads the full document of every invoice
//                                 whose amounts are not in yet (VAT,
//                                 withholding tax, extra discount...) and
//                                 writes them to eta_invoices, a small
//                                 batch per call (a long call is cut off
//                                 by the platform); returns `left`.
//   { action: 'pdf', uuid }       ETA's own printout of one document,
//                                 fetched at that moment and passed
//                                 straight through. Nothing is stored.
//
// Only an account that may open the eta-invoices page (Settings > Page
// access) gets anything; that is checked here against the database, the
// same rule the table's row level security uses.
//
// The ERP credentials are Edge Function secrets, entered in the Supabase
// dashboard and never in code:  ETA_CLIENT_ID, ETA_CLIENT_SECRET.
// Optional: ETA_ID_URL / ETA_API_URL to point at ETA's preprod hosts.
// =====================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const ETA_ID_URL = (Deno.env.get('ETA_ID_URL') || 'https://id.eta.gov.eg').replace(/\/$/, '')
const ETA_API_URL = (Deno.env.get('ETA_API_URL') || 'https://api.invoicing.eta.gov.eg').replace(/\/$/, '')
const OWN_TAX_ID = '755489675'

const DAY = 24 * 60 * 60 * 1000
const WINDOW_DAYS = 30            // ETA: at most 30 days between From and To
const OVERLAP_DAYS = 3
const TIME_BUDGET_MS = 110_000    // stop and hand back `resume` before the platform limit
const THROTTLE_MS = 2_100         // ETA: one search per 2 seconds per taxpayer
const DETAILS_BATCH = 12          // invoices read per 'details' call

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'content-disposition',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ETA's servers sometimes drop a connection mid-handshake. A dropped
// connection (not an HTTP error) is tried again up to three more times.
async function fetchRetry(url: string, init: RequestInit): Promise<Response> {
  let last: unknown
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await fetch(url, init)
    } catch (e) {
      last = e
      await sleep(600 * (attempt + 1))
    }
  }
  const host = new URL(url).host
  console.error(`ETA unreachable (${host}):`, last)
  throw new Error(`Could not reach the Tax Authority (${host}). Their server may be busy; try again in a minute.`)
}

// ---------------------------------------------------------------------
// ETA access token (OAuth client credentials). Kept for its lifetime in
// this function instance, so a burst of PDF downloads signs in once.
// ---------------------------------------------------------------------
let tokenCache: { token: string; until: number } | null = null

async function etaToken(): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.until) return tokenCache.token
  const id = Deno.env.get('ETA_CLIENT_ID')
  const secret = Deno.env.get('ETA_CLIENT_SECRET')
  if (!id || !secret) {
    throw new Error('The ETA API credentials are not set yet. Add ETA_CLIENT_ID and ETA_CLIENT_SECRET in Supabase > Edge Functions > Secrets.')
  }
  // Credentials in the form body only: ETA's identity server refuses a
  // request that also carries them in a Basic header (two client
  // authentication methods at once).
  const res = await fetchRetry(`${ETA_ID_URL}/connect/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: id.trim(),
      client_secret: secret.trim(),
    }),
  })
  const text = await res.text().catch(() => '')
  let body: Record<string, string> = {}
  try { body = JSON.parse(text) } catch (_) { /* not JSON */ }
  if (!res.ok || !body.access_token) {
    const why = [body.error, body.error_description].filter(Boolean).join(': ') || `HTTP ${res.status} ${text.slice(0, 200)}`.trim()
    throw new Error(`ETA refused the sign-in (${why}). Check the Client ID and Client Secret in Supabase.`)
  }
  const life = Math.max(60, Number(body.expires_in) || 3600)
  tokenCache = { token: body.access_token, until: Date.now() + (life - 60) * 1000 }
  return tokenCache.token
}

async function etaGet(path: string, accept = 'application/json'): Promise<Response> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetchRetry(`${ETA_API_URL}${path}`, {
      headers: { Authorization: `Bearer ${await etaToken()}`, Accept: accept, 'Accept-Language': 'en' },
    })
    if (res.status === 401 && attempt === 0) { tokenCache = null; continue }
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after')) || 2
      await sleep(Math.min(wait, 10) * 1000 + 200)
      continue
    }
    return res
  }
  throw new Error('ETA kept asking to slow down. Try again in a minute.')
}

async function etaError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  try {
    const j = JSON.parse(text)
    const e = j.error || j
    return e.details?.[0]?.message || e.message || e.code || text.slice(0, 300)
  } catch (_) {
    return text.slice(0, 300) || `HTTP ${res.status}`
  }
}

// ETA document summary -> eta_invoices row.
function toRow(d: Record<string, unknown>) {
  const num = (v: unknown) => (v == null || v === '' ? null : Number(v))
  const issuer = String(d.issuerId ?? '')
  return {
    uuid: String(d.uuid),
    internal_id: d.internalId ?? null,
    type_name: d.typeName === 'I' ? 'Invoice' : d.typeName === 'C' ? 'Credit Note' : d.typeName === 'D' ? 'Debit Note' : (d.documentTypeNamePrimaryLang ?? d.typeName ?? null),
    type_version: d.typeVersionName ?? null,
    date_issued: d.dateTimeIssued ?? null,
    date_received: d.dateTimeReceived ?? null,
    issuer_id: issuer || null,
    issuer_name: d.issuerName ?? null,
    receiver_id: d.receiverId ?? null,
    receiver_name: d.receiverName ?? null,
    total: num(d.total),
    net_amount: num(d.netAmount),
    total_sales: num(d.totalSales),
    total_discount: num(d.totalDiscount),
    status: d.status ?? null,
    status_note: null,
    direction: issuer === OWN_TAX_ID ? 'Sent' : 'Received',
    public_url: d.publicUrl ?? null,
    source: 'api',
    synced_at: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------
async function sync(admin: ReturnType<typeof createClient>, userId: string, fromIso?: string) {
  const started = Date.now()
  const { data: st } = await admin.from('eta_sync_state').select('*').eq('id', 1).maybeSingle()

  let from: Date
  if (fromIso) {
    from = new Date(fromIso)
  } else if (st?.synced_to) {
    from = new Date(new Date(st.synced_to).getTime() - OVERLAP_DAYS * DAY)
  } else {
    const { data: latest } = await admin.from('eta_invoices').select('date_received')
      .order('date_received', { ascending: false }).limit(1).maybeSingle()
    from = latest?.date_received
      ? new Date(new Date(latest.date_received).getTime() - OVERLAP_DAYS * DAY)
      : new Date(Date.now() - 365 * DAY)
  }
  if (Number.isNaN(from.getTime())) throw new Error('The start date is not a date.')

  const now = new Date()
  const known = new Map<string, string | null>()
  {
    // What is already here and its status, to count new vs changed.
    for (let off = 0; ; off += 1000) {
      const { data, error } = await admin.from('eta_invoices').select('uuid, status')
        .gte('date_received', new Date(from.getTime() - DAY).toISOString()).range(off, off + 999)
      if (error) throw error
      for (const r of data || []) known.set(r.uuid, r.status)
      if (!data || data.length < 1000) break
    }
  }

  let added = 0, updated = 0, seen = 0
  let windowFrom = from
  let lastCall = 0
  let resume: string | null = null

  while (windowFrom < now) {
    const windowTo = new Date(Math.min(windowFrom.getTime() + WINDOW_DAYS * DAY - 1000, now.getTime()))
    let token = ''
    const rows: ReturnType<typeof toRow>[] = []
    while (true) {
      if (Date.now() - started > TIME_BUDGET_MS) { resume = windowFrom.toISOString(); break }
      const wait = THROTTLE_MS - (Date.now() - lastCall)
      if (wait > 0) await sleep(wait)
      lastCall = Date.now()
      const q = new URLSearchParams({
        submissionDateFrom: windowFrom.toISOString(),
        submissionDateTo: windowTo.toISOString(),
        pageSize: '100',
      })
      if (token) q.set('continuationToken', token)
      const res = await etaGet(`/api/v1.0/documents/search?${q}`)
      if (!res.ok) throw new Error(`ETA search failed: ${await etaError(res)}`)
      const body = await res.json()
      for (const d of body.result || []) rows.push(toRow(d))
      token = body.metadata?.continuationToken || ''
      if (!token || token === 'EndofResultSet') break
    }
    if (resume) break

    // Only rows that are new or whose status moved are written, so the
    // change log records real changes and not every sync.
    const write = rows.filter((r) => !known.has(r.uuid) || known.get(r.uuid) !== r.status)
    seen += rows.length
    if (write.length) {
      const { error } = await admin.from('eta_invoices').upsert(write, { onConflict: 'uuid' })
      if (error) throw error
      for (const r of write) {
        if (known.has(r.uuid)) updated++; else added++
        known.set(r.uuid, r.status)
      }
    }
    windowFrom = new Date(windowTo.getTime() + 1000)
  }

  const reached = resume ? new Date(resume) : now
  // The stored "read up to" only moves forward; a look further back
  // (an explicit `from`) does not pull it back.
  const syncedTo = st?.synced_to && new Date(st.synced_to) > reached ? st.synced_to : reached.toISOString()
  await admin.from('eta_sync_state').update({
    last_synced_at: new Date().toISOString(),
    synced_to: syncedTo,
    last_added: added,
    last_updated: updated,
    last_error: null,
    last_by: userId,
  }).eq('id', 1)

  return { added, updated, seen, from: from.toISOString(), to: reached.toISOString(), resume }
}

// ---------------------------------------------------------------------
// Details: the amounts on the printout's summary, from the document
// ---------------------------------------------------------------------
type Amounts = {
  total_sales: number | null, total_discount: number | null, net_amount: number | null,
  vat_amount: number, wht_amount: number, other_taxes: number,
  extra_discount: number | null, total: number | null,
}

const n = (v: unknown) => {
  if (v == null || v === '') return null
  const x = Number(v)
  return Number.isFinite(x) ? x : null
}

// An XML document (some issuers submit XML), read for the few tags needed.
function fromXml(xml: string): Record<string, unknown> {
  const tag = (name: string) => {
    const m = xml.match(new RegExp(`<(?:\\w+:)?${name}>\\s*([^<]*?)\\s*</(?:\\w+:)?${name}>`, 'i'))
    return m ? m[1] : null
  }
  const out: Record<string, unknown> = {
    totalSalesAmount: tag('totalSalesAmount'), totalDiscountAmount: tag('totalDiscountAmount'),
    netAmount: tag('netAmount'), totalAmount: tag('totalAmount'), extraDiscountAmount: tag('extraDiscountAmount'),
  }
  // Document-level taxTotals only: cut before the first invoice line.
  const head = xml.split(/<(?:\w+:)?invoiceLines?\b/i)[0]
  const block = head.match(/<(?:\w+:)?taxTotals>([\s\S]*?)<\/(?:\w+:)?taxTotals>/i)
  const totals: { taxType: string, amount: string }[] = []
  if (block) {
    for (const m of block[1].matchAll(/<(?:\w+:)?taxTotal>([\s\S]*?)<\/(?:\w+:)?taxTotal>/gi)) {
      const t = m[1].match(/<(?:\w+:)?taxType>\s*([^<]*?)\s*</i)
      const a = m[1].match(/<(?:\w+:)?amount>\s*([^<]*?)\s*</i)
      if (t && a) totals.push({ taxType: t[1], amount: a[1] })
    }
  }
  out.taxTotals = totals
  return out
}

// The document, wherever ETA put it: as fields of the answer, as an
// object under `document`, or as the submitted JSON / XML text there.
function docOf(body: Record<string, unknown>): Record<string, unknown> {
  let d: unknown = body.document
  if (typeof d === 'string') {
    const t = d.trim()
    if (t.startsWith('<')) d = fromXml(t)
    else { try { d = JSON.parse(t) } catch (_) { d = null } }
  }
  if (d && typeof d === 'object') {
    // Some answers wrap it again: { documents: [ {...} ] }
    const inner = (d as Record<string, unknown>).documents
    if (Array.isArray(inner) && inner.length) d = inner[0]
    return { ...body, ...(d as Record<string, unknown>) }
  }
  return body
}

function amountsOf(body: Record<string, unknown>): Amounts | null {
  const d = docOf(body)
  const pick = (...keys: string[]) => {
    for (const k of keys) { const v = n(d[k]); if (v != null) return v }
    return null
  }
  const total = pick('totalAmount', 'total')
  const sales = pick('totalSalesAmount', 'totalSales')
  if (total == null && sales == null) return null
  let vat = 0, wht = 0, other = 0
  const taxes = Array.isArray(d.taxTotals) ? d.taxTotals as Record<string, unknown>[] : []
  for (const t of taxes) {
    const type = String(t.taxType ?? '').trim().toUpperCase()
    const amount = Math.abs(n(t.amount) ?? 0)
    if (type === 'T1') vat += amount
    else if (type === 'T4') wht += amount
    else other += amount
  }
  return {
    total_sales: sales,
    total_discount: pick('totalDiscountAmount', 'totalDiscount'),
    net_amount: pick('netAmount'),
    vat_amount: vat, wht_amount: wht, other_taxes: other,
    extra_discount: pick('extraDiscountAmount') ?? 0,
    total,
  }
}

async function readAmounts(uuid: string): Promise<Amounts | null> {
  // Details first (works for every status); the raw document if refused.
  for (const path of [`/api/v1.0/documents/${uuid}/details`, `/api/v1.0/documents/${uuid}/raw`]) {
    const res = await etaGet(path)
    if (!res.ok) { await res.body?.cancel(); continue }
    const body = await res.json().catch(() => null)
    if (body && typeof body === 'object') {
      const a = amountsOf(body as Record<string, unknown>)
      if (a) return a
    }
  }
  return null
}

async function details(admin: ReturnType<typeof createClient>) {
  const started = Date.now()
  const { data: todo, error } = await admin.from('eta_invoices').select('uuid')
    .is('details_at', null).order('date_received', { ascending: false }).limit(DETAILS_BATCH)
  if (error) throw error
  const queue = (todo || []).map((r: { uuid: string }) => r.uuid)
  let done = 0, failed = 0
  const failedIds: string[] = []
  // A few at a time; etaGet already waits when ETA says slow down.
  const worker = async () => {
    while (queue.length && Date.now() - started < 40_000) {
      const uuid = queue.shift()!
      try {
        const a = await readAmounts(uuid)
        // A figure ETA left out keeps the search's value rather than
        // being blanked.
        const patch = a
          ? { ...Object.fromEntries(Object.entries(a).filter(([, v]) => v != null)), details_at: new Date().toISOString() }
          // ETA gave nothing readable: mark it read so it is not asked
          // for forever. The search's own amounts stay.
          : { details_at: new Date().toISOString() }
        const { error: e } = await admin.from('eta_invoices').update(patch).eq('uuid', uuid)
        if (e) throw e
        if (a) done++; else { failed++; failedIds.push(uuid) }
      } catch (e) {
        failed++
        failedIds.push(uuid)
        console.error('details', uuid, e)
      }
      await sleep(150)
    }
  }
  await Promise.all([worker(), worker()])
  const { count } = await admin.from('eta_invoices').select('uuid', { count: 'exact', head: true }).is('details_at', null)
  return { done, failed, failedIds: failedIds.slice(0, 20), left: count ?? 0 }
}

// ---------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------
async function pdf(uuid: string): Promise<Response> {
  if (!/^[A-Za-z0-9]{10,40}$/.test(uuid)) return json({ error: 'That is not an ETA document ID.' }, 400)
  const res = await etaGet(`/api/v1.0/documents/${uuid}/pdf`, 'application/pdf')
  if (res.status === 404) return json({ error: 'ETA has no printout for this document in its current status (receivers can only download Valid, Rejected or Cancelled documents).' }, 404)
  if (res.status === 400) return json({ error: `ETA is not ready: ${await etaError(res)}` }, 409)
  if (!res.ok) return json({ error: `ETA PDF failed: ${await etaError(res)}` }, 502)
  return new Response(res.body, {
    status: 200,
    headers: {
      ...cors,
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${uuid}.pdf"`,
      'Cache-Control': 'private, max-age=300',
    },
  })
}

// ---------------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Not signed in.' }, 401)
  const caller = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } })
  const { data: userData, error: userError } = await caller.auth.getUser()
  if (userError || !userData?.user) return json({ error: 'Your session has expired. Sign in again.' }, 401)
  const { data: allowed, error: accessError } = await caller.rpc('can_open_page', { p_page: 'eta-invoices' })
  if (accessError) return json({ error: accessError.message }, 400)
  if (!allowed) return json({ error: 'The ETA Invoices page is not open to your role.' }, 403)

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
  const body = await req.json().catch(() => ({}))

  try {
    if (body.action === 'pdf') return await pdf(String(body.uuid || ''))
    if (body.action === 'sync') return json(await sync(admin, userData.user.id, body.from || undefined))
    if (body.action === 'details') return json(await details(admin))
    return json({ error: 'Unknown action.' }, 400)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (body.action === 'sync') {
      await admin.from('eta_sync_state').update({ last_error: message, last_synced_at: new Date().toISOString(), last_by: userData.user.id }).eq('id', 1)
    }
    return json({ error: message }, 502)
  }
})

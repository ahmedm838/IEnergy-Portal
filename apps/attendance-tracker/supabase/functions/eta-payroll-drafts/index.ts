// =====================================================================
// eta-payroll-drafts
//
// Payroll transfer's "Get past payroll drafts" button. Signs in to the
// Tax Authority's payroll portal (uptp.eta.gov.eg) with the login saved
// in Settings > Payroll > ETA payroll portal, and returns every monthly
// salary tax form (نموذج الاحتساب الشهري، U001) submitted for the year,
// with all its employee rows in the form's own codes (EI010, DTE160,
// TC530, END705 ...) — the same columns as the drafts uploaded by hand.
//
//   { year: 2026 }  ->  { forms: [ { formNo, month, payType, received,
//                                    employees, codes: [...], rows: [[...]] } ] }
//   payType 1 = basic (الصرفية الأساسية), 2 = additional (الإضافية).
//
// Nothing is stored: the page reads the forms the way it reads uploads.
// Only an account allowed the bank-forms page may call it. Nothing on the
// ETA portal is changed: only reads (GET) after signing in.
//
// Sign-in: uptp.eta.gov.eg (SAP) hands over to ETA's sign-in page
// (auth.eta.gov.eg, Keycloak, SAML). The function follows the same steps
// a browser does — redirects and the pages that post themselves on —
// fills the user name and password into the sign-in form, and keeps the
// cookies each site sets, until it is back on uptp.eta.gov.eg signed in.
// =====================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const UPTP = 'https://uptp.eta.gov.eg'
const START = `${UPTP}/sap/bc/ui5_ui5/sap/ZMCF_PAYROLL/index.html?sap-client=300&sap-language=AR`
const ODATA = `${UPTP}/sap/opu/odata/sap/ERP_FMCA_MC_SRV/`
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

class Fail extends Error {}

// ---------------------------------------------------------------------
// A small browser: cookies per host, redirects followed by hand.
// ---------------------------------------------------------------------
class Browser {
  jar = new Map<string, Map<string, string>>()   // host -> name -> value
  trail: string[] = []                           // steps, for error messages (no values)

  cookieHeader(url: URL) {
    const out: string[] = []
    for (const [host, cookies] of this.jar) {
      if (url.hostname === host || url.hostname.endsWith('.' + host)) for (const [k, v] of cookies) out.push(`${k}=${v}`)
    }
    return out.join('; ')
  }

  keep(url: URL, res: Response) {
    const list = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? []
    for (const line of list) {
      const [pair, ...attrs] = line.split(';')
      const i = pair.indexOf('=')
      if (i < 1) continue
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim()
      const dom = attrs.map((a) => a.trim()).find((a) => /^domain=/i.test(a))
      const host = dom ? dom.slice(7).replace(/^\./, '').toLowerCase() : url.hostname
      if (!this.jar.has(host)) this.jar.set(host, new Map())
      const expired = attrs.some((a) => /^max-age=0$/i.test(a.trim()) || /^expires=.*19[0-7]\d/i.test(a.trim()))
      if (expired || value === '') this.jar.get(host)!.delete(name)
      else this.jar.get(host)!.set(name, value)
    }
  }

  async request(url: string, init: { method?: string; body?: string; accept?: string } = {}) {
    const u = new URL(url)
    const headers: Record<string, string> = { 'User-Agent': UA, Accept: init.accept ?? 'text/html,application/xhtml+xml,*/*', 'Accept-Language': 'ar,en' }
    const c = this.cookieHeader(u)
    if (c) headers.Cookie = c
    if (init.body != null) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    let res: Response
    try {
      res = await fetch(u, { method: init.method ?? 'GET', body: init.body, headers, redirect: 'manual' })
    } catch (e) {
      throw new Fail(`Could not reach ${u.host} (${(e as Error).message}). The Tax Authority's site may be down; try again later.`)
    }
    this.keep(u, res)
    this.trail.push(`${init.method ?? 'GET'} ${u.host}${u.pathname} → ${res.status}`)
    return res
  }

  // Follows redirects and self-posting forms (SAML) until a page that
  // needs something else. Returns that page.
  async walk(url: string, method = 'GET', body?: string) {
    for (let hop = 0; hop < 20; hop++) {
      const res = await this.request(url, { method, body })
      const loc = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url).href; method = 'GET'; body = undefined
        await res.body?.cancel()
        continue
      }
      const html = await res.text()
      const form = forms(html, url).find((f) => 'SAMLRequest' in f.fields || 'SAMLResponse' in f.fields)
      if (form) { url = form.action; method = 'POST'; body = new URLSearchParams(form.fields).toString(); continue }
      return { url, status: res.status, html }
    }
    throw new Fail('The Tax Authority\'s sign-in kept redirecting. Try again later.')
  }
}

const decode = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? '') : null
}

function forms(html: string, base: string) {
  const out: { action: string; fields: Record<string, string>; names: string[] }[] = []
  for (const m of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const action = new URL(attr(m[1], 'action') || base, base).href
    const fields: Record<string, string> = {}
    const names: string[] = []
    for (const t of m[2].matchAll(/<input\b[^>]*>/gi)) {
      const n = attr(t[0], 'name')
      if (!n) continue
      names.push(n)
      const type = (attr(t[0], 'type') || '').toLowerCase()
      if (type === 'checkbox' || type === 'submit') continue
      fields[n] = attr(t[0], 'value') ?? ''
    }
    out.push({ action, fields, names })
  }
  return out
}

// The message Keycloak shows on its sign-in page after a refusal.
function loginMessage(html: string) {
  const m = /<span[^>]*(?:kc-feedback-text|input-error|alert)[^>]*>([\s\S]*?)<\/span>/i.exec(html)
  return m ? decode(m[1].replace(/<[^>]+>/g, '')).trim() : ''
}

async function signIn(b: Browser, username: string, password: string) {
  let page = await b.walk(START)
  if (new URL(page.url).host === new URL(UPTP).host && !/name=["']?password/i.test(page.html)) return   // already signed in
  for (let attempt = 0; attempt < 2; attempt++) {
    const login = forms(page.html, page.url).find((f) => f.names.includes('password'))
    if (!login) {
      if (/otp|totp|verification code|رمز التحقق/i.test(page.html)) throw new Fail('ETA asked for a verification code, which this button cannot give. Sign in on the ETA portal once to clear it, or ask ETA to turn the code off for this account.')
      throw new Fail(`The ETA sign-in page was not where expected (${b.trail.slice(-3).join('; ')}).`)
    }
    const user = login.names.find((n) => /^(username|user|email|login)$/i.test(n)) || 'username'
    const fields = { ...login.fields, [user]: username, password }
    page = await b.walk(login.action, 'POST', new URLSearchParams(fields).toString())
    const host = new URL(page.url).host
    if (host === new URL(UPTP).host) return
    if (forms(page.html, page.url).some((f) => f.names.includes('password'))) {
      const why = loginMessage(page.html)
      throw new Fail(`ETA refused the user name or password${why ? ` (${why})` : ''}. Check the login in Settings > Payroll > ETA payroll portal.`)
    }
    if (/otp|totp|رمز/i.test(page.html)) throw new Fail('ETA asked for a verification code after the password, which this button cannot give.')
  }
  throw new Fail(`Signing in to ETA did not finish (${b.trail.slice(-3).join('; ')}).`)
}

async function odata(b: Browser, path: string) {
  const res = await b.request(ODATA + path, { accept: 'application/json' })
  const text = await res.text()
  if (res.status === 401 || res.status === 403 || /<form/i.test(text.slice(0, 2000))) throw new Fail('ETA signed the session out while reading the forms. Try again.')
  let j: { d?: unknown; error?: { message?: { value?: string } } }
  try { j = JSON.parse(text) } catch (_) { throw new Fail(`ETA answered ${res.status} with something other than data while reading ${path.split('?')[0]}.`) }
  if (!res.ok) throw new Fail(`ETA could not read ${path.split('?')[0]}: ${j.error?.message?.value || res.status}`)
  return j.d as Record<string, unknown>
}

type Field = { FIELDNAME: string; FIELDVALUE: string }
type Block = { FORMID: string; FORMNO: string; DATA: Field[] }

async function formData(b: Browser, id: string, formId: string, no: string, table: boolean) {
  const d = await odata(b, `GetFormData?FormBundleID='${id}'&FormID='${formId}'&FormNo='${no}'&TableForm='${table ? 'X' : ''}'&$format=json`)
  const raw = String(d.FormData || '')
  if (!raw) return [] as Block[]
  return JSON.parse(raw) as Block[]
}

const sapDate = (v: unknown) => {
  const m = /\/Date\((\d+)/.exec(String(v || ''))
  return m ? new Date(Number(m[1])).toISOString() : null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'POST only.' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Not signed in.' }, 401)
  const caller = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } })
  const { data: userData, error: userError } = await caller.auth.getUser()
  if (userError || !userData?.user) return json({ error: 'Your session has expired. Sign in again.' }, 401)
  const { data: allowed, error: accessError } = await caller.rpc('can_open_page', { p_page: 'bank-forms' })
  if (accessError) return json({ error: accessError.message }, 500)
  if (!allowed) return json({ error: 'Your account cannot open Bank forms.' }, 403)

  let year = new Date().getFullYear()
  try { const body = await req.json(); if (body?.year) year = Number(body.year) } catch (_) { /* default year */ }
  if (!(year >= 2023 && year <= 2100)) return json({ error: 'Choose a year from 2023 on.' }, 400)
  const yy = String(year).slice(-2)

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: login, error: loginError } = await admin.rpc('eta_uptp_login_secret')
  if (loginError) return json({ error: `Could not read the saved ETA login: ${loginError.message}` }, 500)
  const cred = Array.isArray(login) ? login[0] : login
  if (!cred?.username || !cred?.password) {
    return json({ error: 'No ETA payroll portal login is saved yet. A super admin adds it in Settings > Payroll > ETA payroll portal.' }, 400)
  }

  const b = new Browser()
  try {
    await signIn(b, cred.username, cred.password)

    const accounts = (await odata(b, 'Accounts?$format=json')).results as { AccountID: string }[]
    if (!accounts?.length) throw new Fail('ETA shows no taxpayer account for this login.')

    const list: Record<string, unknown>[] = []
    for (const a of accounts) {
      const d = await odata(b, `Accounts('${a.AccountID}')/FormBundles?$format=json&$filter=StatusID%20eq%20%27submitted%27`)
      list.push(...((d.results as Record<string, unknown>[]) || []))
    }
    const monthly = list
      .filter((f) => f.FormBundleTypeID === 'U001' && /^\d{4}$/.test(String(f.PeriodID)) && String(f.PeriodID).endsWith(yy))
      .sort((a, b) => String(sapDate(a.ReceiptDate)).localeCompare(String(sapDate(b.ReceiptDate))))

    const out = []
    for (const f of monthly) {
      const id = String(f.FormBundleID)
      const head = (await formData(b, id, 'U001', '1', false))[0]
      const hv = (k: string) => String(head?.DATA.find((x) => x.FIELDNAME === k)?.FIELDVALUE ?? '').trim()
      const total = Number(hv('A_EMP_TOT')) || 0
      const blocks: Block[] = []
      // the employee table comes in pages (0001, 0002 ...); read until all are in
      for (let page = 1; page <= 100; page++) {
        const got = await formData(b, id, 'U001_DETAIL', String(page).padStart(4, '0'), true)
        if (!got.length) break
        blocks.push(...got)
        if (!total || blocks.length >= total) break
      }
      const codes: string[] = []
      for (const blk of blocks) for (const x of blk.DATA) if (!codes.includes(x.FIELDNAME)) codes.push(x.FIELDNAME)
      const rows = blocks.map((blk) => {
        const m = new Map(blk.DATA.map((x) => [x.FIELDNAME, String(x.FIELDVALUE ?? '').trim()]))
        return codes.map((c) => m.get(c) ?? '')
      })
      out.push({
        formNo: id,
        month: Number(String(f.PeriodID).slice(0, 2)),
        payType: Number(hv('A_PAY_TYPE')) || 1,
        received: sapDate(f.ReceiptDate),
        employees: rows.length,
        expected: total,
        codes,
        rows,
      })
    }
    return json({ year, forms: out })
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, 502)
    console.error('eta-payroll-drafts', e, b.trail)
    return json({ error: `Unexpected error: ${(e as Error).message}` }, 500)
  }
})

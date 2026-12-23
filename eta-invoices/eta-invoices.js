/* ETA Invoices
   - Every e-invoice the Egyptian Tax Authority holds for the company,
     from the eta_invoices table (loaded once from the portal export,
     then kept current by the Get latest invoices button).
   - Get latest invoices calls the eta-invoices edge function, which signs
     in to the ETA API with the company's ERP credentials (Supabase
     secrets) and adds whatever was submitted since the last sync.
   - Each invoice's amounts as on ETA's printout: total sales, total
     discount, items after discount, VAT, withholding tax, extra invoice
     discount and total amount. The search gives only some; the rest are
     read from each document once (edge function action 'details').
   - PDFs are kept on the cPanel server (api/eta-invoice-file.php), like
     the employee files. "Save PDFs to server" saves every invoice not
     saved yet; Get latest invoices saves the new ones by itself. A saved
     invoice shows a Saved mark, and Open / Save then read the server's
     copy instead of asking ETA.
   - Open to whoever Settings > Page access lets in (finance to start
     with, and super admins). Row level security says the same.
*/

const $ = (id) => document.getElementById(id)
const PAGE_SIZE = 100
const FILE_API = '../api/eta-invoice-file.php'

/* The amount columns, in table order. `key` is the eta_invoices column. */
const AMOUNTS = [
  { key: 'total_sales',    label: 'Total sales' },
  { key: 'total_discount', label: 'Total discount' },
  { key: 'net_amount',     label: 'Total items after discount' },
  { key: 'vat_amount',     label: 'Value added tax' },
  { key: 'wht_amount',     label: 'Withholding tax' },
  { key: 'extra_discount', label: 'Extra invoice discount' },
  { key: 'total',          label: 'Total amount' },
]
const AMOUNT_KEYS = new Set(AMOUNTS.map((a) => a.key))

const state = { rows: [], sync: null, sort: { key: 'date_received', dir: -1 }, shown: PAGE_SIZE }
let supabase = null

/* Arabic letters folded so a search finds أحمد as احمد, and so on. */
const fold = (s) => String(s ?? '').toLowerCase()
  .replace(/[ً-ْـ]/g, '')
  .replace(/[أإآٱ]/g, 'ا')
  .replace(/ى/g, 'ي')
  .replace(/ة/g, 'ه')

const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric' })
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit' })
const fmtDate = (v) => (v ? dateFmt.format(new Date(v)) : '')
const fmtTime = (v) => (v ? timeFmt.format(new Date(v)) : '')
/* The day in Cairo, as yyyy-mm-dd, for the From / To filters. */
const cairoDay = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }) : '')

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

function notice(text, kind) {
  const n = $('notice')
  n.hidden = !text
  n.className = 'eta-notice' + (kind ? ` is-${kind}` : '')
  n.textContent = text || ''
}

/* ------------------------------------------------------------------ */
async function load() {
  const all = []
  // The API hands back at most 1000 rows a request.
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('eta_invoices')
      .select('uuid, internal_id, type_name, type_version, date_issued, date_received, issuer_id, issuer_name, receiver_id, receiver_name, total, net_amount, total_sales, total_discount, vat_amount, wht_amount, other_taxes, extra_discount, details_at, pdf_saved_at, status, status_note, direction')
      .order('date_received', { ascending: false })
      .range(from, from + 999)
    if (error) throw error
    all.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  state.rows = all
  const { data: sync } = await supabase.from('eta_sync_state').select('*').eq('id', 1).maybeSingle()
  state.sync = sync || null
}

function fillFilters() {
  const pick = (id, key, label) => {
    const sel = $(id)
    const keep = sel.value
    const values = [...new Set(state.rows.map((r) => r[key]).filter(Boolean))].sort()
    sel.innerHTML = ''
    sel.append(new Option(label, ''))
    for (const v of values) sel.append(new Option(v, v))
    if (values.includes(keep)) sel.value = keep
  }
  pick('fStatus', 'status', 'All statuses')
  pick('fType', 'type_name', 'All types')
}

function showSyncInfo() {
  const s = state.sync
  const parts = [`${state.rows.length.toLocaleString('en-US')} documents`]
  if (s?.last_synced_at) {
    parts.push(`last fetched from ETA ${fmtDate(s.last_synced_at)} ${fmtTime(s.last_synced_at)}`)
  } else {
    parts.push('not fetched from ETA yet')
  }
  $('syncInfo').textContent = parts.join(' · ')
}

function filtered() {
  const q = fold($('search').value.trim())
  const st = $('fStatus').value
  const ty = $('fType').value
  const from = $('fFrom').value
  const to = $('fTo').value
  return state.rows.filter((r) => {
    if (st && r.status !== st) return false
    if (ty && r.type_name !== ty) return false
    if (from || to) {
      const d = cairoDay(r.date_received)
      if (from && d < from) return false
      if (to && d > to) return false
    }
    if (q && ![r.issuer_name, r.issuer_id, r.internal_id, r.uuid, r.receiver_name].some((v) => fold(v).includes(q))) return false
    return true
  })
}

function sorted(list) {
  const { key, dir } = state.sort
  return list.slice().sort((a, b) => {
    let x = a[key], y = b[key]
    if (AMOUNT_KEYS.has(key)) { x = Number(x) || 0; y = Number(y) || 0 }
    else if (key === 'pdf_saved_at') { x = x ? 1 : 0; y = y ? 1 : 0 }
    else { x = x == null ? '' : String(x); y = y == null ? '' : String(y) }
    return x < y ? -dir : x > y ? dir : 0
  })
}

function drawStats(list) {
  const valid = list.filter((r) => r.status === 'Valid')
  const sum = (xs) => xs.reduce((s, r) => s + (Number(r.total) || 0), 0)
  const notValid = list.length - valid.length
  const suppliers = new Set(valid.map((r) => r.issuer_id)).size
  const latest = list.reduce((m, r) => (r.date_received && (!m || r.date_received > m) ? r.date_received : m), null)
  const box = $('stats')
  box.innerHTML = ''
  const stat = (label, value, sub) => {
    const s = el('div', 'eta-stat')
    s.append(el('div', 'eta-stat-label', label), el('div', 'eta-stat-value', value))
    if (sub) s.append(el('div', 'eta-stat-sub', sub))
    box.append(s)
  }
  stat('Documents shown', list.length.toLocaleString('en-US'), notValid ? `${notValid} cancelled, rejected or other` : 'all valid')
  stat('Valid total (EGP)', money.format(sum(valid)), `${valid.length.toLocaleString('en-US')} valid documents`)
  stat('Suppliers', suppliers.toLocaleString('en-US'), 'with valid documents')
  const saved = list.filter((r) => r.pdf_saved_at).length
  stat('PDFs saved on server', `${saved.toLocaleString('en-US')} of ${list.length.toLocaleString('en-US')}`,
    saved === list.length ? 'all saved' : `${(list.length - saved).toLocaleString('en-US')} not saved yet`)
  stat('Latest received', latest ? fmtDate(latest) : '—', latest ? fmtTime(latest) : '')
  updateSaveAllBtn()
}

function statusCell(r) {
  const td = el('td')
  const s = el('span', `eta-status ${String(r.status || '').toLowerCase()}`, r.status || '—')
  td.append(s)
  if (r.status_note) td.append(el('span', 'eta-status-note', r.status_note))
  return td
}

function pdfCell(r) {
  const td = el('td', 'center')
  const box = el('span', 'eta-pdf')
  const mark = el('span', r.pdf_saved_at ? 'eta-saved is-saved' : 'eta-saved', r.pdf_saved_at ? '✓ Saved' : 'Not saved')
  mark.title = r.pdf_saved_at
    ? `Saved on the server ${fmtDate(r.pdf_saved_at)} ${fmtTime(r.pdf_saved_at)}`
    : 'Not saved on the server yet'
  mark.dataset.uuid = r.uuid
  const open = el('button', 'btn', 'Open')
  open.type = 'button'
  open.title = 'Open ETA\'s PDF of this document'
  open.addEventListener('click', () => getPdf(r, 'open', open))
  const save = el('button', 'btn', 'Save')
  save.type = 'button'
  save.title = `Download to this computer as "${pdfName(r)}"`
  save.addEventListener('click', () => getPdf(r, 'save', save))
  box.append(mark, open, save)
  td.append(box)
  return td
}

/* The first 4 columns stay in place when the table scrolls sideways:
   each is sticky, offset by the widths of the ones before it. */
const FROZEN = 4
function freezeColumns() {
  const table = $('table')
  const heads = [...table.querySelectorAll('thead th')].slice(0, FROZEN)
  let left = 0
  heads.forEach((th, i) => {
    table.style.setProperty(`--freeze-${i + 1}`, `${left}px`)
    left += th.getBoundingClientRect().width
  })
}
window.addEventListener('resize', () => { if (supabase) freezeColumns() })

/* An amount; blank (—) when ETA's document has not been read for it yet. */
function amountCell(r, key) {
  const v = r[key]
  if (v == null) {
    const td = el('td', 'num eta-pending', '—')
    td.title = 'Not read from ETA yet. Press Get latest invoices.'
    return td
  }
  const td = el('td', 'num', money.format(Number(v) || 0))
  if (key === 'vat_amount' && Number(r.other_taxes)) td.title = `Other taxes on this invoice: ${money.format(Number(r.other_taxes))}`
  return td
}

function draw() {
  const list = sorted(filtered())
  drawStats(list)
  const body = $('rows')
  body.innerHTML = ''
  const page = list.slice(0, state.shown)
  page.forEach((r, i) => {
    const tr = el('tr')
    tr.append(el('td', 'num', String(i + 1)))
    const rec = el('td'); rec.append(document.createTextNode(fmtDate(r.date_received)), el('span', 'eta-time', fmtTime(r.date_received)))
    const iss = el('td'); iss.append(document.createTextNode(fmtDate(r.date_issued)), el('span', 'eta-time', fmtTime(r.date_issued)))
    const sup = el('td', 'eta-supplier')
    sup.append(el('span', 'eta-supplier-name', r.issuer_name || ''), el('span', 'eta-taxid', r.issuer_id || ''))
    const iid = el('td')
    iid.append(document.createTextNode(r.internal_id || ''), el('span', 'eta-uuid', r.uuid))
    tr.append(rec, iss, sup, iid, el('td', null, r.type_name || ''))
    for (const a of AMOUNTS) tr.append(amountCell(r, a.key))
    tr.append(statusCell(r), pdfCell(r))
    body.append(tr)
  })
  if (!page.length) {
    const tr = el('tr'); const td = el('td', 'eta-empty', state.rows.length ? 'No documents match.' : 'No documents yet. Press Get latest invoices.')
    td.colSpan = 8 + AMOUNTS.length; tr.append(td); body.append(tr)
  }
  const foot = $('foot')
  foot.innerHTML = ''
  if (list.length) {
    const tr = el('tr')
    // The label spans the 4 frozen columns only, so it stays put with them.
    const label = el('td', 'eta-foot-label', `${list.length.toLocaleString('en-US')} documents`); label.colSpan = 4
    tr.append(label, el('td'), el('td'))
    for (const a of AMOUNTS) tr.append(el('td', 'num', money.format(list.reduce((s, r) => s + (Number(r[a.key]) || 0), 0))))
    const note = el('td', null, 'all statuses'); note.colSpan = 2
    tr.append(note)
    foot.append(tr)
  }
  const more = $('moreBtn')
  more.hidden = list.length <= state.shown
  more.textContent = `Show more (${(list.length - state.shown).toLocaleString('en-US')} left)`
  freezeColumns()
  document.querySelectorAll('th.sortable').forEach((th) => {
    th.classList.toggle('sorted-asc', th.dataset.sort === state.sort.key && state.sort.dir === 1)
    th.classList.toggle('sorted-desc', th.dataset.sort === state.sort.key && state.sort.dir === -1)
  })
}

/* ------------------------------------------------------------------ */
/* The edge function's error, read from its JSON answer. */
async function fnError(error) {
  try {
    const body = await error.context.json()
    if (body && body.error) return body.error
  } catch (_) { /* not JSON */ }
  return error.message || String(error)
}

async function syncLatest() {
  const btn = $('syncBtn')
  btn.disabled = true
  const label = btn.textContent
  let added = 0, updated = 0, from
  try {
    let body = { action: 'sync' }
    for (let round = 0; round < 40; round++) {
      btn.textContent = round ? `Still fetching… (${added} new so far)` : 'Fetching from ETA…'
      notice('Asking the Tax Authority for new documents. This can take up to a minute.')
      const { data, error } = await supabase.functions.invoke('eta-invoices', { body })
      if (error) throw new Error(await fnError(error))
      added += data.added || 0
      updated += data.updated || 0
      from = from || data.from
      if (!data.resume) break
      body = { action: 'sync', from: data.resume }
    }
    await load()
    fillFilters()
    showSyncInfo()
    draw()
    const read = await readDetails(btn)
    const saved = await saveAll(btn, { quiet: true })
    const what = added || updated
      ? `${added} new document${added === 1 ? '' : 's'} added${updated ? `, ${updated} status change${updated === 1 ? '' : 's'} updated` : ''}.`
      : 'No new documents. Everything is up to date.'
    const extra = [
      read.done ? `Amounts read for ${read.done} invoice${read.done === 1 ? '' : 's'}.` : '',
      read.left ? `${read.left} still to read — press Get latest invoices again.` : '',
      saved.done ? `${saved.done} PDF${saved.done === 1 ? '' : 's'} saved to the server.` : '',
      saved.failed ? `${saved.failed} PDF${saved.failed === 1 ? '' : 's'} could not be saved (${saved.lastError}).` : '',
    ].filter(Boolean).join(' ')
    notice(`${what} Checked ETA submissions from ${fmtDate(from)}. ${extra}`.trim(), saved.failed ? 'error' : 'ok')
  } catch (err) {
    notice(`Could not get the latest invoices: ${err.message || err}`, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
}

/* Reads the full document of every invoice whose amounts are not in yet,
   in rounds (each edge function call stops before its time runs out). */
async function readDetails(btn) {
  let done = 0, left = state.rows.filter((r) => !r.details_at).length
  if (!left) return { done, left }
  // Small batches, one call each: a long call is cut off by Supabase.
  let errors = 0, stuck = 0
  for (let round = 0; round < 300 && left; round++) {
    btn.textContent = `Reading amounts… (${left} left)`
    notice(`Reading each invoice's amounts from the Tax Authority: ${left} left. The first time this takes a few minutes; keep the page open.`)
    const { data, error } = await supabase.functions.invoke('eta-invoices', { body: { action: 'details' } })
    if (error) {
      // One failed batch is tried again; three in a row stop the run.
      if (++errors >= 3) { await load(); draw(); throw new Error(await fnError(error)) }
      await new Promise((r) => setTimeout(r, 3000))
      continue
    }
    errors = 0
    done += data.done || 0
    const before = left
    left = data.left ?? left
    if (left >= before) { if (++stuck >= 3) break } else stuck = 0
    // Show the amounts as they come in.
    if (round % 5 === 4) { await load(); draw() }
  }
  await load()
  draw()
  return { done, left }
}

async function catchUpDetails() {
  const btn = $('syncBtn')
  const label = btn.textContent
  btn.disabled = true
  try {
    const read = await readDetails(btn)
    notice(read.left
      ? `Amounts read for ${read.done} invoices; ${read.left} still to read — reload the page or press Get latest invoices.`
      : `Amounts read for ${read.done} invoice${read.done === 1 ? '' : 's'}.`, read.left ? 'error' : 'ok')
  } catch (err) {
    notice(`Could not read the invoices' amounts: ${err.message || err}`, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
}

/* The caller's sign-in token, for the cPanel PHP endpoint. */
async function authHeaders() {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Your session has expired. Sign in again.')
  return { Authorization: `Bearer ${session.access_token}`, 'X-Supabase-Token': session.access_token }
}

async function saveOne(r) {
  const res = await fetch(`${FILE_API}?uuid=${encodeURIComponent(r.uuid)}`, { method: 'POST', headers: await authHeaders() })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
  r.pdf_saved_at = new Date().toISOString()
  // Mark the row on screen at once, without redrawing the table.
  document.querySelectorAll(`.eta-saved[data-uuid="${r.uuid}"]`).forEach((m) => {
    m.className = 'eta-saved is-saved'
    m.textContent = '✓ Saved'
    m.title = `Saved on the server ${fmtDate(r.pdf_saved_at)} ${fmtTime(r.pdf_saved_at)}`
  })
}

let saving = false

function updateSaveAllBtn() {
  const btn = $('saveAllBtn')
  if (!btn || saving) return
  const left = state.rows.filter((r) => !r.pdf_saved_at).length
  btn.textContent = left ? `Save PDFs to server (${left.toLocaleString('en-US')})` : 'All PDFs saved'
  btn.disabled = !left
}

/* Saves every invoice's PDF not on the server yet, one at a time (ETA
   allows only so many downloads at once). */
async function saveAll(progressBtn, { quiet = false } = {}) {
  const todo = state.rows.filter((r) => !r.pdf_saved_at)
  const result = { done: 0, failed: 0, lastError: '' }
  if (!todo.length || saving) return result
  saving = true
  const own = $('saveAllBtn')
  own.disabled = true
  const label = progressBtn.textContent
  let inARow = 0
  try {
    for (const [i, r] of todo.entries()) {
      progressBtn.textContent = `Saving PDFs… ${i + 1} of ${todo.length}`
      if (!quiet) notice(`Saving PDFs to the server: ${i + 1} of ${todo.length}. You can keep using the page.`)
      try {
        await saveOne(r)
        result.done++
        inARow = 0
      } catch (err) {
        result.failed++
        inARow++
        result.lastError = err.message || String(err)
        // Something is wrong on every one (signed out, server down):
        // stop rather than run through hundreds of failures.
        if (inARow >= 5 || /sign in|not open|Not signed/i.test(result.lastError)) break
      }
    }
  } finally {
    saving = false
    progressBtn.textContent = label
    own.disabled = false
    drawStats(sorted(filtered()))
  }
  if (!quiet) {
    const left = state.rows.filter((r) => !r.pdf_saved_at).length
    notice(result.failed
      ? `${result.done} PDF${result.done === 1 ? '' : 's'} saved; ${result.failed} could not be (${result.lastError}).${left ? ` ${left} still not saved — press the button again to retry.` : ''}`
      : `${result.done} PDF${result.done === 1 ? '' : 's'} saved to the server.`, result.failed ? 'error' : 'ok')
  }
  return result
}

function pdfName(r) {
  const clean = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  // Supplier name and internal ID, e.g. "شركة النور - INV-1043.pdf".
  const parts = [clean(r.issuer_name), clean(r.internal_id)].filter(Boolean)
  return (parts.join(' - ') || r.uuid) + '.pdf'
}

/* One invoice's PDF as a Blob: the server's saved copy when there is
   one, otherwise ETA's printout through the edge function. */
async function fetchPdf(r) {
  // Fetched directly rather than through functions.invoke: the client
  // library reads any reply that is not JSON or octet-stream as text,
  // which mangles a PDF's bytes (viewers then call it password protected).
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Your session has expired. Sign in again.')
  // Saved invoices come from the cPanel folder only. ETA is asked only
  // for an invoice not saved yet, or when the server copy cannot be read
  // (and then the page says why).
  if (r.pdf_saved_at) {
    let why = ''
    try {
      const res = await fetch(`${FILE_API}?uuid=${encodeURIComponent(r.uuid)}`, { headers: await authHeaders() })
      if (res.ok && (res.headers.get('content-type') || '').includes('pdf')) return res.blob()
      const body = await res.json().catch(() => ({}))
      why = body.error || `HTTP ${res.status}`
    } catch (err) {
      why = err.message || String(err)
    }
    console.warn('Saved PDF not read from the server:', r.uuid, why)
    fetchPdf.serverError = why
  }
  const res = await fetch(`${supabase.supabaseUrl}/functions/v1/eta-invoices`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: supabase.supabaseKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'pdf', uuid: r.uuid }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error || `HTTP ${res.status}`)
  }
  return res.blob()
}

/* pdf-lib, the copy Bank forms already carries, loaded on first use. */
let pdfLibLoading = null
function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib)
  pdfLibLoading = pdfLibLoading || new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = '../bank-forms/vendor/pdf-lib.min.js'
    s.onload = () => resolve(window.PDFLib)
    s.onerror = () => { pdfLibLoading = null; reject(new Error('Could not load the PDF tools. Check the connection and try again.')) }
    document.head.append(s)
  })
  return pdfLibLoading
}

/* pdf.js (kept in vendor/), to read ETA's encrypted printouts. */
const PRINT_SCALE = 2 // about 144 dpi: sharp on paper, a sane file size
let pdfJsLoading = null
function loadPdfJs() {
  pdfJsLoading = pdfJsLoading || import('../vendor/pdfjs-4.10.38/pdf.min.js').then((m) => {
    m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs-4.10.38/pdf.worker.min.js', import.meta.url).href
    return m
  }).catch((e) => { pdfJsLoading = null; throw e })
  return pdfJsLoading
}

/* Print invoices: every invoice the filters show, in the table's order,
   put together into one PDF and sent to the print dialog. Saved copies
   come from the server; the rest from ETA. One that cannot be had is
   left out and named afterwards. */
const PAGE_TITLE = document.title
async function printInvoices() {
  const list = sorted(filtered())
  if (!list.length) { notice('No invoices match the filters, so there is nothing to print.', 'error'); return }
  if (list.length > 150 && !confirm(`Print ${list.length.toLocaleString('en-US')} invoices in one PDF? This can take several minutes. Use the filters to print fewer.`)) return
  const btn = $('printBtn')
  const label = btn.textContent
  btn.disabled = true
  try {
    const { PDFDocument } = await loadPdfLib()
    const parts = new Array(list.length)
    const failed = []
    let next = 0, got = 0
    // A few at a time; the parts keep the table's order.
    const worker = async () => {
      while (next < list.length) {
        const i = next++
        const r = list[i]
        try {
          parts[i] = await (await fetchPdf(r)).arrayBuffer()
        } catch (err) {
          failed.push(`${r.internal_id || r.uuid} (${err.message || err})`)
        }
        got++
        btn.textContent = `Preparing… ${got} of ${list.length}`
        notice(`Collecting the invoices' PDFs: ${got} of ${list.length}.`)
      }
    }
    await Promise.all([worker(), worker(), worker()])
    if (!parts.some(Boolean)) throw new Error(failed[0] || 'no PDF could be fetched')

    // ETA's printouts are encrypted, so their pages cannot be copied
    // into a new PDF as they are (they came out blank). Each page is
    // drawn by pdf.js, which can read them, and put in as a picture at
    // print quality, at the page's own size.
    const pdfjs = await loadPdfJs()
    const out = await PDFDocument.create()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    for (const [i, bytes] of parts.entries()) {
      if (!bytes) continue
      btn.textContent = `Building PDF… ${i + 1} of ${list.length}`
      notice(`Putting the invoices together: ${i + 1} of ${list.length}.`)
      let doc = null
      try {
        doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n)
          const size = page.getViewport({ scale: 1 })          // points
          const view = page.getViewport({ scale: PRINT_SCALE }) // pixels
          canvas.width = Math.ceil(view.width)
          canvas.height = Math.ceil(view.height)
          ctx.fillStyle = '#fff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          await page.render({ canvasContext: ctx, viewport: view }).promise
          const jpg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9))
          const img = await out.embedJpg(await jpg.arrayBuffer())
          out.addPage([size.width, size.height]).drawImage(img, { x: 0, y: 0, width: size.width, height: size.height })
          page.cleanup()
        }
      } catch (_) {
        failed.push(`${list[i].internal_id || list[i].uuid} (unreadable PDF)`)
      } finally {
        if (doc) doc.destroy()
      }
      parts[i] = null // let the memory go as it goes
    }
    canvas.width = canvas.height = 0
    if (!out.getPageCount()) throw new Error('none of the PDFs could be read')
    const blob = new Blob([await out.save()], { type: 'application/pdf' })
    const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Africa/Cairo' }).replace(/\//g, '-')
    // "Save as PDF" in the print dialog names the file after the page title.
    document.title = `ETA Invoices ${today} (${list.length - failed.length})`
    const url = URL.createObjectURL(blob)
    const ready = list.filter((r) => !failed.some((f) => f.startsWith(`${r.internal_id || r.uuid} (`)))
    window.IEnergyActivity?.log({
      page: 'ETA Invoices', action: 'print',
      item: `${ready.length} invoice${ready.length === 1 ? '' : 's'}: ${ready.map((r) => r.internal_id || r.uuid).join(', ')}`,
    })
    const frame = $('printFrame')
    frame.onload = () => {
      try {
        frame.contentWindow.focus()
        frame.contentWindow.print()
      } catch (_) {
        window.open(url, '_blank')
      }
      setTimeout(() => { URL.revokeObjectURL(url); document.title = PAGE_TITLE }, 120000)
    }
    frame.src = url
    const printed = list.length - failed.length
    notice(failed.length
      ? `${printed} invoice${printed === 1 ? '' : 's'} sent to print. Left out (${failed.length}): ${failed.slice(0, 10).join(', ')}${failed.length > 10 ? '…' : ''}`
      : `${printed} invoice${printed === 1 ? '' : 's'} sent to print as one PDF.`, failed.length ? 'error' : 'ok')
  } catch (err) {
    notice(`Could not print the invoices: ${err.message || err}`, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
}

async function getPdf(r, how, btn) {
  // A window opened now, while the click still counts, so a phone's
  // popup blocker lets it through; it gets the PDF when it arrives.
  const win = how === 'open' ? window.open('', '_blank') : null
  if (win) {
    const from = r.pdf_saved_at ? 'Opening the saved PDF from the server…' : 'Getting the PDF from the Tax Authority…'
    try { win.document.title = 'Loading PDF…'; win.document.body.innerHTML = `<p style="font:16px system-ui;padding:24px">${from}</p>` } catch (_) { /* cross-origin */ }
  }
  const label = btn.textContent
  btn.disabled = true
  btn.textContent = '…'
  notice('')
  try {
    fetchPdf.serverError = ''
    const blob = await fetchPdf(r)
    if (fetchPdf.serverError) notice(`The saved copy on the server could not be read (${fetchPdf.serverError}), so this one came from the Tax Authority.`, 'error')
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
    if (how === 'open') {
      if (win) win.location.href = url
      else window.open(url, '_blank')
    } else {
      const a = document.createElement('a')
      a.href = url
      a.download = pdfName(r)
      document.body.append(a)
      a.click()
      window.IEnergyActivity?.log({ page: 'ETA Invoices', action: 'save_pdf', item: `Invoice ${r.internal_id || r.uuid}` })
      a.remove()
    }
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000)
  } catch (err) {
    if (win) win.close()
    notice(`Could not get the PDF of ${r.internal_id || r.uuid}: ${err.message || err}`, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
}

/* Cairo wall-clock time as a plain Date, so Excel shows the same date
   and time the page does (Excel has no time zones). */
function cairoLocal(v) {
  if (!v) return null
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(v)).map((x) => [x.type, x.value]))
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second))
}

async function exportExcel() {
  const btn = $('exportBtn')
  const label = btn.textContent
  btn.disabled = true
  btn.textContent = 'Preparing…'
  try {
    const list = sorted(filtered())
    const module = await import('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/+esm')
    const ExcelJS = module.default ?? module
    const now = new Date()
    const book = new ExcelJS.Workbook()
    book.creator = 'IEnergy Portal'
    book.created = now
    const sheet = book.addWorksheet('ETA Invoices', {
      views: [{ state: 'frozen', ySplit: 5 }],
      pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    })
    sheet.addRow(['ETA Invoices']).font = { bold: true, size: 14, color: { argb: 'FF1E3A5F' } }
    sheet.addRow(['Documents', list.length]).getCell(1).font = { bold: true }
    sheet.addRow(['Generated', `${fmtDate(now)} ${fmtTime(now)}`]).getCell(1).font = { bold: true }
    sheet.addRow([])
    const cols = [
      ['No.', 6], ['Document ID', 30], ['Internal ID', 22], ['Date issued', 13], ['Time issued', 11],
      ['Date received', 13], ['Time received', 11], ['Type', 12],
      ...AMOUNTS.map((a) => [a.label, 16]),
      ['Supplier', 45], ['Supplier tax ID', 15], ['Status', 18], ['PDF saved', 11],
    ]
    const amountCols = AMOUNTS.map((_, i) => 9 + i)
    const afterAmounts = 9 + AMOUNTS.length
    const headerRow = sheet.rowCount + 1
    const rows = list.map((r, i) => {
      const di = cairoLocal(r.date_issued), dr = cairoLocal(r.date_received)
      return [i + 1, r.uuid, r.internal_id || '', di, di, dr, dr, r.type_name || '',
        ...AMOUNTS.map((a) => (r[a.key] == null ? null : Number(r[a.key]) || 0)),
        r.issuer_name || '', r.issuer_id || '', r.status_note || r.status || '', r.pdf_saved_at ? 'Yes' : 'No']
    })
    sheet.addTable({
      name: 'tblEtaInvoices',
      ref: `A${headerRow}`,
      headerRow: true,
      totalsRow: true,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: cols.map(([name], i) => (i === 0 ? { name, totalsRowLabel: 'Total' }
        : AMOUNTS.some((a) => a.label === name) ? { name, totalsRowFunction: 'sum', filterButton: true }
        : { name, filterButton: true })),
      rows: rows.length ? rows : [cols.map(() => null)],
    })
    cols.forEach(([, width], i) => { sheet.getColumn(i + 1).width = width })
    const fmt = { 4: 'dd/mm/yyyy', 5: 'hh:mm AM/PM', 6: 'dd/mm/yyyy', 7: 'hh:mm AM/PM' }
    for (const c of amountCols) fmt[c] = '#,##0.00'
    for (let r = headerRow + 1; r <= headerRow + Math.max(rows.length, 1) + 1; r++) {
      const row = sheet.getRow(r)
      for (const [c, f] of Object.entries(fmt)) row.getCell(+c).numFmt = f
      for (const c of [2, 3, afterAmounts + 1]) row.getCell(c).numFmt = '@'
      row.getCell(afterAmounts).alignment = { horizontal: 'right', readingOrder: 'rtl' }
    }
    const buf = await book.xlsx.writeBuffer()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    a.download = `ETA Invoices ${now.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' })}.xlsx`
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 60 * 1000)
  } catch (err) {
    notice(`Could not export: ${err.message || err}`, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
}

/* ------------------------------------------------------------------ */
function fillPageBar() {
  const me = IEnergyAuth.getProfile && IEnergyAuth.getProfile()
  if (!me) return
  const who = $('whoami')
  who.textContent = ''
  who.append(el('span', 'who-name', me.name || ''))
  const LABEL = { super_admin: 'Super admin', admin: 'Admin', finance: 'Finance', user: 'User', no_access: 'No access' }
  const badge = $('roleBadge')
  badge.textContent = (IEnergyAuth.roleName && IEnergyAuth.roleName(me)) || LABEL[me.trackerRole] || me.trackerRole || ''
  badge.className = 'role-badge' + (me.trackerRole === 'super_admin' ? ' is-super'
    : me.trackerRole === 'admin' ? ' is-admin' : me.trackerRole === 'finance' ? ' is-finance' : '')
  badge.hidden = false
  const slot = $('themeSlot')
  const toggle = document.querySelector('.theme-toggle')
  if (slot && toggle) slot.appendChild(toggle)
  const name = IEnergyAuth.pageName && IEnergyAuth.pageName('eta-invoices')
  if (name) document.querySelectorAll('[data-page-name]').forEach((n) => { n.textContent = name })
}

async function onAuthed() {
  fillPageBar()
  supabase = await IEnergyAuth.getClient()
  try {
    await load()
    fillFilters()
    showSyncInfo()
    draw()
  } catch (err) {
    $('syncInfo').textContent = ''
    notice(`Could not load the invoices: ${err.message || err}`, 'error')
  }
  const redraw = () => { state.shown = PAGE_SIZE; draw() }
  for (const id of ['search', 'fStatus', 'fType', 'fFrom', 'fTo']) $(id).addEventListener('input', redraw)
  $('clearBtn').addEventListener('click', () => {
    for (const id of ['search', 'fStatus', 'fType', 'fFrom', 'fTo']) $(id).value = ''
    redraw()
  })
  $('moreBtn').addEventListener('click', () => { state.shown += PAGE_SIZE; draw() })
  $('syncBtn').addEventListener('click', syncLatest)
  // Amounts not read yet (new invoices, or a run that stopped): read
  // them now, without waiting for a button.
  if (state.rows.some((r) => !r.details_at)) catchUpDetails()
  $('exportBtn').addEventListener('click', exportExcel)
  $('printBtn').addEventListener('click', printInvoices)
  $('saveAllBtn').addEventListener('click', (e) => saveAll(e.currentTarget))
  document.querySelectorAll('th.sortable').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.sort
    state.sort = state.sort.key === key ? { key, dir: -state.sort.dir } : { key, dir: key === 'issuer_name' || key === 'internal_id' || key === 'type_name' || key === 'status' || key === 'pdf_saved_at' ? 1 : -1 }
    draw()
  }))
}

const out = $('logoutBtn')
out.addEventListener('click', () => {
  out.disabled = true
  out.textContent = 'Signing out…'
  IEnergyAuth.signOutAndLeave('../index.html')
})
IEnergyAuth.ensureAuth({ allowedRoles: ['finance'], page: 'eta-invoices', homeHref: '../index.html', onAuthed })

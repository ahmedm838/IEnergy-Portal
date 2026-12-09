/* ETA Invoices
   - Every e-invoice the Egyptian Tax Authority holds for the company,
     from the eta_invoices table (loaded once from the portal export,
     then kept current by the Get latest invoices button).
   - Get latest invoices calls the eta-invoices edge function, which signs
     in to the ETA API with the company's ERP credentials (Supabase
     secrets) and adds whatever was submitted since the last sync.
   - PDF opens ETA's own printout of the invoice; Save downloads it. The
     edge function fetches it from ETA at that moment; nothing is kept.
   - Open to whoever Settings > Page access lets in (finance to start
     with, and super admins). Row level security says the same.
*/

const $ = (id) => document.getElementById(id)
const PAGE_SIZE = 100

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
      .select('uuid, internal_id, type_name, type_version, date_issued, date_received, issuer_id, issuer_name, receiver_id, receiver_name, total, status, status_note, direction')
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
    if (key === 'total') { x = Number(x) || 0; y = Number(y) || 0 }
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
  stat('Latest received', latest ? fmtDate(latest) : '—', latest ? fmtTime(latest) : '')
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
  const open = el('button', 'btn', 'Open')
  open.type = 'button'
  open.title = 'Open ETA\'s PDF of this document'
  open.addEventListener('click', () => getPdf(r, 'open', open))
  const save = el('button', 'btn', 'Save')
  save.type = 'button'
  save.title = 'Download the PDF'
  save.addEventListener('click', () => getPdf(r, 'save', save))
  box.append(open, save)
  td.append(box)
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
    tr.append(rec, iss, sup, iid, el('td', null, r.type_name || ''), el('td', 'num', money.format(Number(r.total) || 0)), statusCell(r), pdfCell(r))
    body.append(tr)
  })
  if (!page.length) {
    const tr = el('tr'); const td = el('td', 'eta-empty', state.rows.length ? 'No documents match.' : 'No documents yet. Press Get latest invoices.')
    td.colSpan = 9; tr.append(td); body.append(tr)
  }
  const foot = $('foot')
  foot.innerHTML = ''
  if (list.length) {
    const tr = el('tr')
    const label = el('td', null, `${list.length.toLocaleString('en-US')} documents`); label.colSpan = 6
    const tot = el('td', 'num', money.format(list.reduce((s, r) => s + (Number(r.total) || 0), 0)))
    const note = el('td', null, 'all statuses'); note.colSpan = 2
    tr.append(label, tot, note)
    foot.append(tr)
  }
  const more = $('moreBtn')
  more.hidden = list.length <= state.shown
  more.textContent = `Show more (${(list.length - state.shown).toLocaleString('en-US')} left)`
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
    const what = added || updated
      ? `${added} new document${added === 1 ? '' : 's'} added${updated ? `, ${updated} status change${updated === 1 ? '' : 's'} updated` : ''}.`
      : 'No new documents. Everything is up to date.'
    notice(`${what} Checked ETA submissions from ${fmtDate(from)}.`, 'ok')
  } catch (err) {
    notice(`Could not get the latest invoices: ${err.message || err}`, 'error')
  } finally {
    btn.disabled = false
    btn.textContent = label
  }
}

function pdfName(r) {
  const clean = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  const parts = [clean(r.issuer_name), clean(r.internal_id), fmtDate(r.date_issued).replace(/\//g, '-')].filter(Boolean)
  return (parts.join(' - ') || r.uuid) + '.pdf'
}

async function getPdf(r, how, btn) {
  // A window opened now, while the click still counts, so a phone's
  // popup blocker lets it through; it gets the PDF when it arrives.
  const win = how === 'open' ? window.open('', '_blank') : null
  if (win) {
    try { win.document.title = 'Loading PDF…'; win.document.body.innerHTML = '<p style="font:16px system-ui;padding:24px">Getting the PDF from the Tax Authority…</p>' } catch (_) { /* cross-origin */ }
  }
  const label = btn.textContent
  btn.disabled = true
  btn.textContent = '…'
  notice('')
  try {
    // Fetched directly rather than through functions.invoke: the client
    // library reads any reply that is not JSON or octet-stream as text,
    // which mangles a PDF's bytes (viewers then call it password protected).
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) throw new Error('Your session has expired. Sign in again.')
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
    const blob = await res.blob()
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
      ['Date received', 13], ['Time received', 11], ['Type', 12], ['Total (EGP)', 16],
      ['Supplier', 45], ['Supplier tax ID', 15], ['Status', 18],
    ]
    const headerRow = sheet.rowCount + 1
    const rows = list.map((r, i) => {
      const di = cairoLocal(r.date_issued), dr = cairoLocal(r.date_received)
      return [i + 1, r.uuid, r.internal_id || '', di, di, dr, dr, r.type_name || '',
        Number(r.total) || 0, r.issuer_name || '', r.issuer_id || '', r.status_note || r.status || '']
    })
    sheet.addTable({
      name: 'tblEtaInvoices',
      ref: `A${headerRow}`,
      headerRow: true,
      totalsRow: true,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: cols.map(([name], i) => (i === 0 ? { name, totalsRowLabel: 'Total' }
        : name === 'Total (EGP)' ? { name, totalsRowFunction: 'sum', filterButton: true }
        : { name, filterButton: true })),
      rows: rows.length ? rows : [cols.map(() => null)],
    })
    cols.forEach(([, width], i) => { sheet.getColumn(i + 1).width = width })
    const fmt = { 4: 'dd/mm/yyyy', 5: 'hh:mm AM/PM', 6: 'dd/mm/yyyy', 7: 'hh:mm AM/PM', 9: '#,##0.00' }
    for (let r = headerRow + 1; r <= headerRow + Math.max(rows.length, 1) + 1; r++) {
      const row = sheet.getRow(r)
      for (const [c, f] of Object.entries(fmt)) row.getCell(+c).numFmt = f
      for (const c of [2, 3, 11]) row.getCell(c).numFmt = '@'
      row.getCell(10).alignment = { horizontal: 'right', readingOrder: 'rtl' }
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
  $('exportBtn').addEventListener('click', exportExcel)
  document.querySelectorAll('th.sortable').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.sort
    state.sort = state.sort.key === key ? { key, dir: -state.sort.dir } : { key, dir: key === 'issuer_name' || key === 'internal_id' || key === 'type_name' || key === 'status' ? 1 : -1 }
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

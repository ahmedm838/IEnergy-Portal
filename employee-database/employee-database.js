/* Employee Database
   - Real Supabase sign-in: the account is the Attendance Tracker one, and
     row level security decides what it may read and write. The portal's
     other pages use a password held in their own source, which would be
     meaningless on a page that edits the table controlling access.
   - Add and edit the full personnel record.
   - Birth date, gender, governorate, insurance title and file status come
     from the database view rather than being recomputed here, so this page
     and the reports cannot disagree about them.
*/
import { createClient } from '../vendor/supabase-js-2.45.4.js'
import { buildEmployeeWorkbook } from './export-workbook.mjs?v=2'

const SUPABASE_URL = 'https://ednaedkurjsgvjrvayys.supabase.co'
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVkbmFlZGt1cmpzZ3ZqcnZheXlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE5ODIzNzYsImV4cCI6MjEwNzU1ODM3Nn0.VvBg4YtwZsjmgmTxbf3vin3Oq_WyNTeioz6m-FRQLzA'

/* The tracker is on this same origin, so it shares this storage and
   therefore this session: signing in here signs you into the tracker too,
   and its ten minute idle timeout ends both. That is deliberate -- one
   account, one session, one place to revoke it. */
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
})

const $ = (id) => document.getElementById(id)
const MIN_CODE = 100000

let me = null
let lookups = {}
let current = null
let searchTimer = null
let searchSeq = 0

/* ------------------------------------------------------------------ */
/* Shared shapes                                                       */
/* ------------------------------------------------------------------ */

const mobileDigits = (v) => String(v ?? '').replace(/\D/g, '').slice(0, 11)
function formatMobile(v) {
  const d = mobileDigits(v)
  if (d.length <= 3) return d
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`
}
const validMobile = (v) => /^0\d{2}-\d{4}-\d{4}$/.test(String(v ?? ''))
const filterValue = (q) => String(q).replace(/[\\"*%]/g, ' ').replace(/\s+/g, ' ').trim()

/* Wages are whole pounds. The column is numeric(10,2) because that is
   what money columns usually are, but a piastre in an insurance wage is
   always a typo, so nothing here offers a decimal point. */
/* The allowed band for each wage comes from the tracker's Settings page
   (app_settings si_wage_min/max and si_gross_wage_min/max), read by
   loadWageLimits() each time the lists load. These are only the fallback
   until then. The database checks the same band when a wage is saved. */
const WAGE_LIMITS = { si_basic_wage: [5500, 16700], si_gross_wage: [7100, 71000] }
const WAGE_SETTING_KEYS = {
  si_basic_wage: ['si_wage_min', 'si_wage_max'],
  si_gross_wage: ['si_gross_wage_min', 'si_gross_wage_max'],
}
const moneyRange = ([low, high]) => `${low.toLocaleString('en-US')} to ${high.toLocaleString('en-US')}`

const onlyDigits = (v, max) => String(v ?? '').replace(/\D/g, '').slice(0, max)
/**
 * Digits as they are typed, grouped: 55000 reads as 55,000.
 *
 * Anything after a decimal point is dropped rather than run together with
 * the pounds, so a pasted 5500.75 becomes 5,500 and not 550,075.
 */
function formatMoney(v) {
  const d = onlyDigits(String(v ?? '').split('.')[0], 9).replace(/^0+(?=\d)/, '')
  return d ? Number(d).toLocaleString('en-US') : ''
}

/* Dates are written the way the forms they are copied onto write them --
   15-Jan-2026 -- because a date input shows whatever the browser's locale
   decides, and 03-04-2026 means two different days on two machines. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 2026-01-15 -> 15-Jan-2026. Empty string for anything that is not a date. */
function isoToDMY(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? '').trim())
  if (!m) return ''
  const month = Number(m[2])
  if (month < 1 || month > 12) return ''
  return `${m[3]}-${MONTHS[month - 1]}-${m[1]}`
}

/**
 * What somebody typed into a date box, as YYYY-MM-DD.
 *
 * Accepts the form it is shown in and the forms people paste: 15-Jan-2026,
 * 15 jan 2026, 15/01/2026, 15-01-2026 and 2026-01-15. Returns null when it
 * is not a real day, so 31-Feb is refused rather than silently rolled into
 * March the way the Date constructor would.
 */
function parseDateInput(text) {
  const value = String(text ?? '').trim()
  if (!value) return ''
  let y, mo, d
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value)
  if (m) { [, y, mo, d] = m }
  if (!m && (m = /^(\d{1,2})[-/ ]([A-Za-z]{3,})[-/ ](\d{4})$/.exec(value))) {
    const i = MONTHS.findIndex((name) => name.toLowerCase() === m[2].slice(0, 3).toLowerCase())
    if (i < 0) return null
    ;[, d, , y] = m
    mo = i + 1
  }
  if (!m && (m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value))) { [, d, mo, y] = m }
  if (!m) return null
  y = Number(y); mo = Number(mo); d = Number(d)
  const when = new Date(Date.UTC(y, mo - 1, d))
  if (when.getUTCFullYear() !== y || when.getUTCMonth() !== mo - 1 || when.getUTCDate() !== d) return null
  return when.toISOString().slice(0, 10)
}

/* The ID card's issue date is a month and a year -- the card prints no
   day -- written mm/yy as on the card. It is stored as the first of that
   month so the column stays a real date the hiring contract can read. */

/** 2019-03-01 -> 03/19. Empty string for anything that is not a date. */
function isoToMY(iso) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(iso ?? '').slice(0, 10))
  return m ? `${m[2]}/${m[1].slice(2)}` : ''
}

/**
 * What somebody typed into a month box, as YYYY-MM-01.
 *
 * Takes mm/yy, and mm/yyyy for anyone who writes the whole year. A two
 * digit year is this century unless that would be a future year, so 98
 * is 1998 and 19 is 2019. Empty gives ''; anything that is not a real
 * month gives null.
 */
function parseMonthYear(text, today = new Date()) {
  const value = String(text ?? '').trim()
  if (!value) return ''
  const m = /^(\d{1,2})\s*[-/.]\s*(\d{2}|\d{4})$/.exec(value)
  if (!m) return null
  const month = Number(m[1])
  if (month < 1 || month > 12) return null
  let year = Number(m[2])
  if (m[2].length === 2) year += year <= today.getFullYear() % 100 ? 2000 : 1900
  return `${year}-${String(month).padStart(2, '0')}-01`
}

/**
 * A month box as it is typed: digits and one slash only, and the slash
 * put in after two digits -- 0319 -> 03/19. A slash typed after a single
 * digit is kept (3/19), and so is a four-digit year (03/2019).
 */
function formatMonthYear(v) {
  const s = String(v ?? '').replace(/[^\d/]/g, '')
  const slash = s.indexOf('/')
  if (slash >= 0) {
    return `${s.slice(0, slash).slice(0, 2)}/${s.slice(slash + 1).replace(/\//g, '').slice(0, 4)}`
  }
  return s.length > 2 ? `${s.slice(0, 2)}/${s.slice(2, 6)}` : s
}

/* ------------------------------------------------------------------ */
/* The record, described once and rendered from the description        */
/* ------------------------------------------------------------------ */

/**
 * What the monthly report pays this employee.
 *
 * These lost their editor when the tracker Employees page stopped
 * editing, so they live here now with the rest of the record. All five
 * start on for a new employee and HR turns off the ones that do not
 * apply, matching the column defaults in the database.
 */
const PAYROLL = [
  ['has_meal', 'Meal'],
  ['has_allowance', 'Allowance'],
  ['has_overtime', 'Overtime'],
  ['has_incentive', 'Incentive'],
  ['has_deductions', 'Deductions'],
]

const DOCUMENTS = [
  ['doc_graduation_certificate', 'Graduation certificate'],
  ['doc_military_certificate', 'Military service'],
  ['doc_birth_certificate', 'Birth certificate'],
  ['doc_criminal_clearance', 'Criminal clearance'],
  ['doc_id_copy', 'ID (copy)'],
  ['doc_personal_photos', '6 personal photos'],
  ['doc_medical_form_111', 'Medical form No. 111'],
  ['doc_si_record_copy', 'SI record (copy)'],
  ['doc_si_form_1', 'SI form 1 (copy)'],
  ['doc_contract', 'Contract'],
]

const GROUPS = [
  {
    id: 'identity',
    title: 'Identity',
    // One row of six. The three ID boxes hold short fixed shapes -- 14
    // digits, mm/yy, a date -- so they are narrower and the names wider.
    layout: 'identity',
    fields: [
      { key: 'code', label: 'Code', type: 'digits', maxLength: 6, placeholder: 'enter 6 numbers' },
      { key: 'name', label: 'Name (English)', type: 'text', placeholder: '3 English names only' },
      { key: 'arabic_name', label: 'Arabic name as in ID', type: 'text', dir: 'rtl', placeholder: 'As in ID arabic only' },
      { key: 'national_id', label: 'ID No.', type: 'digits', maxLength: 14, placeholder: '14 numbers' },
      // Required, like everything not in OPTIONAL. The hiring contract
      // prints it after "صادرة بتاريخ".
      { key: 'id_issue_date', label: 'ID issue date', type: 'monthyear', placeholder: 'mm/yy' },
      { key: 'id_expiry_date', label: 'ID expiry date', type: 'date' },
    ],
  },
  {
    id: 'employment',
    title: 'Employment',
    // Six, and two rows of six: title, level, department, sector, site
    // and weekend fill the first row exactly, and the second is bus
    // route, the two dates, the two leave balances and the status.
    columns: 6,
    fields: [
      // One column now, not two. It held the extra width to make the old
      // row of five come out even; the level is the sixth field, so it
      // no longer needs to.
      { key: 'title', label: 'Job title', type: 'text', placeholder: 'English only' },
      /* The job grade, L1 to L7.

         Required like everything else here -- it is not in OPTIONAL --
         and it is not only a label: a read-only user sees the people
         below their level in their own department, so an employee with
         no level set is visible to admins and to themself alone. */
      { key: 'level_id', label: 'Level', type: 'select', source: 'levels' },
      { key: 'department_id', label: 'Department', type: 'select', source: 'departments' },
      /* Read out, never filled in.

         An employee has no sector of their own: the sector belongs to
         the department, so this follows whatever department is chosen
         beside it and changes with it. Nothing is written back -- the
         employees row has no sector column, and adding one would be a
         second place for the same fact to live and go stale. derived
         keeps it out of WRITABLE, out of the required check and out of
         validation; it is a label, not a field.

         It sits directly after the department it is read from, so the
         box that changes is next to the one that changes it. */
      {
        key: 'sector',
        label: 'Sector',
        type: 'output',
        derived: true,
        from: (employee) => sectorOf(employee?.department_id),
      },
      { key: 'site_id', label: 'Site', type: 'select', source: 'sites' },
      { key: 'weekend', label: 'Weekend', type: 'select', options: [['fri_sat', 'Friday + Saturday'], ['fri', 'Friday only']] },
      { key: 'bus_route_id', label: 'Bus route', type: 'select', source: 'busRoutes', noBlank: true },
      { key: 'hired_on', label: 'Hiring date', type: 'date' },
      { key: 'renewals', label: 'Renewals', type: 'number', min: 0, max: 50, step: 1 },
      // Were a section of their own. They belong to the employment terms
      // as much as the weekend does, and on their own they made a band
      // two fields wide across the whole form.
      { key: 'annual_leave_balance', label: 'Annual leave (days)', type: 'number' },
      { key: 'unplanned_leave_balance', label: 'Un-planned leave (days)', type: 'number' },
      // Last in the row, on the right. Status is the field people read
      // off a record rather than fill in while creating one, and it is
      // the one that changes on its own afterwards.
      //
      // noBlank for the same reason the bus route carries it: every
      // employee is in one of these five states, so a blank would be a
      // sixth that means nothing. Nobody currently holds a null status,
      // and the first option is On Board -- the same value a new
      // employee already defaults to -- so nothing is reassigned by
      // this.
      { key: 'status_id', label: 'Status', type: 'select', source: 'statuses', noBlank: true },
    ],
  },
  {
    id: 'social_insurance',
    title: 'Social insurance',
    fields: [
      { key: 'si_no', label: 'S.I. No.', type: 'text' },
      { key: 'si_date', label: 'S.I. date', type: 'date' },
      { key: 'si_code', label: 'S.I. code', type: 'sicode' },
      { key: 'si_basic_wage', label: 'S.I. basic wage', type: 'money', placeholder: moneyRange(WAGE_LIMITS.si_basic_wage) },
      { key: 'si_gross_wage', label: 'S.I. gross wage', type: 'money', placeholder: moneyRange(WAGE_LIMITS.si_gross_wage) },
    ],
  },
  {
    id: 'contact',
    title: 'Contact',
    /* One row: the employee's own lines, then the secondary contact --
       who, what they are to the employee, their job, their number. The
       social status declaration fills its references table from these.
       Weighted columns (CSS, data-layout='contact'), not equal ones: an
       email needs more room than a relationship. */
    layout: 'contact',
    fields: [
      { key: 'email', label: 'Email', type: 'text' },
      { key: 'company_mobile', label: 'Company mobile', type: 'mobile' },
      { key: 'personal_mobile', label: 'Personal mobile', type: 'mobile' },
      // The column keeps its old name; it now holds the name alone. The
      // "(relationship)" that used to follow it has a field of its own.
      { key: 'secondary_mobile_name', label: 'Secondary contact name', type: 'text',
        dir: 'rtl', placeholder: 'Arabic only' },
      { key: 'secondary_contact_relation', label: 'Secondary contact relationship', type: 'text',
        dir: 'rtl', placeholder: 'e.g. الاخ' },
      { key: 'secondary_contact_title', label: 'Secondary contact title', type: 'text', dir: 'rtl' },
      { key: 'secondary_mobile', label: 'Secondary contact mobile', type: 'mobile' },
      { key: 'office_number', label: 'Office number', type: 'text' },
    ],
  },
  {
    id: 'personal',
    title: 'Personal',
    // One row of six, the address on its own row below. Pinned to six
    // because auto-fit at 200px gives only five at laptop width.
    columns: 6,
    fields: [
      /* Fixed at Exempted, and disabled, when the ID says female: see
         syncMilitary. */
      { key: 'military_service', label: 'Military service', type: 'select', options: [['Served', 'Served'], ['Served-Reserve Forces', 'Served-Reserve Forces'], ['Postponed', 'Postponed'], ['Exempted', 'Exempted']] },
      /* When the reserve service or the postponement runs out. Needed
         only for Served-Reserve Forces and Postponed; blank and disabled
         otherwise -- plain Served does not expire. In
         OPTIONAL so the general required check leaves it alone --
         validate() has its own rule for it. */
      { key: 'military_service_expiry', label: 'Military service expiry', type: 'date' },
      { key: 'marital_status', label: 'Marital status', type: 'select', options: [['Single', 'Single'], ['Married', 'Married'], ['Divorced', 'Divorced']] },
      { key: 'religion', label: 'Religion', type: 'select', options: [['Muslim', 'Muslim'], ['Christian', 'Christian']] },
      { key: 'qualification_degree_id', label: 'Qualification degree', type: 'select', source: 'degrees' },
      { key: 'education_field', label: 'Education field', type: 'text',
        dir: 'rtl', placeholder: 'Arabic only' },
      // On a row of its own: an address is long, and it is read whole.
      // In Arabic, as the hiring contract that prints it is written.
      { key: 'address', label: 'Address', type: 'text', full: true,
        dir: 'rtl', placeholder: 'Arabic — as it should read in the contract' },
    ],
  },
  {
    id: 'leaving',
    title: 'Leaving',
    columns: 4,
    fields: [
      { key: 'notice_date', label: 'Notice date', type: 'date' },
      { key: 'resignation_date', label: 'Resignation date', type: 'date' },
      { key: 'resignation_reason', label: 'Resignation reason', type: 'text', half: true },
    ],
  },
]

/**
 * Which fields have to be filled in.

 * Settings > Employees Database > Employee statuses decides it: each
 * status ticks the sections of this record that are mandatory for an
 * employee holding it. Every field in a ticked section is required,
 * except the few below that are issued rather than collected (not
 * everybody gets a company line, an email or an office number) and the
 * military expiry, which has its own rule in validate(). A section that
 * is not ticked asks for nothing.
 *
 * Payroll ticked means at least one of its switches is on; Personnel file
 * ticked means every document that applies is uploaded.
 */
const ALWAYS_OPTIONAL = new Set([
  'email', 'office_number', 'company_mobile',
  // Required only for Served-Reserve Forces and Postponed; validate()
  // and syncMilitary() handle it.
  'military_service_expiry',
])

/** Military service values that carry an expiry date. */
const MILITARY_WITH_EXPIRY = ['Served-Reserve Forces', 'Postponed']

/** Until a status has its own ticks: what was required before them. */
const DEFAULT_SECTIONS = ['identity', 'employment', 'contact', 'personal']

const SECTION_TITLES = {
  identity: 'Identity', employment: 'Employment', social_insurance: 'Social insurance',
  contact: 'Contact', personal: 'Personal', leaving: 'Leaving',
  payroll: 'Payroll', personnel_file: 'Personnel file',
}

/** The sections a status makes mandatory. */
function sectionsFor(statusId) {
  const list = lookups.statusSections?.[statusId]
  return new Set(Array.isArray(list) ? list : DEFAULT_SECTIONS)
}

/** The status chosen on the form, or the record's own. */
function formStatusId() {
  const box = $('f_status_id')
  const raw = box ? box.value : current?.status_id
  return raw === '' || raw == null ? null : Number(raw)
}

const SECTION_OF = Object.fromEntries(
  GROUPS.flatMap((g) => g.fields.map((f) => [f.key, g.id])),
)

function isRequired(key, statusId = formStatusId()) {
  if (ALWAYS_OPTIONAL.has(key)) return false
  const section = SECTION_OF[key]
  return !!section && sectionsFor(statusId).has(section)
}

/** Stars and legends follow the status chosen on the form. */
function syncRequiredMarks() {
  const form = $('employeeForm')
  if (!form) return
  form.querySelectorAll('.db-label[data-key]').forEach((label) => {
    if (label.dataset.key === 'military_service_expiry') return   // syncMilitary owns it
    label.textContent = label.dataset.label + (isRequired(label.dataset.key) ? ' *' : '')
  })
  const sections = sectionsFor(formStatusId())
  form.querySelectorAll('legend[data-section]').forEach((legend) => {
    const on = sections.has(legend.dataset.section)
    legend.textContent = legend.dataset.title + (on ? ' *' : '')
    legend.title = on ? 'Mandatory for this status (Settings > Employees Database)' : ''
  })
}

/**
 * Every field that stands for a column, in form order.
 *
 * Derived fields are read off other columns and shown, never stored, so
 * they are not written, not required and not validated. This is the list
 * for all three of those; the form itself is built from GROUPS, which
 * holds them as well.
 */
const EDITABLE = GROUPS.flatMap((g) => g.fields).filter((f) => !f.derived)

/** Columns this page writes. Everything else on the row it leaves alone. */
const WRITABLE = [
  ...EDITABLE.map((f) => f.key),
  ...DOCUMENTS.map(([key]) => key),
  ...PAYROLL.map(([key]) => key),
]

/* ------------------------------------------------------------------ */
/* Access                                                              */
/* ------------------------------------------------------------------ */

/**
 * Show the gate panel with something that explains itself.
 *
 * There is no sign-in on this page any more -- the portal has the only
 * one -- so everything that lands here is either "not signed in" or "not
 * allowed", and both have somewhere to go rather than a dead end.
 */
function showGate(message, error) {
  const note = $('gateMessage')
  if (note) note.textContent = message || ''
  const el = $('authError')
  if (el) {
    el.textContent = error || ''
    el.hidden = !error
  }
  $('gate').hidden = false
  $('app').hidden = true
}

function showAuthError(message) {
  // Anything that fails after the gate is hidden would otherwise write its
  // message into an element nobody can see, which is exactly what "I
  // opened it and nothing happened" looks like from the outside.
  showGate('Something went wrong opening this page.', message)
}

$('signOutBtn').addEventListener('click', async () => {
  // Same reasoning as the tracker: ask the server to revoke, but never
  // depend on it. What keeps someone signed in is the stored token.
  try {
    const { error } = await supabase.auth.signOut()
    if (error) throw error
  } catch {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }
  // One session for the whole site, so this ends all of it: the portal
  // and the tracker go with it. The portal is where signing back in
  // happens, so that is where this lands.
  location.replace('../index.html')
})

/* ------------------------------------------------------------------ */
/* Loading                                                             */
/* ------------------------------------------------------------------ */

/* Reference lists change only when someone edits Settings, yet were
   fetched -- eight requests -- every time this page opened. They are kept
   for a quarter of an hour in this tab; the tracker's Settings page
   drops the copy when it changes one of them. */
const LOOKUPS_KEY = 'ienergy-lookups:employee-database:v2'
const LOOKUPS_MS = 15 * 60 * 1000

/* The S.I. wage bands from Settings. Not part of the cached lists: a
   band changed on the Settings page should apply on the next open. */
async function loadWageLimits() {
  const keys = Object.values(WAGE_SETTING_KEYS).flat()
  const { data, error } = await supabase.from('app_settings').select('key, value').in('key', keys)
  if (error) return
  const map = Object.fromEntries((data ?? []).map((r) => [r.key, Number(r.value)]))
  for (const [field, [minKey, maxKey]] of Object.entries(WAGE_SETTING_KEYS)) {
    const low = map[minKey]
    const high = map[maxKey]
    if (Number.isFinite(low) && Number.isFinite(high) && low > 0 && high > low) {
      WAGE_LIMITS[field] = [low, high]
    }
    const def = EDITABLE.find((f) => f.key === field)
    if (def) def.placeholder = moneyRange(WAGE_LIMITS[field])
    // A form already on screen gets the new hint too.
    document.querySelectorAll(`input[data-key="${field}"]`).forEach((el) => {
      if (el.tagName === 'INPUT') el.placeholder = moneyRange(WAGE_LIMITS[field])
    })
  }
}

async function loadLookups() {
  let cached = null
  loadWageLimits().catch(() => {})
  try {
    const hit = JSON.parse(sessionStorage.getItem(LOOKUPS_KEY))
    if (hit && Date.now() - hit.at < LOOKUPS_MS) cached = hit.results
  } catch { /* no storage: fetch */ }
  const q = (table, select, order) => supabase.from(table).select(select).order(order)
  const results = cached ?? await Promise.all([
    q('sites', 'id, name', 'sort_order'),
    // sector_id rides along for the Sector box, which reads the sector
    // off the chosen department rather than off the employee.
    q('departments', 'id, name, sector_id', 'sort_order'),
    q('sectors', 'id, name', 'sort_order'),
    // * rather than naming mandatory_sections: the page still opens if that
    // database update is not installed yet.
    q('employee_statuses', '*', 'sort_order'),
    q('qualification_degrees', 'id, name_en, name_ar', 'sort_order'),
    q('bus_routes', 'id, name', 'sort_order'),
    // Loaded here, with everything else that needs a session. It used to
    // sit in a block that ran once when the page opened -- before anyone
    // had signed in -- so in the normal flow of arriving signed out and
    // signing in, the governorate names were never fetched at all and
    // every ID resolved to "code not listed".
    q('governorates', 'code, name_ar', 'code'),
    q('employee_levels', 'id, code, name', 'sort_order'),
  ])
  if (!cached && results.every((r) => !r.error)) {
    try {
      sessionStorage.setItem(LOOKUPS_KEY, JSON.stringify({
        at: Date.now(), results: results.map((r) => ({ data: r.data })),
      }))
    } catch { /* full or private: next load fetches again */ }
  }
  const [sites, departments, sectors, statuses, degrees, busRoutes, govs, levels] = results
  const rows = (r) => (r.error ? [] : r.data ?? [])
  lookups = {
    ...lookups,
    sites: rows(sites).map((r) => [r.id, r.name]),
    departments: rows(departments).map((r) => [r.id, r.name]),
    // department id -> sector name, which is what the Sector box shows.
    // Built once here rather than joined again on every render.
    departmentSector: (() => {
      const byId = new Map(rows(sectors).map((s) => [s.id, s.name]))
      return Object.fromEntries(
        rows(departments).map((d) => [d.id, byId.get(d.sector_id) ?? null]),
      )
    })(),
    statuses: rows(statuses).map((r) => [r.id, r.name]),
    // status id -> the sections of the record it makes mandatory
    statusSections: Object.fromEntries(
      rows(statuses).map((r) => [r.id, Array.isArray(r.mandatory_sections) ? r.mandatory_sections : null]),
    ),
    degrees: rows(degrees).map((r) => [r.id, `${r.name_en} — ${r.name_ar}`]),
    busRoutes: rows(busRoutes).map((r) => [r.id, r.name]),
    governorates: Object.fromEntries(rows(govs).map((r) => [Number(r.code), r.name_ar])),
    // "L4 — Manager": the grade on its own is not a job and the job on
    // its own is not a grade, and the sheet these came from pairs them.
    levels: rows(levels).map((r) => [r.id, `${r.code} — ${r.name}`]),
  }
}

/**
 * The same day n months from today, as YYYY-MM-DD.
 *
 * Clamped to the end of the target month, so asking for four months
 * from the 31st of October gives the 28th of February rather than
 * rolling into March.
 */
function monthsAhead(n) {
  const today = new Date()
  const y = today.getFullYear(), m = today.getMonth(), d = today.getDate()
  const lastOfTarget = new Date(Date.UTC(y, m + n + 1, 0)).getUTCDate()
  const when = new Date(Date.UTC(y, m + n, Math.min(d, lastOfTarget)))
  return when.toISOString().slice(0, 10)
}

/**
 * The sector a department belongs to, by department id.
 *
 * Blank when no department is chosen yet; a dash when the department is
 * one the lookup does not hold, which would mean the lists were fetched
 * before this record was loaded rather than that the sector is missing.
 */
function sectorOf(departmentId) {
  if (departmentId == null || departmentId === '') return ''
  return lookups.departmentSector?.[Number(departmentId)] ?? '—'
}

// Share filters between the summary counts and their employee lists.
function filterStatus(q, name) {
  const status = (lookups.statuses ?? []).find(([, label]) => label === name)
  if (!status) throw new Error(`Employee status unavailable: ${name}`)
  return q.eq('status_id', status[0])
}

const totalLists = {
  absent: {
    title: 'Absent',
    apply: (q) => filterStatus(q, 'Absent'),
  },
  suspended: {
    title: 'Suspended',
    apply: (q) => filterStatus(q, 'Suspended'),
  },
  onLeave: {
    title: 'On leave',
    apply: (q) => filterStatus(q, 'On Leave'),
  },
  uninsured: {
    title: 'Non-insured',
    apply: (q) => excludeConsultants(q.eq('is_active', true).is('si_date', null)),
  },
  contracts: {
    title: 'Contracts due/expired',
    apply: (q) => q.eq('is_active', true).not('contract_expiry', 'is', null).lte('contract_expiry', monthsAhead(4)),
    /* The date and the count both, not one or the other. The date is
       what you act on -- it goes in a letter and on a calendar -- and
       the count is what tells you how urgent it is without working it
       out from today's date for forty rows. */
    select: 'contract_expiry',
    /* A third entry on a column is a class, put on the heading and on
       every cell under it, so a column's width belongs to the column
       rather than to whichever position it happens to sit in. */
    columns: [
      ['Expiry date', (e) => isoToDMY(e.contract_expiry), 'col-date'],
      ['Days remaining', (e) => daysRemaining(e.contract_expiry), 'col-days'],
    ],
  },
  /* Expired, or expiring within three months. Active employees only, as
     with contracts: nobody chases a renewal for somebody who has left. */
  idExpiry: {
    title: 'ID expiry < 3 months',
    apply: (q) => q.eq('is_active', true).not('id_expiry_date', 'is', null).lte('id_expiry_date', monthsAhead(3)),
    select: 'id_expiry_date',
    columns: [
      ['Expiry date', (e) => isoToDMY(e.id_expiry_date), 'col-date'],
      ['Days remaining', (e) => daysRemaining(e.id_expiry_date), 'col-days'],
    ],
  },
  militaryExpiry: {
    title: 'Military service expiry < 3 months',
    apply: (q) => q.eq('is_active', true).in('military_service', MILITARY_WITH_EXPIRY)
      .not('military_service_expiry', 'is', null).lte('military_service_expiry', monthsAhead(3)),
    select: 'military_service, military_service_expiry',
    columns: [
      ['Military service', (e) => e.military_service],
      ['Expiry date', (e) => isoToDMY(e.military_service_expiry), 'col-date'],
      ['Days remaining', (e) => daysRemaining(e.military_service_expiry), 'col-days'],
    ],
  },
  /* Active, non-consultant employees only: a missing document is
     chased for staff still on board, not for somebody who left or a
     consultant (employee status "Consultant", as in the payroll sheet). */
  incomplete: {
    title: 'Non completed files',
    apply: (q) => excludeConsultants(q.eq('is_active', true).eq('file_complete', false)),
    /* The same array the record page and the export read, so a
       document named here is named identically everywhere else. */
    select: 'missing_documents',
    columns: [
      /* The count before the names. A column of document names is read
         one row at a time; a column of numbers is read down, which is
         how you spot the file that needs one more thing and the one
         nobody has started. */
      ['Count', (e) => String((e.missing_documents ?? []).length), 'col-count'],
      ['Missing documents', (e) => (e.missing_documents ?? []).join(', ') || '—'],
    ],
  },
}

/**
 * Whole days from today until that date, as something to read.
 *
 * Counted in UTC from midnight to midnight so the answer does not
 * change with the hour of the day: a contract expiring tomorrow reads
 * "1" at nine in the morning and at eleven at night, rather than
 * rounding down to today's date somewhere in between.
 *
 * Past dates say so in words. A bare "-12" in a column headed Days
 * remaining is the kind of thing somebody reads as twelve days left.
 */
function daysRemaining(iso, today = new Date()) {
  if (!iso) return '—'
  const target = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(target.getTime())) return '—'
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  const days = Math.round((target.getTime() - now) / 86400000)
  if (days === 0) return 'Expires today'
  if (days < 0) return `Expired ${-days} ${-days === 1 ? 'day' : 'days'} ago`
  return String(days)
}

/**
 * Leaves out consultants (employee status "Consultant", as in the
 * payroll sheet). Or-null so an employee with no status is still listed.
 */
function excludeConsultants(q) {
  const consultant = statusIdOf('Consultant')
  return consultant === undefined ? q : q.or(`status_id.is.null,status_id.neq.${consultant}`)
}

let totalListSequence = 0

async function showTotalList(key) {
  const list = totalLists[key]
  if (!list) return
  const sequence = ++totalListSequence
  const dialog = $('totalDialog')
  $('totalDialogTitle').textContent = list.title
  $('totalDialogStatus').textContent = 'Loading employees…'
  $('totalDialogTable').hidden = true
  $('totalDialogRows').replaceChildren()
  // Off while loading: there is nothing to print yet, and the rows
  // still on screen belong to the list that was open before this one.
  $('printTotalDialog').disabled = true

  /* Code and name on every list; a list that has more to say adds its
     own columns. Built here rather than written into the markup,
     because the header and the cells have to come from one place or a
     list gains a column and the heading above it stays wrong. */
  const columns = [
    ['Code', (e) => e.code, 'col-code'],
    ['Name', (e) => e.name, 'col-name'],
    ...(list.columns ?? []),
  ]
  const head = document.createElement('tr')
  for (const [label, , className] of columns) {
    const th = document.createElement('th')
    th.scope = 'col'
    th.textContent = label
    if (className) th.className = className
    head.appendChild(th)
  }
  $('totalDialogHead').replaceChildren(head)

  if (!dialog.open) dialog.showModal()
  try {
    // Fetch every page so large lists are not cut off by the API row limit.
    const employees = []
    const pageSize = 500
    // Only what this list shows. select is a string sent to the server
    // as-is: no comments in it, ever.
    const select = ['id, code, name', list.select].filter(Boolean).join(', ')
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await list.apply(
        supabase.from('employee_profiles').select(select),
      ).order('code').order('id').range(offset, offset + pageSize - 1)
      if (sequence !== totalListSequence || !dialog.open) return
      if (error) throw error
      employees.push(...(data ?? []))
      if (!data || data.length < pageSize) break
    }
    const rows = document.createDocumentFragment()
    for (const employee of employees) {
      const row = document.createElement('tr')
      for (const [, read, className] of columns) {
        const cell = document.createElement('td')
        const value = read(employee)
        cell.textContent = value == null || value === '' ? '—' : value
        if (className) cell.className = className
        row.appendChild(cell)
      }
      rows.appendChild(row)
    }
    $('totalDialogRows').replaceChildren(rows)
    $('totalDialogTable').hidden = employees.length === 0
    $('totalDialogStatus').textContent = employees.length
      ? `${employees.length} employee${employees.length === 1 ? '' : 's'}`
      : 'No matching employees.'
    // Nothing on screen, nothing to print.
    $('printTotalDialog').disabled = employees.length === 0
  } catch {
    if (sequence !== totalListSequence || !dialog.open) return
    $('totalDialogStatus').textContent = 'Could not load employees. Close this window and try again.'
    $('printTotalDialog').disabled = true
  }
}

/**
 * Print the list that is open.
 *
 * The table is copied out of the dialog into a plain element in the
 * body, and the print stylesheet shows that and nothing else. The
 * dialog itself is not printed: a modal <dialog> lives in the browser's
 * top layer, and browsers disagree about what the top layer does on
 * paper -- some print it over the page behind it, some leave it out and
 * print the page it was covering.
 *
 * A heading goes with it, because a sheet of codes and dates with no
 * title on it is no use an hour after it leaves the printer: which list
 * it is, how many rows, and when it was taken.
 */
function printTotalList() {
  const table = $('totalDialogTable')
  if (table.hidden) return

  const area = $('totalPrintArea')
  const heading = document.createElement('h1')
  heading.textContent = $('totalDialogTitle').textContent

  const caption = document.createElement('p')
  // The figures move. Say when these were true.
  caption.textContent = `${$('totalDialogStatus').textContent} · ${new Date().toLocaleString()}`

  // cloneNode, so printing never disturbs the table being looked at,
  // and hidden is dropped from the copy -- the original carries it as
  // the attribute that hides an empty list.
  const copy = table.cloneNode(true)
  copy.removeAttribute('hidden')
  copy.removeAttribute('id')

  area.replaceChildren(heading, caption, copy)

  /* The class is what tells the print stylesheet this is a list and not
     an employee record -- the page prints records too, and without it a
     list asked for while a record is open prints the record.

     It comes off on afterprint and nowhere else. Removing it straight
     after print() returns looks tidier and is wrong: print() blocks
     until the sheet is dealt with in some browsers and returns at once
     in others, and in the second kind the class would be gone before
     the page was rendered -- which prints the record, the bug this
     exists to prevent. If afterprint never fires, the class simply
     stays, and every rule that reads it is inside @media print, so
     nothing on screen changes. */
  document.body.classList.add('printing-list')
  window.print()
}

window.addEventListener('afterprint', () => {
  document.body.classList.remove('printing-list')
})

document.querySelectorAll('[data-total-list]').forEach((button) => {
  button.addEventListener('click', () => showTotalList(button.dataset.totalList))
})
$('closeTotalDialog').addEventListener('click', () => $('totalDialog').close())
$('printTotalDialog').addEventListener('click', printTotalList)
$('totalDialog').addEventListener('close', () => {
  totalListSequence++
  // The copy is a second set of every row on the page. Dropped when the
  // dialog closes rather than left to be replaced next time, so it is
  // not sitting in the document for the rest of the session.
  $('totalPrintArea').replaceChildren()
})

/* The ten tiles, from one request.

   Each tile used to be its own HEAD request with count=exact -- ten
   requests (and ten CORS preflights) every time the page opened and
   after every save, which made this page the largest single source of
   requests on the project. Now the few columns the tiles test are read
   once, for every employee, and counted here with the very same rules
   the lists use when a tile is opened (totalLists), so a tile and the
   list behind it cannot disagree. */
const TOTALS_SELECT = 'id, is_active, si_date, contract_expiry, id_expiry_date, military_service, military_service_expiry, file_complete, status_id'

function statusIdOf(name) {
  const status = (lookups.statuses ?? []).find(([, label]) => label === name)
  return status ? status[0] : undefined
}

async function loadTotals() {
  let rows = null
  try {
    rows = []
    const pageSize = 1000
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase.from('employee_profiles')
        .select(TOTALS_SELECT).order('id').range(offset, offset + pageSize - 1)
      if (error) throw error
      rows.push(...(data ?? []))
      if (!data || data.length < pageSize) break
    }
  } catch {
    rows = null
  }
  const count = (test) => (rows ? rows.filter(test).length : null)
  const byStatus = (name) => {
    const id = statusIdOf(name)
    // An unknown status is an unknown count, as before -- not zero.
    return id === undefined ? null : count((e) => String(e.status_id) === String(id))
  }
  const contractsBy = monthsAhead(4)
  const threeMonths = monthsAhead(3)
  const set = (id, value) => { $(id).textContent = value ?? '—' }
  set('totalListed', count(() => true))
  set('totalOnBoard', count((e) => e.is_active === true))
  const consultantId = statusIdOf('Consultant')
  const notConsultant = (e) => consultantId === undefined || String(e.status_id) !== String(consultantId)
  set('totalUninsured', count((e) => e.is_active === true && e.si_date == null && notConsultant(e)))
  set('totalContracts', count((e) => e.is_active === true && e.contract_expiry != null && e.contract_expiry <= contractsBy))
  set('totalIncomplete', count((e) => e.is_active === true && e.file_complete === false && notConsultant(e)))
  set('totalAbsent', byStatus('Absent'))
  set('totalSuspended', byStatus('Suspended'))
  set('totalOnLeave', byStatus('On Leave'))
  set('totalIdExpiry', count((e) => e.is_active === true && e.id_expiry_date != null && e.id_expiry_date <= threeMonths))
  set('totalMilitaryExpiry', count((e) => e.is_active === true && MILITARY_WITH_EXPIRY.includes(e.military_service)
    && e.military_service_expiry != null && e.military_service_expiry <= threeMonths))
}

/**
 * Name, code and title on one line, with the role beside it.
 *
 * The same shape as the portal home page's bar, because it is the same
 * bar: this page draws it from the same stylesheet, and two bars that
 * look alike should say the same things in the same order.
 */
function fillPageBar(who) {
  const line = $('whoami')
  const badge = $('roleBadge')
  if (!line || !badge) return

  line.textContent = ''
  const name = document.createElement('span')
  name.className = 'who-name'
  name.textContent = who.name ?? ''
  line.appendChild(name)


  // The role's name from Settings > Roles, kept by the portal in this tab.
  const key = who.custom_role || who.roleKey || who.role
  const named = cachedPageAccess()?.roleNames?.[key]
  badge.textContent = who.role === 'super_admin' ? 'Super admin' : named || (who.role === 'admin' ? 'Admin' : 'User')
  badge.className = `role-badge ${who.role === 'super_admin' ? 'is-super' : who.role === 'admin' ? 'is-admin' : ''}`
  badge.hidden = false
}


/* What the portal already knows.

   Opening this page from the main page is the ordinary case, and by
   then the portal has asked who you are and left the answer in
   sessionStorage -- same origin, same tab, no network. Reading it is
   the difference between the page appearing at once and showing
   "Checking your access" for as long as a round trip to Frankfurt
   takes. One sign-in, one session: a page inside it should not make a
   show of re-checking.

   A cache, not an authority. The real check still runs below and still
   corrects the page if the answer has moved on, and behind all of it
   row level security is what actually decides what can be read. */
const PORTAL_PROFILE_KEY = 'ienergy_portal_profile_v1'
const SESSION_KEY = 'sb-ednaedkurjsgvjrvayys-auth-token'

function storedSessionLooksValid() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return false
    const expiresAt = Number(JSON.parse(raw)?.expires_at)
    // No expiry recorded: let the server judge rather than throw away a
    // session that may well be good.
    if (!Number.isFinite(expiresAt)) return true
    return expiresAt * 1000 > Date.now()
  } catch (_) {
    return false
  }
}

/* This tab's copy, else the one auth.js shares between tabs -- believed
   only while the stored token is the same account's (see auth.js). */
function readShared(key) {
  try {
    const own = sessionStorage.getItem(key)
    if (own) return JSON.parse(own)
    const shared = JSON.parse(localStorage.getItem(key + ':shared'))
    const uid = JSON.parse(localStorage.getItem(SESSION_KEY))?.user?.id
    if (!shared || !uid || shared.uid !== uid) return null
    sessionStorage.setItem(key, JSON.stringify(shared.value))
    return shared.value
  } catch (_) {
    return null
  }
}

function writeShared(key, value) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
    const uid = JSON.parse(localStorage.getItem(SESSION_KEY))?.user?.id
    if (uid) localStorage.setItem(key + ':shared', JSON.stringify({ uid, value }))
  } catch (_) { /* private mode */ }
}

function cachedProfile() {
  try {
    const raw = readShared(PORTAL_PROFILE_KEY)
    // trackerRole is the one that says admin from super admin. The
    // portal collapses both into "admin" for its own purposes, which is
    // not the question this page asks.
    if (!raw || !raw.id || !raw.trackerRole) return null
    return { id: raw.id, code: raw.code, name: raw.name, title: raw.title, role: raw.trackerRole, roleKey: raw.roleKey || raw.trackerRole, confirmedAt: raw.confirmedAt }
  } catch (_) {
    return null
  }
}

const mayEdit = (role) => role === 'admin' || role === 'super_admin'

/* Who may open this page: Settings > Page access (the page_access table,
   kept in this tab by auth.js on the portal's pages), and where that has
   no answer, administrators as before. A super admin always may and
   no_access never. Opening the page is all this decides: what a role can
   read or change is still row level security's, and editing stays an
   administrator's (mayEdit). */
const PAGE = 'employee-database'
const PAGE_ACCESS_KEY = 'ienergy_page_access_v1'
// The same ten minutes as auth.js, whose shared copy this reads.
const PAGE_ACCESS_FRESH_MS = 10 * 60 * 1000
function cachedPageAccess() {
  try {
    const raw = readShared(PAGE_ACCESS_KEY)
    return raw && raw.map && raw.at ? raw : null
  } catch (_) {
    return null
  }
}
async function readPageAccess() {
  const cached = cachedPageAccess()
  if (cached && Date.now() - cached.at < PAGE_ACCESS_FRESH_MS) return cached
  const [{ data, error }, ordered] = await Promise.all([
    supabase.from('page_access').select('page, role, allowed'),
    supabase.from('page_order').select('page, position, name'),
  ])
  if (error) return cached
  const map = {}
  for (const row of data || []) (map[row.page] ||= {})[row.role] = !!row.allowed
  const order = {}, names = {}
  for (const row of (ordered.error ? [] : ordered.data) || []) {
    order[row.page] = row.position
    if (row.name && String(row.name).trim()) names[row.page] = String(row.name).trim()
  }
  const out = { map, order, names, roleNames: cached?.roleNames, at: Date.now() }
  writeShared(PAGE_ACCESS_KEY, out)
  return out
}
/* role is the base role; key is the role as Page access names it (a role
   made in Settings > Roles, else the base). */
function mayOpen(role, access, key = role) {
  if (role === 'super_admin') return true
  if (!role || role === 'no_access') return false
  const row = access?.map?.[PAGE]
  return row && typeof row[key] === 'boolean' ? row[key] : mayEdit(role)
}

/* The name a super admin gave this page in Settings > Page access. */
function applyPageName(access) {
  const name = access?.names?.[PAGE]
  if (!name) return
  document.querySelectorAll('h1').forEach((h) => {
    const own = h.dataset.ownName || h.textContent.trim()
    if (own === 'Employee Database') { h.dataset.ownName = own; h.textContent = name }
  })
  document.title = `iEnergy | ${name}`
}

/* Everything that happens once somebody is known to be allowed in.
   Pulled out of start() because it now runs from two places: once
   straight away from the cache, and once more if the confirmation
   disagrees about who you are. */
function openPage(who) {
  me = who
  fillPageBar(me)
  $('newBtn').hidden = false
  $('saveBtn').hidden = false

  $('gate').hidden = true
  $('app').hidden = false
  // The copyright year went with the footer it was written into. Left
  // here it would throw on a null element -- and it throws here, before
  // the theme switch is moved into the page bar below, so the page would
  // open without one.

  // Bring the theme switch into the page bar now that the bar is on
  // screen. It is left floating at the top right until then, so the
  // sign-in screen still has one -- a slot inside the hidden app would
  // have swallowed it.
  const slot = $('themeSlot')
  const toggle = document.querySelector('.theme-toggle')
  if (slot && toggle) slot.appendChild(toggle)
}
async function start() {
  /* Decide from what is on this machine first.

     Three states, and only one of them is a panel. Known and allowed:
     draw the page now. Nothing stored at all: the sign-in panel is the
     right answer immediately, no waiting. A token but nothing cached --
     the first page of a session, or this page opened in a new tab --
     shows neither, because a blank moment is honest where a panel would
     be a claim we are about to take back. */
  const hasToken = storedSessionLooksValid()
  const known = hasToken ? cachedProfile() : null
  let drawn = false

  if (known && mayOpen(known.role, cachedPageAccess(), known.roleKey)) {
    applyPageName(cachedPageAccess())
    openPage(known)
    drawn = true
    // The lists and the totals need no permission beyond the session,
    // so they can start loading while the check below runs.
    loadLookups().then(loadTotals).catch(() => {})
    /* Confirmed by the portal a few minutes ago in this tab: the server
       is not asked again. Its periodic session check still runs on the
       portal pages, and row level security guards every query here. */
    if (Date.now() - Number(known.confirmedAt || 0) < 9 * 60 * 1000) return
  } else if (!hasToken) {
    // No session: there is one sign-in and it is not here. Send them to
    // it rather than showing a second one.
    showGate('You are not signed in. Sign in at iEnergy Home and come back.')
    setTimeout(() => { location.replace('../index.html') }, 1200)
    return
  }

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    showGate('You are not signed in. Sign in at iEnergy Home and come back.')
    setTimeout(() => { location.replace('../index.html') }, 1200)
    return
  }

  const { data, error } = await supabase
    .from('employees')
    .select('id, code, name, title, role, custom_role')
    .eq('auth_user_id', user.id)
    .maybeSingle()

  if (error || !data) {
    showAuthError(
      'That account is not linked to an employee record, so it cannot read the database.',
    )
    return
  }

  // Personnel records are an administrator's job. A user could only ever
  // read them, and the whole file -- national IDs, wages, documents -- is
  // not something to put in front of somebody who has no business editing
  // it. Row level security says the same thing from the other side.
  const access = await readPageAccess()
  applyPageName(access)
  if (!mayOpen(data.role, access, data.custom_role || data.role)) {
    showGate(
      `Signed in as ${data.name}, but the Employee Database is not open to your role.`,
    )
    return
  }

  if (drawn) {
    /* The page was drawn from the cache and the server agrees somebody
       may edit. Refresh the identity in case a name or title changed,
       and stop -- the lists are already loading. Reloading here would
       throw away a page the person is probably already using. */
    me = data
    fillPageBar(me)
    return
  }

  openPage(data)
  await loadLookups()
  await loadTotals()
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

/* Search runs over the employees this user can see, matched in the page:
 * by code (all or part of it), English name or Arabic name. Every word typed
 * must appear in the name, in any order, so "Ahmed Mohamed" finds
 * "Ahmed Moustafa Mohamed". Arabic letters are compared without their
 * spelling variants (أ إ آ ا, ى ي, ة ه, ؤ و, ئ ي) or diacritics, so أحمد finds
 * احمد and مصطفى finds مصطفي. The list is read once per search (when the box
 * is first typed into) and dropped when the box is emptied or a record saved. */
let searchPool = null
let searchPoolLoad = null

const normDigits = (t) => String(t).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
const normSearch = (t) =>
  normDigits(t)
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

function loadSearchPool() {
  if (searchPool) return Promise.resolve(searchPool)
  if (!searchPoolLoad) {
    searchPoolLoad = supabase
      .from('employee_profiles')
      .select('id, code, name, arabic_name, title, is_active, file_complete')
      .order('code')
      .then(({ data, error }) => {
        searchPoolLoad = null
        if (error) throw error
        searchPool = (data ?? []).map((row) => ({
          row,
          code: String(row.code ?? ''),
          text: ' ' + normSearch(`${row.name ?? ''} ${row.arabic_name ?? ''}`) + ' ',
        }))
        return searchPool
      })
  }
  return searchPoolLoad
}

function resetSearchPool() {
  searchPool = null
}

async function runSearch(term) {
  const shown = filterValue(normDigits(term))
  const words = normSearch(term).split(' ').filter(Boolean)
  if (!words.length) {
    $('matches').hidden = true
    $('searchHint').textContent = 'Type to search.'
    return
  }
  const seq = ++searchSeq
  if (!searchPool) $('searchHint').textContent = 'Searching…'

  let pool
  try {
    pool = await loadSearchPool()
  } catch (error) {
    if (seq !== searchSeq) return
    $('searchHint').textContent = `Could not search: ${error.message}`
    $('matches').hidden = true
    return
  }
  if (seq !== searchSeq) return

  // A word of digits matches the code (any part of it) or a digit in the name.
  const hits = pool.filter((e) =>
    words.every((w) => (/^\d+$/.test(w) && e.code.includes(w)) || e.text.includes(w)),
  )
  // Exact code first, then codes starting with what was typed, then the rest.
  const code = words.length === 1 && /^\d+$/.test(words[0]) ? words[0] : null
  const rank = (e) => (code == null ? 2 : e.code === code ? 0 : e.code.startsWith(code) ? 1 : 2)
  hits.sort((a, b) => rank(a) - rank(b))
  renderMatches(hits.slice(0, 25).map((e) => e.row), shown)
}

function renderMatches(rows, term) {
  const list = $('matchesList')
  list.innerHTML = ''
  if (!rows.length) {
    $('matches').hidden = true
    $('searchHint').textContent = `No employee matches “${term}”.`
    return
  }
  $('searchHint').textContent = `${rows.length}${rows.length === 25 ? '+' : ''} match${rows.length === 1 ? '' : 'es'}.`
  for (const row of rows) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'match-item'
    btn.innerHTML =
      '<div class="match-top"><div class="match-name"></div><div class="match-code"></div></div>' +
      '<div class="match-sub"></div>'
    btn.querySelector('.match-name').textContent = row.name || row.arabic_name || '—'
    btn.querySelector('.match-code').textContent = row.code ?? '—'
    const bits = [row.title, row.is_active ? null : 'inactive', row.file_complete ? null : 'file incomplete']
    btn.querySelector('.match-sub').textContent = bits.filter(Boolean).join(' • ') || '—'
    btn.addEventListener('click', () => openEmployee(row.id))
    list.appendChild(btn)
  }
  $('matches').hidden = false
}

$('searchInput').addEventListener('input', (e) => {
  const term = e.target.value
  clearTimeout(searchTimer)
  if (!term.trim()) {
    searchSeq++
    resetSearchPool()
    $('matches').hidden = true
    $('searchHint').textContent = 'Type to search.'
    return
  }
  searchTimer = setTimeout(() => runSearch(term), 220)
})

/* There is no Clear button: emptying the box clears the search, which the
   handler above already does, and New employee empties it as well. */

/* ------------------------------------------------------------------ */
/* The form                                                            */
/* ------------------------------------------------------------------ */

function fieldControl(field, value) {
  // A date is a text box with a picker button beside it, and the button
  // inside a <label> would steal the click, so dates get a plain div.
  const wrap = document.createElement(field.type === 'date' ? 'div' : 'label')
  wrap.className = field.full ? 'db-field db-field-full'
    : field.half ? 'db-field db-field-half' : 'db-field'
  const label = document.createElement('span')
  label.className = 'db-label'
  // No star on a derived field: there is nothing to fill in, and the
  // required check skips it for the same reason.
  label.textContent = field.label + (!field.derived && isRequired(field.key, current?.status_id) ? ' *' : '')
  if (!field.derived) { label.dataset.key = field.key; label.dataset.label = field.label }
  wrap.appendChild(label)

  let input
  if (field.type === 'select') {
    input = document.createElement('select')
    input.className = 'input'
    const options = field.options ?? lookups[field.source] ?? []
    // Bus route offers no blank: None is one of the routes, so "does not
    // take the bus" is a choice somebody made rather than a field they
    // skipped. Every employee holds one, which the column now enforces.
    if (!field.noBlank) {
      const blank = document.createElement('option')
      blank.value = ''
      blank.textContent = '—'
      input.appendChild(blank)
    }
    for (const [val, text] of options) {
      const opt = document.createElement('option')
      opt.value = String(val)
      opt.textContent = text
      input.appendChild(opt)
    }
    input.value = value == null ? '' : String(value)
    // A value the list does not hold -- nothing chosen yet on a blankless
    // select -- would leave the box showing nothing at all. Fall to the
    // first option, which for the bus route is None.
    if (field.noBlank && !input.value && input.options.length) input.selectedIndex = 0
  } else if (field.type === 'output') {
    /* Something to read, shaped like the boxes beside it so the row
       lines up. readOnly rather than disabled: disabled greys the text
       to 60% and the point of this one is to be read. It is also not a
       form control the page collects -- readForm walks WRITABLE, which
       derived fields are not in -- so nothing it holds can be saved. */
    input = document.createElement('input')
    input.className = 'input db-output'
    input.type = 'text'
    input.readOnly = true
    input.tabIndex = -1
    input.value = field.from ? field.from(current) : (value ?? '')
  } else if (field.type === 'checkbox') {
    input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'db-check'
    input.checked = !!value
  } else if (field.type === 'sicode') {
    input = document.createElement('input')
    input.className = 'input'
    input.type = 'text'
    input.setAttribute('list', 'siCodeList')
    input.placeholder = 'Code or title…'
    input.value = value ?? ''
    input.addEventListener('input', () => siCodeLookup(input.value))
  } else if (field.type === 'date') {
    input = dateControl(value)
  } else if (field.type === 'monthyear') {
    // mm/yy, the slash put in as the digits are typed. A 4-digit year
    // typed with its own slash (03/2019) is left alone and accepted.
    input = document.createElement('input')
    input.className = 'input'
    input.type = 'text'
    input.inputMode = 'numeric'
    input.autocomplete = 'off'
    input.maxLength = 7
    input.placeholder = field.placeholder ?? 'mm/yy'
    input.value = isoToMY(value)
    input.addEventListener('input', () => {
      input.value = formatMonthYear(input.value)
      input.classList.remove('bad')
    })
    input.addEventListener('blur', () => {
      const iso = parseMonthYear(input.value)
      if (iso) input.value = isoToMY(iso)
      input.classList.toggle('bad', iso === null)
    })
  } else {
    input = document.createElement('input')
    input.className = 'input'
    input.type = field.type === 'number' ? 'number' : 'text'
    if (field.dir) input.dir = field.dir
    if (field.placeholder) input.placeholder = field.placeholder
    input.value = value ?? ''
    if (field.key === 'renewals') {
      input.value = value ?? 0
      input.min = field.min
      input.max = field.max
      input.step = field.step
      input.inputMode = 'numeric'
    }
    if (field.type === 'digits') {
      input.inputMode = 'numeric'
      input.maxLength = field.maxLength ?? 20
      input.addEventListener('input', () => {
        input.value = onlyDigits(input.value, field.maxLength ?? 20)
      })
    }
    if (field.type === 'money') {
      input.inputMode = 'numeric'
      input.value = value == null || value === '' ? '' : formatMoney(Math.round(Number(value)))
      input.addEventListener('input', () => { input.value = formatMoney(input.value) })
    }
    if (field.type === 'mobile') {
      input.type = 'tel'
      input.inputMode = 'numeric'
      input.maxLength = 13
      input.placeholder = '012-3456-7890'
      input.value = value ? formatMobile(value) : ''
      input.addEventListener('input', () => { input.value = formatMobile(input.value) })
    }
  }
  input.id = `f_${field.key}`
  input.dataset.key = field.key
  input.dataset.kind = field.type

  // The fields the calculated panel is built from, kept live as they are
  // typed rather than only refreshed on save.
  if (['national_id', 'hired_on', 'renewals', 'id_expiry_date'].includes(field.key)) {
    input.addEventListener('input', renderDerived)
  }
  // The sector follows the department, so it is rewritten as soon as a
  // different one is chosen rather than only once on load.
  if (field.key === 'department_id') {
    input.addEventListener('change', () => {
      const box = $('f_sector')
      if (box) box.value = sectorOf(input.value)
    })
  }
  // Gender comes from the ID, and the expiry depends on the service, so
  // both re-check the military pair as they change.
  if (field.key === 'national_id') input.addEventListener('input', syncMilitary)
  if (field.key === 'military_service') {
    input.addEventListener('change', () => { syncMilitary(); renderDerived() })
  }
  if (field.key === 'si_code') {
    input.addEventListener('change', () => resolveSiTitle(input.value))
    input.addEventListener('input', () => { derivedSiTitle = null; renderDerived() })
  }

  /* A super admin's employment status is not editable here.

     Status drives is_active, and is_active decides whether the one
     account that can reach Settings still works -- so this field on that
     record is the single click able to lock everybody out of the parts
     of the site only a super admin reaches. The database refuses the
     change either way; disabling the control means finding that out
     before typing rather than after saving. */
  if (field.key === 'status_id' && current?.role === 'super_admin') {
    input.disabled = true
    input.title = 'A super admin status is changed in the database only'
  }

  // A date input lives inside its row, next to the picker button.
  wrap.appendChild(field.type === 'date' ? input.parentNode : input)

  if (field.hint) {
    const hint = document.createElement('span')
    hint.className = 'db-hint'
    hint.textContent = field.hint
    wrap.appendChild(hint)
  }
  return wrap
}

/**
 * A date box that reads 15-Jan-2026 whoever is looking at it.
 *
 * The browser's own date input is formatted by the machine's locale, so
 * the same record shows 03-04-2026 to one person and 04-03-2026 to
 * another, and the empty box reads dd-----yyyy. This is a text box that
 * always writes the month in letters, with the native picker kept beside
 * it -- hidden, but still doing the calendar work. The day it holds is on
 * the box as data-iso, which is what the form reads and the database
 * stores; the text is only how it is shown.
 */
function dateControl(value) {
  const row = document.createElement('span')
  row.className = 'db-date'

  const input = document.createElement('input')
  input.className = 'input db-date-text'
  input.type = 'text'
  input.autocomplete = 'off'
  input.placeholder = 'dd-mmm-yyyy'
  input.dataset.iso = isoToDMY(value) ? String(value).slice(0, 10) : ''
  input.value = isoToDMY(value)

  const native = document.createElement('input')
  native.type = 'date'
  native.className = 'db-date-native'
  native.tabIndex = -1
  native.setAttribute('aria-hidden', 'true')
  native.value = input.dataset.iso

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'db-date-btn'
  button.title = 'Pick a date'
  button.setAttribute('aria-label', 'Pick a date')
  button.textContent = '▾'

  const settle = (iso) => {
    input.dataset.iso = iso || ''
    input.value = iso ? isoToDMY(iso) : ''
    native.value = iso || ''
    input.classList.remove('bad')
    renderDerived()
  }

  // Typed text is left exactly as typed while it is being typed -- a box
  // that rewrites itself under the cursor is unusable -- and tidied when
  // the field is left.
  input.addEventListener('blur', () => {
    const iso = parseDateInput(input.value)
    if (iso === null) {
      input.dataset.iso = ''
      input.classList.add('bad')
      renderDerived()
      return
    }
    settle(iso)
  })
  input.addEventListener('input', () => {
    const iso = parseDateInput(input.value)
    input.dataset.iso = iso || ''
    input.classList.toggle('bad', iso === null && input.value.trim() !== '')
    renderDerived()
  })

  native.addEventListener('change', () => settle(native.value))
  button.addEventListener('click', () => {
    native.value = input.dataset.iso || ''
    // showPicker is the only way to open the calendar without showing the
    // input; where it is missing the native box is focused instead, which
    // opens it in every browser that lacks it.
    if (typeof native.showPicker === 'function') {
      try { native.showPicker(); return } catch { /* refused outside a gesture */ }
    }
    native.focus()
    native.click()
  })

  row.appendChild(input)
  row.appendChild(native)
  row.appendChild(button)
  return input
}

/* ------------------------------------------------------------------ */
/* Values the system works out for itself                              */
/* ------------------------------------------------------------------ */

const pad2 = (n) => String(n).padStart(2, '0')
// Same shape as the date boxes: the month in letters, so a day never
// reads as a different day depending on who opens the file.
const asDMY = (d) => `${pad2(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`

/** The parts of an Egyptian national ID, or null when it is not one. */
function readNationalId(id) {
  const value = String(id ?? '').trim()
  if (!/^[23]\d{13}$/.test(value)) return null
  const year = (value[0] === '2' ? 1900 : 2000) + Number(value.slice(1, 3))
  const month = Number(value.slice(3, 5))
  const day = Number(value.slice(5, 7))
  const date = new Date(Date.UTC(year, month - 1, day))
  const real = date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return {
    birthDate: real ? date : null,
    gender: Number(value[12]) % 2 === 1 ? 'Male' : 'Female',
    governorate: lookups.governorates?.[Number(value.slice(7, 9))] ?? null,
  }
}

/** Whole years and months between two dates, as "3y 2m". */
function spanFrom(fromISO) {
  const from = new Date(`${fromISO}T00:00:00Z`)
  if (Number.isNaN(from.getTime())) return null
  const now = new Date()
  let months =
    (now.getUTCFullYear() - from.getUTCFullYear()) * 12 + (now.getUTCMonth() - from.getUTCMonth())
  if (now.getUTCDate() < from.getUTCDate()) months -= 1
  if (months < 0) return null
  return `${Math.floor(months / 12)}y ${months % 12}m`
}

/**
 * The last day of the initial one-year contract plus renewal years.
 *
 * Hired 11 Nov 2025: 0 renewals expires 10 Nov 2026; 1 expires 10 Nov 2027.
 *
 * This has to give the same answer as contract_expiry on the view, which
 * is what the totals and the export read -- and the two languages do not
 * agree about a date that overshoots its month. Postgres clamps 29 Feb
 * plus a year to 28 Feb; JavaScript rolls it forward to 1 March. So the
 * clamp is done here by hand rather than left to setUTCFullYear, which
 * for a hire on 1 Mar 2024 is the difference between ending on 28 Feb
 * 2025 and claiming another year.
 */
function contractExpiry(hiredISO, renewals = 0) {
  renewals = Number(renewals)
  if (!Number.isInteger(renewals) || renewals < 0 || renewals > 50) return null
  const from = new Date(`${hiredISO}T00:00:00Z`)
  if (Number.isNaN(from.getTime())) return null
  const less = new Date(from.getTime() - 86400000)
  const year = less.getUTCFullYear() + 1 + renewals
  const month = less.getUTCMonth()
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(less.getUTCDate(), lastOfMonth)))
}

function daysUntil(iso) {
  const when = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(when.getTime())) return null
  const today = new Date()
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.round((when.getTime() - start) / 86400000)
}

/**
 * The calculated half of the record, refreshed from whatever is currently
 * in the form. Shown as soon as an employee is selected rather than only
 * after a save, because the whole point of deriving them is that nobody
 * has to work them out or wait.
 */
function renderDerived() {
  const panel = $('derivedPanel')
  if (!panel) return
  // A date box shows 15-Jan-2026 and carries the day it means as data-iso;
  // everything downstream here wants the ISO day.
  const val = (key) => {
    const el = $(`f_${key}`)
    if (!el) return ''
    return String((el.dataset.kind === 'date' ? el.dataset.iso : el.value) ?? '').trim()
  }
  const items = []

  const id = readNationalId(val('national_id'))
  if (val('national_id')) {
    items.push(['Birth date', id?.birthDate ? asDMY(id.birthDate) : 'not a real date', id?.birthDate ? '' : 'bad'])
    items.push(['Gender', id?.gender ?? '—', id ? '' : 'bad'])
    items.push(['Governorate', id?.governorate ?? (id ? 'code not listed' : '—'), id?.governorate ? '' : 'muted'])
  } else {
    items.push(['Birth date', 'needs the ID No.', 'muted'])
    items.push(['Gender', 'needs the ID No.', 'muted'])
    items.push(['Governorate', 'needs the ID No.', 'muted'])
  }

  // The insurance title belongs to the code; it comes back with the row
  // and is refreshed when the code changes.
  items.push(['S.I. title', derivedSiTitle ?? (val('si_code') ? 'looking up…' : '—'),
    derivedSiTitle ? '' : 'muted'])

  const hired = val('hired_on')
  if (hired) {
    items.push(['Working period', spanFrom(hired) ?? 'starts in the future', 'muted'])
    const contract = contractExpiry(hired, val('renewals'))
    if (contract) {
      const left = daysUntil(contract.toISOString().slice(0, 10))
      items.push([
        'Contract expiry',
        `${asDMY(contract)} · ${expiryStatus(contract.toISOString().slice(0, 10))}`,
        left != null && left < 0 ? 'bad' : left != null && left <= 30 ? 'warn' : '',
      ])
    }
  } else {
    items.push(['Working period', 'needs the hiring date', 'muted'])
    items.push(['Contract expiry', 'needs the hiring date', 'muted'])
  }

  // The workbook asks for a warning a month before the ID runs out.
  const expiry = val('id_expiry_date')
  if (expiry) {
    const left = daysUntil(expiry)
    items.push([
      'ID expiry',
      expiryStatus(expiry),
      left == null ? '' : left < 0 ? 'bad' : left <= 30 ? 'warn' : '',
    ])
  } else {
    items.push(['ID expiry', 'not recorded', 'muted'])
  }

  // Beside the ID expiry, on the same terms.
  const military = val('military_service')
  const militaryExpiry = val('military_service_expiry')
  if (!MILITARY_WITH_EXPIRY.includes(military)) {
    items.push(['Military expiry', military ? 'not required' : '—', 'muted'])
  } else if (militaryExpiry) {
    const left = daysUntil(militaryExpiry)
    items.push([
      'Military expiry',
      expiryStatus(militaryExpiry),
      left == null ? '' : left < 0 ? 'bad' : left <= 30 ? 'warn' : '',
    ])
  } else {
    items.push(['Military expiry', 'not recorded', 'warn'])
  }

  // Just the count. The checklist is immediately below and already shows
  // which ones are unticked, so naming them here only made the line long.
  // The military certificate is not asked of a woman (as missing_documents
  // in the database).
  const missing = DOCUMENTS.filter(([key]) =>
    !(key === 'doc_military_certificate' && militaryNotApplicable()) && !$(`f_${key}`)?.checked).length
  items.push([
    'File status',
    missing ? `Missing (${missing})` : 'Complete',
    missing ? 'warn' : 'good',
  ])

  panel.innerHTML = ''
  for (const [key, value, tone] of items) {
    const cell = document.createElement('div')
    cell.className = 'derived-item'
    const k = document.createElement('div')
    k.className = 'derived-key'
    k.textContent = key
    const v = document.createElement('div')
    v.className = `derived-val${tone ? ` ${tone}` : ''}`
    v.textContent = value
    cell.appendChild(k)
    cell.appendChild(v)
    panel.appendChild(cell)
  }
  panel.hidden = false
}

let derivedSiTitle = null

/**
 * Keep the two military fields consistent with the ID and each other.
 *
 * Female (from the ID No.): the service is fixed at Exempted and the box
 * is disabled -- the value is still read and saved, because the social
 * status declaration prints it ("معفاة"). The expiry date is only open
 * for Served-Reserve Forces and Postponed; otherwise it is cleared and disabled, and its
 * star shows only while it is required.
 */
function syncMilitary() {
  const service = $('f_military_service')
  const expiry = $('f_military_service_expiry')
  if (!service) return

  const nid = $('f_national_id')?.value ?? ''
  const female = readNationalId(nid)?.gender === 'Female'
  if (female) {
    service.value = 'Exempted'
    service.disabled = true
    service.title = 'Not applicable: the ID No. is a female one'
  } else {
    service.disabled = false
    service.title = ''
  }

  // The military certificate box: unticked while the ID is female, back
  // to what was saved otherwise. Its buttons follow (personnelFileSection).
  const docBox = $('f_doc_military_certificate')
  if (docBox) {
    if (docBox.dataset.saved == null) docBox.dataset.saved = docBox.checked ? '1' : ''
    docBox.checked = !female && docBox.dataset.saved === '1'
  }
  document.querySelector('#employeeForm .db-docs')?.closest('fieldset')?.refreshFiles?.()

  if (!expiry) return
  const needed = MILITARY_WITH_EXPIRY.includes(service.value)
  const row = expiry.parentNode
  if (!needed) {
    expiry.value = ''
    expiry.dataset.iso = ''
    expiry.classList.remove('bad')
    const native = row?.querySelector('.db-date-native')
    if (native) native.value = ''
  }
  expiry.disabled = !needed
  const button = row?.querySelector('.db-date-btn')
  if (button) button.disabled = !needed
  const label = row?.parentNode?.querySelector('.db-label')
  if (label) label.textContent = 'Military service expiry' + (needed ? ' *' : '')
}

/* What used to sit under the ID box -- birth date, gender, governorate --
   is in the calculated panel above the form, which is where every other
   derived value already was. Saying it twice only made the ID field tall. */

/** The official title for a code, for the calculated panel. */
async function resolveSiTitle(code) {
  const value = String(code ?? '').trim()
  if (!value) { derivedSiTitle = null; renderDerived(); return }
  const { data } = await supabase.from('si_codes').select('title').eq('code', value).maybeSingle()
  derivedSiTitle = data?.title ?? 'not in the official list'
  renderDerived()
}

async function siCodeLookup(term) {
  const safe = filterValue(term)
  if (safe.length < 2) return
  const { data } = await supabase
    .from('si_codes')
    .select('code, title')
    .or(`code.ilike."*${safe}*",title.ilike."*${safe}*"`)
    .limit(20)
  const list = $('siCodeList')
  if (!list) return
  list.innerHTML = ''
  for (const row of data ?? []) {
    const opt = document.createElement('option')
    opt.value = row.code
    opt.textContent = `${row.code} — ${row.title}`
    list.appendChild(opt)
  }
}

function renderForm(employee) {
  current = employee
  const form = $('employeeForm')
  form.innerHTML = ''

  const datalist = document.createElement('datalist')
  datalist.id = 'siCodeList'
  form.appendChild(datalist)

  for (const group of GROUPS) {
    const section = document.createElement('fieldset')
    section.className = 'db-group'
    const legend = document.createElement('legend')
    legend.textContent = group.title
    legend.dataset.section = group.id
    legend.dataset.title = group.title
    section.appendChild(legend)
    const grid = document.createElement('div')
    grid.className = 'db-grid'
    if (group.columns) grid.dataset.cols = String(group.columns)
    if (group.layout) grid.dataset.layout = group.layout
    /* The status and bus-route widths that used to be measured here fed
       grid tracks that no longer exist. Employment is two rows now, and a
       grid track is shared down the whole grid -- track one carries the
       job title and the weekend, track two the rest of the title and the
       bus route -- so a width measured for one row was wrong for the
       other. The six columns are equal and the title spans two. */
    for (const field of group.fields) grid.appendChild(fieldControl(field, employee[field.key]))
    section.appendChild(grid)
    form.appendChild(section)
  }

  // Payroll switches: one row of five, in their own section. What the
  // monthly report pays is a different question from what is in the
  // personnel file, so they do not share a block with the documents.
  const pay = document.createElement('fieldset')
  pay.className = 'db-group db-group-wide'
  const payLegend = document.createElement('legend')
  payLegend.textContent = 'Payroll'
  payLegend.dataset.section = 'payroll'
  payLegend.dataset.title = 'Payroll'
  pay.appendChild(payLegend)
  const payGrid = document.createElement('div')
  payGrid.className = 'db-switches'
  for (const [key, label] of PAYROLL) {
    const wrap = document.createElement('label')
    wrap.className = 'db-doc'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.id = `f_${key}`
    box.dataset.key = key
    box.checked = !!employee[key]
    const text = document.createElement('span')
    text.textContent = label
    wrap.appendChild(box)
    wrap.appendChild(text)
    payGrid.appendChild(wrap)
  }
  pay.appendChild(payGrid)
  form.appendChild(pay)

  // The ten boxes decide whether the file counts as complete. Each has
  // its own PDF; the box is ticked by uploading and unticked by deleting,
  // never by hand.
  form.appendChild(personnelFileSection(employee))

  // Before the read-only lock below, which must have the last word.
  syncMilitary()
  // The required marks follow the status picked on the form.
  syncRequiredMarks()
  $('f_status_id')?.addEventListener('change', syncRequiredMarks)

  if (!(me?.role === 'admin' || me?.role === 'super_admin')) {
    form.querySelectorAll('input, select').forEach((el) => { el.disabled = true })
  }

  updateFileStatus()
  renderDerived()
  syncWhatsAppButton()
  $('editorTitle').textContent = employee.id
    ? `Edit ${employee.name || employee.arabic_name || 'employee'}`
    : 'New employee'
  $('editor').hidden = false
  // Picking an employee leaves the page where it is (no jump down to the
  // editor). Only "New employee" still brings the empty form into view.
  if (!employee.id) $('editor').scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/* ------------------------------------------------------------------ */
/* Employee documents: one PDF per employee, kept on the cPanel server  */
/* ------------------------------------------------------------------ */

/* PHP on the same origin. It checks the caller is an admin with
   Supabase, then keeps the file outside the web root -- so this only
   works on the cPanel-hosted site, not on GitHub Pages. */
const EMPLOYEE_FILE_API = '../api/employee-file.php'

async function fileApiHeaders() {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Your sign-in has expired. Sign in again on iEnergy Home.')
  // Both: some Apache setups drop Authorization before PHP sees it.
  return { Authorization: `Bearer ${session.access_token}`, 'X-Supabase-Token': session.access_token }
}

async function fileApiError(response) {
  try {
    const body = await response.json()
    if (body?.error) return body.error
  } catch { /* not JSON: the PHP never ran */ }
  if (response.status === 404) return 'The documents service is not on this server yet.'
  return `The server answered ${response.status}.`
}

/** True when the military certificate does not apply: a female ID No. */
function militaryNotApplicable() {
  return readNationalId($('f_national_id')?.value ?? '')?.gender === 'Female'
}

/**
 * The personnel file: one box per document, each with its own PDF.
 *
 * The box is never ticked by hand -- it is always disabled. Uploading a
 * file ticks it and deleting the file unticks it; the server does both,
 * writing the employee's doc_ flag itself, so the tick and the file move
 * together. Upload becomes Replace once a file is there.
 *
 * A new employee has no id yet, so the buttons wait until it is saved.
 * The military certificate is off for a female ID No. (syncMilitary).
 */
function personnelFileSection(employee) {
  const section = document.createElement('fieldset')
  section.className = 'db-group db-group-wide'
  const legend = document.createElement('legend')
  legend.textContent = 'Personnel file'
  legend.dataset.section = 'personnel_file'
  legend.dataset.title = 'Personnel file'
  section.appendChild(legend)

  const grid = document.createElement('div')
  grid.className = 'db-docs'
  section.appendChild(grid)
  const note = document.createElement('div')
  note.className = 'db-files-status'
  section.appendChild(note)

  const id = employee?.id
  const canEdit = mayEdit(me?.role)
  const rows = new Map()

  for (const [key, label] of DOCUMENTS) {
    const cell = document.createElement('div')
    cell.className = 'db-doc db-doc-file'
    cell.dataset.doc = key

    const head = document.createElement('label')
    head.className = 'db-doc-head'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.id = `f_${key}`
    box.dataset.key = key
    box.checked = !!employee[key]
    box.disabled = true
    box.title = 'Ticked by uploading a file, unticked by deleting it'
    const text = document.createElement('span')
    text.textContent = label
    head.append(box, text)

    const actions = document.createElement('div')
    actions.className = 'db-doc-actions'
    const make = (text, cls = '') => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `btn btn-mini ${cls}`.trim()
      b.textContent = text
      b.disabled = true
      actions.appendChild(b)
      return b
    }
    const upload = make('Upload')
    const view = make('View')
    const remove = make('Delete', 'btn-mini-danger')
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'application/pdf,.pdf'
    picker.hidden = true
    actions.appendChild(picker)

    cell.append(head, actions)
    grid.appendChild(cell)
    rows.set(key, { cell, box, upload, view, remove, picker, file: null, busy: false })
  }

  if (!id) {
    note.textContent = 'Save the new employee first, then upload the documents.'
    return section
  }

  const url = (extra) => `${EMPLOYEE_FILE_API}?id=${encodeURIComponent(id)}${extra}`
  const stillOpen = () => current?.id === id

  /* Buttons follow the file, the box, and whether the document applies. */
  const refresh = (key) => {
    const r = rows.get(key)
    const off = key === 'doc_military_certificate' && militaryNotApplicable()
    r.cell.classList.toggle('is-off', off)
    r.upload.textContent = r.file ? 'Replace' : 'Upload'
    r.upload.disabled = r.busy || off || !canEdit || r.file === undefined
    r.view.disabled = r.busy || off || !r.file
    r.remove.disabled = r.busy || off || !canEdit || !(r.file || r.box.checked)
    r.view.title = r.file
      ? `${(r.file.size / 1048576).toFixed(1)} MB · uploaded ${new Date(r.file.updated).toLocaleString()}`
      : r.box.checked ? 'Ticked before attachments existed: no file on record' : ''
  }
  section.refreshFiles = () => rows.forEach((_, key) => refresh(key))

  const say = (text) => { if (stillOpen()) note.textContent = text }

  // undefined = not known yet, so Upload waits for the status.
  rows.forEach((r) => { r.file = undefined })
  section.refreshFiles()
  say('Checking for attachments…')
  ;(async () => {
    try {
      const response = await fetch(url('&action=status'), { headers: await fileApiHeaders() })
      if (!stillOpen()) return
      if (!response.ok) throw new Error(await fileApiError(response))
      const { files } = await response.json()
      rows.forEach((r, key) => { r.file = files?.[key] ?? null })
      section.refreshFiles()
      say('')
    } catch (err) {
      say(`Attachments unavailable: ${err.message || 'unknown error'}`)
    }
  })()

  const settle = (key, result) => {
    const r = rows.get(key)
    r.file = result.file ?? null
    r.box.checked = !!result.checked
    r.box.dataset.saved = r.box.checked ? '1' : ''
    updateFileStatus()
  }

  for (const [key, label] of DOCUMENTS) {
    const r = rows.get(key)

    r.upload.addEventListener('click', () => {
      if (r.file && !confirm(`Replace the ${label} file for this employee? The current one will be overwritten.`)) return
      r.picker.value = ''
      r.picker.click()
    })

    r.picker.addEventListener('change', async () => {
      const file = r.picker.files?.[0]
      if (!file) return
      if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) return say('Only PDF files can be uploaded.')
      if (file.size > 25 * 1048576) return say('The file is larger than 25 MB.')
      r.busy = true
      refresh(key)
      say(`Uploading ${label}…`)
      try {
        const body = new FormData()
        body.append('file', file)
        const response = await fetch(url(`&doc=${key}`), { method: 'POST', headers: await fileApiHeaders(), body })
        if (!response.ok) throw new Error(await fileApiError(response))
        const result = await response.json()
        if (!stillOpen()) return
        settle(key, result)
        say(`${label} uploaded.`)
      } catch (err) {
        say(`${label}: upload failed. ${err.message || ''}`)
      } finally {
        r.busy = false
        if (stillOpen()) refresh(key)
      }
    })

    r.view.addEventListener('click', async () => {
      /* Opened now, inside the click, and filled in when the file
         arrives. A window opened after an await is a popup, and gets
         blocked. */
      const tab = window.open('', '_blank')
      r.busy = true
      refresh(key)
      try {
        const response = await fetch(url(`&doc=${key}`), { headers: await fileApiHeaders() })
        if (!response.ok) throw new Error(await fileApiError(response))
        const blob = await response.blob()
        const href = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
        if (tab) tab.location.href = href
        else window.location.assign(href)
        setTimeout(() => URL.revokeObjectURL(href), 60000)
      } catch (err) {
        if (tab) tab.close()
        say(`${label}: could not open the file. ${err.message || ''}`)
      } finally {
        r.busy = false
        if (stillOpen()) refresh(key)
      }
    })

    r.remove.addEventListener('click', async () => {
      const what = r.file ? `the ${label} file` : `the tick on ${label}`
      if (!confirm(`Delete ${what} for this employee? The box will be unticked.`)) return
      r.busy = true
      refresh(key)
      try {
        const response = await fetch(url(`&doc=${key}`), { method: 'DELETE', headers: await fileApiHeaders() })
        if (!response.ok) throw new Error(await fileApiError(response))
        const result = await response.json()
        if (!stillOpen()) return
        settle(key, result)
        say(`${label} deleted.`)
      } catch (err) {
        say(`${label}: delete failed. ${err.message || ''}`)
      } finally {
        r.busy = false
        if (stillOpen()) refresh(key)
      }
    })
  }

  return section
}
/**
 * The file status is reported once, in the calculated panel, alongside
 * the other things the system works out. It was repeated beside the
 * employee name as well, which said the same thing twice and put it
 * furthest from the checklist it describes.
 */
function updateFileStatus() {
  renderDerived()
}

async function openEmployee(id) {
  const { data, error } = await supabase.from('employee_profiles').select('*').eq('id', id).single()
  if (error) {
    $('searchHint').textContent = `Could not open that record: ${error.message}`
    return
  }
  // The view already resolved the insurance title for this code, so the
  // calculated panel can show it without another round trip.
  derivedSiTitle = data.si_title ?? null
  if (data.si_code) siCodeLookup(data.si_code)
  $('formError').hidden = true
  renderForm(data)
  settleSearchOn(data)
}

/**
 * After a choice, the search box holds the chosen name and the list of
 * matches goes away -- the same way the contacts page behaves. Leaving
 * the list open underneath invites a second click on the record that is
 * already open, and leaving the typed fragment in the box makes it hard
 * to tell which employee is being edited.
 */
function settleSearchOn(employee) {
  // A search still in flight would otherwise reopen the list behind us.
  searchSeq++
  clearTimeout(searchTimer)

  const input = $('searchInput')
  if (input) input.value = employee.name || employee.arabic_name || String(employee.code ?? '')

  $('matchesList').innerHTML = ''
  $('matches').hidden = true
  $('searchHint').textContent = 'Editing #' + employee.code + (employee.name ? ' - ' + employee.name : '')
}

$('newBtn').addEventListener('click', () => {
  $('formNotice').hidden = true
  $('formError').hidden = true
  derivedSiTitle = null
  // A blank record is not the employee that was searched for, so the box
  // should not still be naming them.
  searchSeq++
  clearTimeout(searchTimer)
  $('searchInput').value = ''
  $('matches').hidden = true
  $('searchHint').textContent = 'Type to search.'
  renderForm({
    // What almost every new record is: somebody starting work, off on
    // Fridays. Anything else is a correction, and correcting a wrong
    // default is quicker than filling an empty one every time.
    status_id: (lookups.statuses ?? []).find(([, name]) => name === 'On Board')?.[0] ?? null,
    weekend: 'fri',
    // Most people do not take the bus, and the field has no blank to
    // leave it on. Seeded explicitly so the form and the database agree
    // about what an untouched new record holds.
    bus_route_id:
      (lookups.busRoutes ?? []).find(([, name]) => String(name).toLowerCase() === 'none')?.[0] ??
      (lookups.busRoutes ?? [])[0]?.[0] ??
      null,
    // Every payroll component starts on; HR turns off the ones that do
    // not apply. Same as the column defaults in the database.
    ...Object.fromEntries(PAYROLL.map(([key]) => [key, true])),
    // Both start at zero, which is also what the columns default to, so
    // a record created any other way reads the same. An entitlement
    // nobody typed is a number nobody checked, and days get consumed
    // against it from the first leave recorded.
    annual_leave_balance: 0,
    unplanned_leave_balance: 0,
  })
})

$('cancelBtn').addEventListener('click', () => {
  $('editor').hidden = true
  current = null
})

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

/** Everything, in pages, because a select with no range stops at 1,000. */
async function fetchAllProfiles() {
  const size = 500
  const all = []
  for (let from = 0; ; from += size) {
    const { data, error } = await supabase
      .from('employee_profiles')
      .select('*')
      .order('code')
      .range(from, from + size - 1)
    if (error) throw error
    all.push(...(data ?? []))
    if ((data?.length ?? 0) < size) return all
  }
}

const nameFrom = (pairs, id) => (pairs ?? []).find(([value]) => value === id)?.[1] ?? ''

/**
 * A number Excel can add up, or a blank cell. Never the string "16700.00",
 * which Excel treats as text and refuses to total. Blank is null rather
 * than an empty string, so the cell is genuinely empty in a column that is
 * meant to be summed.
 */
const asNumber = (v) => (v == null || v === '' ? null : Number(v))

/** Whole years since a day, for an age or a length of service. */
function yearsSince(iso) {
  const from = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(from.getTime())) return ''
  const now = new Date()
  let years = now.getUTCFullYear() - from.getUTCFullYear()
  const before =
    now.getUTCMonth() < from.getUTCMonth() ||
    (now.getUTCMonth() === from.getUTCMonth() && now.getUTCDate() < from.getUTCDate())
  if (before) years -= 1
  return years < 0 ? '' : years
}

/** Completed calendar months; partial months never display as zero days. */
function expiryStatus(iso, today = new Date()) {
  if (!iso) return ''
  const target = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(target.getTime())) return ''
  const now = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()))
  if (+target === +now) return 'Expires today'
  const expired = target < now
  const start = expired ? target : now
  const end = expired ? now : target
  let months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth()
  const month = start.getUTCMonth() + months
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), month + 1, 0)).getUTCDate()
  const anniversary = new Date(Date.UTC(start.getUTCFullYear(), month, Math.min(start.getUTCDate(), lastDay)))
  if (anniversary > end) months--
  const years = Math.floor(months / 12)
  const remainder = months % 12
  const parts = []
  if (years) parts.push(years + (years === 1 ? ' year' : ' years'))
  if (remainder) parts.push(remainder + (remainder === 1 ? ' month' : ' months'))
  const period = parts.join(' ') || 'less than 1 month'
  return expired ? 'Expired ' + period + ' ago' : period + ' left'
}

/**
 * One row per employee: every column of the record, with the values the
 * system works out beside the ones they are worked out from.
 *
 * Every derived value is taken from the view rather than recomputed here.
 * The page used to read the birth date and gender out of the national ID
 * itself, which meant two pieces of code deciding the same thing and a
 * file that could disagree with the screen that produced it.
 */
function exportRow(e) {
  const missing = e.missing_documents ?? []
  const yn = (v) => (v ? 'Yes' : 'No')

  return {
    /* Identity, and what the ID says */
    'Code': e.code,
    'Name': e.name,
    'Arabic name': e.arabic_name ?? '',
    'ID No.': e.national_id ?? '',
    'Birth date': isoToDMY(e.birth_date),
    'Age': e.birth_date ? yearsSince(e.birth_date) : '',
    'Gender': e.gender ?? '',
    'Governorate code': e.governorate_code ?? '',
    'Governorate': e.governorate ?? '',
    // mm/yy, as on the card and the form.
    'ID issue date': isoToMY(e.id_issue_date),
    'ID expiry': isoToDMY(e.id_expiry_date),
    'ID expiry status': expiryStatus(e.id_expiry_date),

    /* Employment */
    'Job title': e.title ?? '',
    'Level': nameFrom(lookups.levels, e.level_id),
    'Site': nameFrom(lookups.sites, e.site_id),
    'Department': nameFrom(lookups.departments, e.department_id),
    'Status': nameFrom(lookups.statuses, e.status_id),
    // Active is not stored any more: it follows the status.
    'Active': yn(e.is_active),
    'Hiring date': isoToDMY(e.hired_on),
    'Renewals': Number(e.renewals ?? 0),
    'Working period': e.hired_on ? spanFrom(e.hired_on) ?? '' : '',
    'Contract expiry': isoToDMY(e.contract_expiry),
    'Contract status': expiryStatus(e.contract_expiry),
    'Weekend': e.weekend === 'fri' ? 'Friday only' : 'Friday + Saturday',
    'Bus route': e.bus_route ?? '',

    /* Leave balances */
    'Annual leave (days)': asNumber(e.annual_leave_balance),
    'Un-planned leave (days)': asNumber(e.unplanned_leave_balance),

    /* Social insurance */
    'S.I. No.': e.si_no ?? '',
    'S.I. date': isoToDMY(e.si_date),
    // The same test as the Non insured tile on the page.
    'Insured': yn(e.si_date),
    'S.I. code': e.si_code ?? '',
    'S.I. title': e.si_title ?? '',
    'S.I. basic wage': asNumber(e.si_basic_wage),
    'S.I. gross wage': asNumber(e.si_gross_wage),

    /* What the monthly report pays */
    ...Object.fromEntries(PAYROLL.map(([key, label]) => [label, yn(e[key])])),

    /* Contact */
    'Email': e.email ?? '',
    'Company mobile': e.company_mobile ?? '',
    'Personal mobile': e.personal_mobile ?? '',
    'Secondary contact name': e.secondary_mobile_name ?? '',
    'Secondary contact relationship': e.secondary_contact_relation ?? '',
    'Secondary contact title': e.secondary_contact_title ?? '',
    'Secondary contact mobile': e.secondary_mobile ?? '',
    'Office number': e.office_number ?? '',

    /* Personal */
    'Military service status': e.military_service ?? '',
    'Military service expiry': isoToDMY(e.military_service_expiry),
    'Military service expiry status': expiryStatus(e.military_service_expiry),
    'Marital status': e.marital_status ?? '',
    'Religion': e.religion ?? '',
    'Qualification degree': e.qualification_degree ?? '',
    'Qualification degree (Arabic)': e.qualification_degree_ar ?? '',
    'Education field': e.education_field ?? '',
    'Address': e.address ?? '',

    /* Personnel file */
    ...Object.fromEntries(DOCUMENTS.map(([key, label]) => [label, yn(e[key])])),
    'File status': e.file_complete ? 'Complete' : `Missing (${missing.length})`,
    'Missing documents': missing.join(', '),

    /* Leaving */
    'Notice date': isoToDMY(e.notice_date),
    'Resignation date': isoToDMY(e.resignation_date),
    'Resignation reason': e.resignation_reason ?? '',

    /* The account, which is a different question from the person */
    'Username': e.username ?? '',
    'Role': { super_admin: 'Super admin', admin: 'Admin', finance: 'Finance', user: 'User', no_access: 'No access' }[e.role] ?? e.role ?? '',
    'Can sign in': yn(e.auth_user_id),

    /* When the record itself was touched */
    'Added on': isoToDMY(String(e.created_at ?? '').slice(0, 10)),
    'Last changed': isoToDMY(String(e.updated_at ?? '').slice(0, 10)),
  }
}


/* ------------------------------------------------------------------ */
/* Printing an employee record: everything on one A4 page             */
/* ------------------------------------------------------------------ */

/* The form is laid out for typing into, and on paper it ran to several
   pages. Print builds a separate sheet from what the form holds right
   now -- saved or not -- laid out as the record is on screen: each
   section's rows as they stand in the Employee Database, the same fields
   side by side in the same order and at the same widths, small ones
   sharing a line and long ones (the address) a line of their own. Each
   row is a table of label-over-value cells, and the sheet is scaled down
   if it still would not fit one page. */

const PRINT_PAGE_MM = { width: 190, height: 272 } // A4 less the @page margins
const MM = 96 / 25.4

function formValueText(input) {
  if (!input) return '—'
  if (input.type === 'checkbox') return input.checked ? 'Yes' : 'No'
  if (input.tagName === 'SELECT') {
    const text = input.value === '' ? '' : (input.selectedOptions[0]?.textContent ?? '')
    return text.trim() || '—'
  }
  return String(input.value ?? '').trim() || '—'
}

// Shown on screen: a field the form hides (military service for women,
// say) is left off the paper too.
const isShown = (el) => el.getClientRects().length > 0

/* The cells of a section in rows, as the screen lays them out. On a
   screen wide enough for the record's desktop layout (1000px and up,
   where every section has its fixed columns) the rows are read from
   where the cells actually sit; narrower, the sheet falls back to the
   section's column count, a full-width field alone on its row. */
function intoRows(cells, perRow) {
  if (window.innerWidth >= 1000) {
    /* By their bottom edge: the boxes of a row line up along the bottom,
       and a label that wraps onto two lines raises its cell's top. */
    const rows = []
    for (const cell of cells) {
      const r = cell.el.getBoundingClientRect()
      cell.width = r.width
      const row = rows.find((x) => Math.abs(x.bottom - r.bottom) < 6)
      if (row) row.cells.push(cell)
      else rows.push({ bottom: r.bottom, cells: [cell] })
    }
    rows.sort((a, b) => a.bottom - b.bottom)
    return rows.map((x) => x.cells.sort((a, b) => a.el.getBoundingClientRect().left - b.el.getBoundingClientRect().left))
  }
  const rows = []
  let row = []
  let used = 0
  for (const cell of cells) {
    const span = cell.full ? perRow : cell.half ? 2 : 1
    if (used + span > perRow && row.length) { rows.push(row); row = []; used = 0 }
    row.push(cell)
    used += span
    cell.width = span
  }
  if (row.length) rows.push(row)
  return rows
}

/* One row: a table of cells, each a small label over its value, the
   widths shared as on screen. */
function printRow(cells) {
  const table = document.createElement('table')
  table.className = 'ep-table'
  const total = cells.reduce((n, c) => n + (c.width || 1), 0)
  const tr = table.insertRow()
  for (const c of cells) {
    const td = tr.insertCell()
    td.style.width = `${((c.width || 1) / total) * 100}%`
    const l = document.createElement('div')
    l.className = 'ep-l'
    l.textContent = c.label
    const v = document.createElement('div')
    v.className = 'ep-v'
    v.textContent = c.value
    v.dir = 'auto'
    td.append(l, v)
  }
  return table
}

function printSection(title, cells, perRow = 4) {
  const section = document.createElement('section')
  section.className = 'ep-section'
  const h = document.createElement('h2')
  h.textContent = title
  section.appendChild(h)
  for (const row of intoRows(cells, perRow)) section.appendChild(printRow(row))
  return section
}

function buildEmployeePrint() {
  const area = $('employeePrintArea')
  area.replaceChildren()
  const form = $('employeeForm')

  const val = (key) => formValueText($(`f_${key}`))
  const name = val('name')
  const arabic = val('arabic_name')
  const code = val('code')

  const head = document.createElement('header')
  head.className = 'ep-head'
  const logo = document.createElement('img')
  logo.src = '../logo.png?v=2'
  logo.alt = ''
  const titles = document.createElement('div')
  titles.className = 'ep-titles'
  const h1 = document.createElement('h1')
  h1.textContent = 'Employee Record'
  const who = document.createElement('div')
  who.className = 'ep-who'
  who.textContent = [code !== '—' ? `#${code}` : '', name !== '—' ? name : ''].filter(Boolean).join('  ·  ')
  titles.append(h1, who)
  const ar = document.createElement('div')
  ar.className = 'ep-arabic'
  ar.dir = 'rtl'
  ar.textContent = arabic !== '—' ? arabic : ''
  head.append(logo, titles, ar)
  area.appendChild(head)

  // The sections, in the form's own order and with its labels.
  for (const group of form.querySelectorAll(':scope > fieldset.db-group')) {
    if (!isShown(group)) continue
    const title = group.querySelector('legend')?.textContent ?? ''
    const cells = []
    for (const field of group.querySelectorAll('.db-field')) {
      if (!isShown(field)) continue
      cells.push({
        el: field,
        label: (field.querySelector('.db-label')?.textContent ?? '').replace(/\s*\*$/, ''),
        value: formValueText(field.querySelector('[id^="f_"]')),
        full: field.classList.contains('db-field-full'),
        half: field.classList.contains('db-field-half'),
      })
    }
    // Payroll and the personnel file are ticks rather than fields.
    for (const doc of group.querySelectorAll('.db-switches > .db-doc, .db-docs > .db-doc')) {
      if (!isShown(doc)) continue
      const box = doc.querySelector('input[type="checkbox"]')
      cells.push({
        el: doc,
        label: doc.querySelector('span')?.textContent ?? '',
        value: doc.classList.contains('is-off') ? 'N/A' : formValueText(box),
      })
    }
    const grid = group.querySelector('.db-grid')
    const perRow = +(grid?.dataset.cols || 0) ||
      ({ identity: 6, contact: 8 })[grid?.dataset.layout] || (cells.length && !grid ? 6 : 4)
    if (cells.length) area.appendChild(printSection(title, cells, perRow))
  }

  // What the system works out: service, age, contract dates, file status.
  if (!$('derivedPanel').hidden) {
    const derived = [...document.querySelectorAll('#derivedPanel .derived-item')].filter(isShown).map((item) => ({
      el: item,
      label: item.querySelector('.derived-key')?.textContent ?? '',
      value: item.querySelector('.derived-val')?.textContent ?? '',
    }))
    if (derived.length) area.appendChild(printSection('Calculated', derived, 6))
  }

  fitEmployeePrint()
}

/* Shrink the sheet to one page if it is taller than one. Measured at the
   printed width, off screen, so the numbers are the paper's. */
function fitEmployeePrint() {
  const area = $('employeePrintArea')
  area.style.zoom = ''
  area.classList.add('measuring')
  area.style.width = `${PRINT_PAGE_MM.width * MM}px`
  const height = area.scrollHeight
  area.classList.remove('measuring')
  area.style.width = ''
  const limit = PRINT_PAGE_MM.height * MM
  // A little short of the full page: the browser's own rounding and the
  // sections that will not split across a page need the slack.
  const fits = limit * 0.95
  if (height > fits) area.style.zoom = String(Math.floor((fits / height) * 1000) / 1000)
}

function printingRecord() {
  return !$('editor').hidden && !document.body.classList.contains('printing-list')
}

/* What the paper holds, for the change log (activity-log.js): a list,
   the open record, or the page as it stands. */
if (window.IEnergyActivity) window.IEnergyActivity.describePrint = () => {
  const page = 'Employee Database'
  if (document.body.classList.contains('printing-list')) return { page, item: $('totalDialogTitle').textContent }
  if (!$('editor').hidden) return { page, item: 'Employee record', codes: [current?.code] }
  return { page }
}

$('employeePrintBtn').addEventListener('click', () => {
  buildEmployeePrint()
  document.body.classList.add('printing-record')
  window.print()
})

// Ctrl+P with a record open prints the same sheet.
window.addEventListener('beforeprint', () => {
  if (!printingRecord()) return
  if (!document.body.classList.contains('printing-record')) {
    buildEmployeePrint()
    document.body.classList.add('printing-record')
  }
})
window.addEventListener('afterprint', () => {
  document.body.classList.remove('printing-record')
  $('employeePrintArea').replaceChildren()
})

/* ------------------------------------------------------------------ */
/* WhatsApp: remind the employee to come to HR and update their file  */
/* ------------------------------------------------------------------ */

/* A click-to-chat link with the message typed in; nothing is sent by the
   portal -- WhatsApp opens on the HR user's own account and they press
   send. The number is the personal mobile, falling back to the company
   one, as the form holds them now. Stored as 010-1234-5678; WhatsApp
   wants 201012345678. */
function employeeWhatsAppNumber() {
  for (const key of ['personal_mobile', 'company_mobile']) {
    const digits = String($(`f_${key}`)?.value ?? current?.[key] ?? '').replace(/\D/g, '')
    if (/^01\d{9}$/.test(digits)) return `2${digits}`
    if (/^201\d{9}$/.test(digits)) return digits
  }
  return null
}

function updateDocumentsMessage() {
  const arabic = String($('f_arabic_name')?.value ?? '').trim()
  const name = arabic || String($('f_name')?.value ?? '').trim() || current?.arabic_name || current?.name || ''
  return [
    `السيد ${name}،`,
    '',
    'برجاء التوجه إلى إدارة الموارد البشرية في أقرب وقت ممكن لتحديث مستنداتك وبياناتك الشخصية المسجلة لدينا.',
    '',
    'وفي حال وجود أي تغيير في بياناتك أو مستندات حديثة، برجاء إحضار الأصل وصورة منه.',
    '',
    'شكرًا لتعاونك،',
    'مع تحيات إدارة الموارد البشرية',
  ].join('\n')
}

function syncWhatsAppButton() {
  const btn = $('employeeWhatsAppBtn')
  const ok = !!employeeWhatsAppNumber()
  btn.disabled = !ok
  btn.title = ok
    ? 'Open WhatsApp with a reminder to come to HR and update their documents'
    : 'No valid mobile number on this record'
}

const isMobileDevice = () =>
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

$('employeeWhatsAppBtn').addEventListener('click', () => {
  const phone = employeeWhatsAppNumber()
  if (!phone) return
  const url = `https://wa.me/${phone}?text=${encodeURIComponent(updateDocumentsMessage())}`
  window.IEnergyActivity?.log({
    page: 'Employee Database', action: 'whatsapp', item: 'Reminder to update documents', codes: [current?.code],
  })
  // Phone: the same tab hands straight over to the WhatsApp app.
  // Computer: a new tab, where WhatsApp offers its app or WhatsApp Web.
  if (isMobileDevice()) window.location.href = url
  else window.open(url, '_blank', 'noopener')
})

// Typing a number in, or clearing one, turns the button on or off.
$('employeeForm').addEventListener('input', (event) => {
  if (/^f_(personal|company)_mobile$/.test(event.target.id ?? '')) syncWhatsAppButton()
})

$('exportBtn').addEventListener('click', async () => {
  const btn = $('exportBtn')
  btn.disabled = true
  btn.textContent = 'Preparing…'
  try {
    // Loaded on demand: most visits never export, and the library is far
    // bigger than this page.
    const module = await import('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/+esm')
    const ExcelJS = module.default ?? module
    const rows = (await fetchAllProfiles()).map(exportRow)
    if (!rows.length) throw new Error('There is nothing to export.')

    const book = buildEmployeeWorkbook(ExcelJS, rows)
    const buffer = await book.xlsx.writeBuffer()
    const url = URL.createObjectURL(new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }))
    const link = document.createElement('a')
    link.href = url
    link.download = `employee-database-${new Date().toISOString().slice(0, 10)}.xlsx`
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (err) {
    const el = $('searchHint')
    el.textContent = `Could not export: ${err.message}`
  } finally {
    btn.disabled = false
    btn.textContent = 'Export Database'
  }
})

/* ------------------------------------------------------------------ */
/* Saving                                                              */
/* ------------------------------------------------------------------ */

function readForm() {
  const out = {}
  for (const key of WRITABLE) {
    const el = $(`f_${key}`)
    if (!el) continue
    if (el.type === 'checkbox') { out[key] = el.checked; continue }
    // A date box carries the day it means separately from the text that
    // shows it; text that is not a date carries nothing, which validate
    // reports against the box rather than saving a blank over it.
    if (el.dataset.kind === 'date') {
      const typed = String(el.value ?? '').trim()
      out[key] = typed === '' ? null : (el.dataset.iso || BAD_DATE)
      continue
    }
    if (el.dataset.kind === 'monthyear') {
      const iso = parseMonthYear(el.value)
      out[key] = iso === '' ? null : (iso || BAD_DATE)
      continue
    }
    let raw = String(el.value ?? '').trim()
    if (el.dataset.kind === 'money') raw = onlyDigits(raw.split('.')[0], 9)
    // One space between names, whatever was pasted in -- a no-break space
    // between two names is invisible and makes the name fail every test
    // that counts words.
    if (key === 'name' || key === 'arabic_name') raw = raw.replace(/\s+/g, ' ')
    // The education field too, and the invisible joiners an Arabic
    // keyboard can leave between words go with them.
    if (key === 'education_field') raw = raw.replace(/[\u200b-\u200f\u061c]/g, '').replace(/\s+/g, ' ').trim()
    out[key] = raw === '' ? null : raw
  }
  // Numbers and foreign keys must not cross as strings.
  for (const key of ['code', 'site_id', 'department_id', 'status_id', 'bus_route_id',
                     'qualification_degree_id', 'si_basic_wage', 'si_gross_wage',
                     'annual_leave_balance', 'unplanned_leave_balance', 'renewals']) {
    if (out[key] != null) out[key] = Number(out[key])
  }
  return out
}

const BAD_DATE = 'not-a-date'

/**
 * Is this value new, or the one that was loaded?
 *
 * The rules below are tightenings: six digits from 2, three names, the
 * wage caps. Applying them to every save would make the records that
 * predate them unsavable -- somebody correcting a phone number would be
 * told to renumber the employee first -- so a value that nobody touched
 * is left as it was found, and anything typed must meet the rule.
 */
function touched(key, value) {
  if (!current?.id) return true
  const was = current[key]
  if (was == null && value == null) return false
  if (was == null || value == null) return true
  if (typeof value === 'number') return Number(was) !== value
  return String(was) !== String(value)
}

/** Mirrors the database's rules so the page can name the field at fault. */
function validate(v) {
  const problems = []
  if (!Number.isInteger(v.renewals) || v.renewals < 0 || v.renewals > 50) {
    problems.push('Renewals must be a whole number from 0 to 50.')
  }
  const blank = (x) => x == null || x === ''

  /* Everything but the handful of optional fields has to be filled in.
     On a new employee that means filled in now. On an existing one it
     means a field that already has a value cannot be emptied -- the
     rule arrived after these records did, and refusing to save somebody
     because a field nobody ever filled is still blank would make the
     page useless for the records it is meant to complete. */
  /* Which fields are required depends on the status (Settings >
     Employees Database > Employee statuses). On a new employee, or when
     the status is being changed, every field the status makes mandatory
     has to be filled in. Otherwise a field that already has a value
     cannot be emptied, but one that was never filled does not stop an
     unrelated correction from being saved. */
  const statusId = v.status_id ?? null
  const statusName = (lookups.statuses ?? []).find(([id]) => id === statusId)?.[1] || 'this status'
  const sections = sectionsFor(statusId)
  const strict = !current?.id || touched('status_id', v.status_id)
  for (const field of EDITABLE) {
    if (!isRequired(field.key, statusId) || !blank(v[field.key])) continue
    if (strict) {
      problems.push(`${field.label} is required for ${statusName}.`)
    } else if (!blank(current[field.key])) {
      problems.push(`${field.label} cannot be emptied.`)
    }
  }
  if (sections.has('payroll') && strict && !PAYROLL.some(([key]) => v[key])) {
    problems.push(`Payroll: at least one switch must be on for ${statusName}.`)
  }
  /* Documents are uploaded after a new employee is saved, so the personnel
     file is checked when an existing record moves into the status. */
  if (sections.has('personnel_file') && current?.id && touched('status_id', v.status_id)) {
    const female = militaryNotApplicable()
    const missing = DOCUMENTS
      .filter(([key]) => !(female && key === 'doc_military_certificate'))
      .filter(([key]) => !$(`f_${key}`)?.checked)
      .map(([, label]) => label)
    if (missing.length) problems.push(`Personnel file is mandatory for ${statusName}; still missing: ${missing.join(', ')}.`)
  }

  if (v.code == null || !Number.isInteger(v.code)) {
    if (v.code != null) problems.push('Code must be a whole number.')
  } else if (touched('code', v.code) && (v.code < 200000 || v.code > 299999)) {
    problems.push('Code must be exactly 6 numbers starting with 2 (200000 to 299999).')
  }

  // Missing is already reported by the loop above; this is about shape.
  if (v.name && touched('name', v.name)) {
    if (!/^[A-Za-z][A-Za-z'.-]*( [A-Za-z'.-]+)*$/.test(v.name)) {
      problems.push('Name (English) must be English letters only.')
    } else if (v.name.split(' ').length < 3) {
      problems.push('Name (English) must be three names, as written in the ID.')
    }
  }

  if (v.arabic_name && touched('arabic_name', v.arabic_name) &&
      !/^[ء-ْ]+( [ء-ْ]+)*$/.test(v.arabic_name)) {
    problems.push('Arabic name must be Arabic letters only.')
  }

  /* Job title in English, the same shape the English name allows:
     letters, plus the apostrophe, dot and hyphen real titles carry --
     "Sr. Engineer", "Shift-Lead". Titles are written both ways in the
     database today; this settles them on English from here on. */
  if (v.title && touched('title', v.title) &&
      !/^[A-Za-z][A-Za-z'.-]*( [A-Za-z'.-]+)*$/.test(v.title)) {
    problems.push('Job title must be English letters only.')
  }

  /* Arabic, as it prints on the forms -- but a field of study is often
     written with more than bare letters: "هندسة - اتصالات", "تجارة / محاسبة",
     "علوم (كيمياء)", a hamza or madda form, a Persian-keyboard ی or ک, a
     tatweel. The old rule allowed only the core letters split by single
     spaces and refused all of those. What matters is that it is Arabic:
     at least one Arabic letter and no Latin letters. */
  if (v.education_field && touched('education_field', v.education_field) &&
      (/[A-Za-z]/.test(v.education_field) || !/[\u0621-\u064a\u0671-\u06d3]/.test(v.education_field))) {
    problems.push('Education field must be written in Arabic.')
  }

  /* Arabic, with the digits and punctuation an address needs -- building
     numbers, "١٢ ش التحرير، الدقي - الجيزة" -- but no Latin letters: it is
     printed as written in an Arabic contract. */
  if (v.address && touched('address', v.address) && /[A-Za-z]/.test(v.address)) {
    problems.push('Address must be written in Arabic.')
  }

  /* The secondary contact's name and relationship, in Arabic: both print
     on the social status declaration. The name used to carry the
     relationship in brackets; that now has its own field, so brackets are
     no longer part of the rule. Checked only when changed, so a record
     saved under the old rule is not refused for it. */
  for (const [key, label] of [['secondary_mobile_name', 'Secondary contact name'],
                              ['secondary_contact_relation', 'Secondary contact relationship']]) {
    if (v[key] && touched(key, v[key]) && (!/^[ء-ْ ]+$/.test(v[key]) || !/[ء-ْ]/.test(v[key]))) {
      problems.push(`${label} must be Arabic letters only.`)
    }
  }

  if (v.national_id && !/^[23]\d{13}$/.test(v.national_id)) {
    problems.push('ID No. must be 14 numbers, starting with 2 or 3.')
  }

  for (const [key, label] of [['company_mobile', 'Company mobile'],
                              ['personal_mobile', 'Personal mobile'],
                              ['secondary_mobile', 'Secondary contact mobile']]) {
    if (v[key] && !validMobile(v[key])) {
      problems.push(`${label} must be 11 digits starting with 0, as 000-0000-0000.`)
    }
  }

  for (const [key, [low, high]] of Object.entries(WAGE_LIMITS)) {
    const label = key === 'si_basic_wage' ? 'S.I. basic wage' : 'S.I. gross wage'
    if (v[key] == null || !touched(key, v[key])) continue
    if (v[key] < low || v[key] > high) {
      problems.push(`${label} must be between ${low.toLocaleString('en-US')} and ${high.toLocaleString('en-US')}.`)
    }
  }

  for (const field of EDITABLE) {
    if (field.type === 'date' && v[field.key] === BAD_DATE) {
      problems.push(`${field.label} is not a real date. Write it as dd-mmm-yyyy, for example 15-Jan-2026.`)
    }
    if (field.type === 'monthyear' && v[field.key] === BAD_DATE) {
      problems.push(`${field.label} is not a real month. Write it as mm/yy, for example 03/19.`)
    }
  }

  /* Reserve service and a postponement both run out, so they need the
     date it happens. Plain Served does not. */
  if (MILITARY_WITH_EXPIRY.includes(v.military_service) && blank(v.military_service_expiry)) {
    problems.push(`Military service expiry is required when military service is ${v.military_service}.`)
  }

  /* A card is issued before it expires, and not in a month still to come. */
  const issued = v.id_issue_date
  if (issued && issued !== BAD_DATE) {
    const now = new Date()
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
    if (issued > thisMonth) {
      problems.push('ID issue date cannot be in the future.')
    } else if (v.id_expiry_date && v.id_expiry_date !== BAD_DATE && issued >= v.id_expiry_date) {
      problems.push('ID issue date must be before the ID expiry date.')
    }
  }

  return problems
}

$('saveBtn').addEventListener('click', async () => {
  $('formError').hidden = true
  $('formNotice').hidden = true

  const values = readForm()
  const problems = validate(values)
  if (problems.length) {
    const el = $('formError')
    el.textContent = problems.join(' ')
    el.hidden = false
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    return
  }

  const btn = $('saveBtn')
  btn.disabled = true
  btn.textContent = 'Saving…'
  try {
    // The foreign key would refuse an invented code anyway, but it would
    // do so after the save, naming a constraint. Checking first means the
    // message arrives before the work is lost and says what is wrong.
    if (values.si_code) {
      const { data: known, error: lookupError } = await supabase
        .from('si_codes').select('code').eq('code', values.si_code).maybeSingle()
      if (lookupError) throw lookupError
      if (!known) {
        throw new Error(
          `S.I. code ${values.si_code} is not in the official list. Pick one from the suggestions — typing the title searches it.`,
        )
      }
    }

    /* The session is the thing most likely to have gone stale by now.
       A new employee is thirty-odd mandatory fields, and the access
       token behind every request has a life of its own. If it lapsed
       while the form was being filled, PostgREST runs the insert as
       anon -- a role this database grants nothing -- and Postgres
       answers "permission denied for table employees": a message about
       privileges for what is really an expired sign-in, shown to
       somebody who has every right to be here.

       getSession renews the token when it can, so asking now either
       fixes it quietly or proves there is nobody signed in. Either way
       it happens before the write, with everything typed still on
       screen. */
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) {
      throw new Error(
        'Your sign-in expired while this form was open, so the database refused the save. ' +
        'Nothing you have typed is lost — open iEnergy Home in another tab, sign in, ' +
        'then come back and press Save again.',
      )
    }

    let saved
    if (current?.id) {
      const { data, error } = await supabase
        .from('employees').update(values).eq('id', current.id).select('id').single()
      if (error) throw error
      saved = data
    } else {
      // Role is left at its default of no_access on purpose: creating a
      // personnel record is not the same as granting somebody access, and
      // the database refuses an elevated role from anyone but a super
      // admin in any case.
      const { data, error } = await supabase
        .from('employees').insert(values).select('id').single()
      if (error) throw error
      saved = data
    }
    resetSearchPool()
    const notice = $('formNotice')
    notice.textContent = current?.id ? 'Saved.' : 'Employee created.'
    notice.hidden = false
    await loadTotals()
    await openEmployee(saved.id)
  } catch (err) {
    const el = $('formError')
    el.textContent = friendlyError(err)
    el.hidden = false
  } finally {
    btn.disabled = false
    btn.textContent = 'Save'
  }
})

/** Constraint names mean nothing to the person reading them. */
function friendlyError(err) {
  const message = err?.message ?? String(err)
  const named = {
    employees_renewals_range: 'Renewals must be a whole number from 0 to 50.',
    employees_code_key: 'That employee code is already used by someone else.',
    employees_national_id_uq: 'That ID number is already on another employee.',
    employees_code_min_six_digits: `Code must be at least 6 digits (${MIN_CODE} or above).`,
    employees_code_band: 'Code must be exactly 6 numbers starting with 2 (200000 to 299999).',
    employees_national_id_format: 'ID No. must be 14 numbers, starting with 2 or 3.',
    employees_arabic_name_script: 'Arabic name must not contain Latin letters or digits.',
    employees_weekend_valid: 'Weekend must be Friday + Saturday, or Friday only.',
    employees_company_mobile_format: 'Company mobile must look like 000-0000-0000.',
    employees_personal_mobile_format: 'Personal mobile must look like 000-0000-0000.',
    employees_secondary_mobile_format: 'Secondary mobile must look like 000-0000-0000.',
    employees_si_basic_wage_range: 'S.I. basic wage is outside the range set on the Settings page.',
    employees_si_gross_wage_range: 'S.I. gross wage is outside the range set on the Settings page.',
    employees_si_code_fkey: 'That S.I. code is not in the official list.',
    employees_military_service_valid: 'Military service must be Served, Served-Reserve Forces, Postponed or Exempted.',
    employees_marital_status_valid: 'Marital status must be Single, Married or Divorced.',
    employees_religion_valid: 'Religion must be Muslim or Christian.',
    employees_name_unique_idx: 'Another employee already has that name.',
    employees_email_lower_idx: 'Another employee already has that email.',
    employees_si_no_unique_idx: 'Another employee already has that S.I. number.',
  }
  for (const [key, text] of Object.entries(named)) if (message.includes(key)) return text
  if (message.includes('renewals') && (err?.code === 'PGRST204' || err?.code === '42703')) {
    return 'The database update for Renewals is not installed yet. Ask the administrator to apply it, then save again.'
  }
  if (message.includes('row-level security')) {
    return 'Your account is not allowed to change employee records.'
  }
  /* Postgres says "permission denied for table employees" when the role
     making the request holds no privilege on it. A signed-in admin
     always does, so in practice this is a request that arrived without
     a usable token and ran as anon. Saying so beats repeating a
     sentence about table privileges at somebody who has them. */
  if (message.includes('permission denied')) {
    return 'The database refused that. Your sign-in has most likely expired — open iEnergy Home ' +
      'in another tab, sign in, then press Save again. Nothing you have typed is lost.'
  }
  return message
}

/* ------------------------------------------------------------------ */

start().catch((err) => showAuthError(err.message))

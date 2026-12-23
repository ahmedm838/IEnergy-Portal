/* Payroll Transfer.

   The upload carries Code, English Name, ID No., S.I. No., Bank Acc. No.,
   Basic Salary and Medical Insurance. Code, English name,
   ID No. and S.I. No. are checked against the employee record and every
   difference is listed as a mismatch. Bank accounts come only from the upload;
   the portal does not keep them. Everything else comes
   from the portal for the chosen payroll period (21st to 20th, the same cycle
   as the Attendance Tracker):
     - the employee record: English and Arabic name, title, S.I. number
       and S.I. basic wage;
     - the Attendance Tracker period report: allowances, incentive, bonus,
       overtime, deducted days, late hours, penalties, variables and salary
       advances;
     - the Settings page: tax table, S.I. shares, personal exemption and the
       late grace, through payroll-calc.js (the Salary Calculator's formulas).

   The page builds the payroll sheet, the bank transfer sheet and the payroll
   debit order letter for the transfer total. The upload is held only in the
   workspace's memory; nothing is saved.

   Payroll taxes drafts already filed this year (01 ... 12 for the monthly
   drafts, 01-1, 01-2 ... for additional ones) come from the ETA payroll portal. The month's
   salary tax is then worked out year to date from them (tax-drafts.js) and
   replaces the Taxes row of the payroll formulas, so net, paid, the
   transfer sheet and the taxes draft all follow it. They are held in the
   workspace's memory the same way. */

const { num, computeMonth, settings } = window.PAYROLL;
const state = window.BankFormsMemory.payrollTransfer || (window.BankFormsMemory.payrollTransfer =
  { salaries: null, upload: null, portal: null, periodKey: '', rows: [], mismatches: [], choices: {}, debit: {} });
if (!state.drafts) state.drafts = { files: [], use: true };
const TD = window.TAX_DRAFTS;
/* drafts kept from before are read again by name, so one saved as "01-1"
   counts as January's first additional draft, not a second monthly one */
state.drafts.files = state.drafts.files.filter(f => {
  const named = TD.parseName(f.name);
  if (named) Object.assign(f, named);
  return !!named;
}).sort(TD.fileOrder);

const $ = id => document.getElementById(id);
const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
const money = n => (Math.abs(n) < 0.005 ? 0 : n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const codeKey = v => { const s = String(v ?? '').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)); return /^\d+$/.test(s) ? String(Number(s)) : s; };
const clean = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');

/* ---------- payroll period ---------- */
const CYCLE_START = 21;
const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dmy = iso => iso.split('-').reverse().join('-');
function periodAt(delta){
  const now = new Date();
  const month = now.getMonth() + (now.getDate() >= CYCLE_START ? 1 : 0) + delta;
  const from = new Date(now.getFullYear(), month - 1, CYCLE_START);
  const to = new Date(now.getFullYear(), month, CYCLE_START - 1);
  return { from: isoDate(from), to: isoDate(to), end: to,
    label: to.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) };
}
function fillPeriods(){
  const sel = $('periodSelect');
  for (let delta = 0; delta >= -12; delta--){
    const p = periodAt(delta);
    const o = new Option(`${p.label} (${dmy(p.from)} → ${dmy(p.to)})`, `${p.from}|${p.to}`);
    o.dataset.label = p.label;
    sel.add(o);
  }
  // the latest period that has ended: the one paid this month
  sel.value = state.periodKey || `${periodAt(-1).from}|${periodAt(-1).to}`;
}
function currentPeriod(){
  const opt = $('periodSelect').selectedOptions[0];
  const [from, to] = opt.value.split('|');
  return { from, to, label: opt.dataset.label, key: opt.value };
}

/* ---------- portal data ---------- */
const n0 = v => Number(v || 0);
function portalPerson(r){
  return {
    id: r.employee_id || r.id, code: codeKey(r.code), nameEn: r.name || '', nameAr: r.arabic_name || '',
    title: r.title || '', si: r.si_no || '', siBasic: r.si_basic_wage == null ? null : Number(r.si_basic_wage),
    siGross: r.si_gross_wage == null ? null : Number(r.si_gross_wage), siDate: r.si_date || '', siTitle: r.si_title || '',
    nationalId: r.national_id || '', mobile: r.personal_mobile || '',
    status: r.status_name || '',
    inReport: !!r.in_report,
    allowances: n0(r.total_allowances), incentive: n0(r.incentive), bonus: n0(r.bonus),
    salaryAdjustment: n0(r.adjustments), overtimeHours: n0(r.overtime), lateHours: n0(r.late_hours),
    deductionDays: n0(r.deducted_days), penaltiesDays: n0(r.absence_penalties_only) + n0(r.other_penalties),
    adjustmentDays: n0(r.adjusted_days), adjustmentHours: n0(r.adjusted_hours), advance: n0(r.salary_advance),
  };
}

/* Until the payroll_transfer_data database function is in place, an admin
   or super admin can still load what their own rights let them read. */
async function loadFallback(supabase, per){
  const [emps, statuses, report] = await Promise.all([
    supabase.from('employees').select('id, code, name, arabic_name, title, si_no, si_basic_wage, si_gross_wage, si_date, si_code, national_id, personal_mobile, status_id, is_active').eq('is_active', true).order('code'),
    supabase.from('employee_statuses').select('id, in_payroll'),
    supabase.rpc('report_monthly', { p_from: per.from, p_to: per.to, p_meal_rate: null, p_site_id: null }),
  ]);
  if (emps.error) throw emps.error;
  if (report.error) throw report.error;
  // only the codes in use: the whole table is far past the API's 1,000-row limit
  const codes = [...new Set((emps.data || []).map(e => e.si_code).filter(Boolean))];
  const siCodes = codes.length ? await supabase.from('si_codes').select('code, title').in('code', codes) : { data: [] };
  const out = new Map((statuses.data || []).filter(s => s.in_payroll === false).map(s => [s.id, true]));
  const byId = new Map((report.data || []).map(r => [String(r.employee_id), r]));
  const siTitle = new Map((siCodes.data || []).map(c => [String(c.code), c.title]));
  return (emps.data || []).filter(e => !out.has(e.status_id)).map(e => {
    const r = byId.get(String(e.id));
    return Object.assign({}, r || {}, e, { employee_id: e.id, in_report: !!r, si_title: siTitle.get(String(e.si_code)) || '' });
  });
}

/* People in the salary list who are not active employees in payroll may still
   have a record (someone who left, or is on a status outside payroll). Their
   standing details -- Arabic name, ID, mobile, S.I. -- are read from it; the
   month's attendance is not. */
async function loadExtras(){
  if (!state.salaries || !state.portal) return;
  const known = new Set(state.portal.people.map(e => e.code));
  const extras = state.extras || (state.extras = {});
  const codes = [...new Set(state.salaries.map(u => u.code))].filter(c => !known.has(c) && !(c in extras));
  if (!codes.length) return;
  try {
    const supabase = await window.PAYROLL.client();
    const { data, error } = await supabase.from('employees')
      .select('code, name, arabic_name, title, si_no, si_basic_wage, si_gross_wage, si_date, si_code, national_id, personal_mobile')
      .in('code', codes.map(Number));
    if (error) throw error;
    const siCodes = [...new Set((data || []).map(e => e.si_code).filter(Boolean))];
    const titles = siCodes.length ? await supabase.from('si_codes').select('code, title').in('code', siCodes) : { data: [] };
    const title = new Map((titles.data || []).map(c => [String(c.code), c.title]));
    codes.forEach(c => { extras[c] = null; });
    (data || []).forEach(e => { extras[codeKey(e.code)] = portalPerson(Object.assign({}, e, { si_title: title.get(String(e.si_code)) || '' })); });
    refresh();
  } catch(e){ /* not readable with this account: the list's own details are used */ }
}

/* Each payroll employee's status name by code (the payroll taxes draft
   treats consultants apart). The payroll_statuses database function answers
   for every employee; until it is installed, the employee records and
   statuses this account can read are used. A failure only leaves the
   statuses blank. */
async function loadStatuses(supabase){
  const out = new Map();
  try {
    const res = await supabase.rpc('payroll_statuses');
    if (!res.error){
      (res.data || []).forEach(r => out.set(codeKey(r.code), r.status_name || ''));
      return out;
    }
    const [emps, statuses] = await Promise.all([
      supabase.from('employees').select('code, status_id').eq('is_active', true),
      supabase.from('employee_statuses').select('id, name'),
    ]);
    const name = new Map((statuses.data || []).map(s => [s.id, s.name || '']));
    (emps.data || []).forEach(e => out.set(codeKey(e.code), name.get(e.status_id) || ''));
  } catch (_){ /* statuses stay blank */ }
  return out;
}

/* Each employee's department and sector by code, for the printed payslips.
   The payroll_departments database function answers for every employee;
   until it is installed, what this account can read is used. A failure
   only leaves them blank on the payslip. */
async function loadDepartments(supabase){
  const out = new Map();
  try {
    const res = await supabase.rpc('payroll_departments');
    if (!res.error){
      (res.data || []).forEach(r => out.set(codeKey(r.code), { department: r.department || '', sector: r.sector || '' }));
      return out;
    }
    const [emps, deps, secs] = await Promise.all([
      supabase.from('employees').select('code, department_id'),
      supabase.from('departments').select('id, name, sector_id'),
      supabase.from('sectors').select('id, name'),
    ]);
    const sector = new Map((secs.data || []).map(x => [x.id, x.name || '']));
    const dept = new Map((deps.data || []).map(d => [d.id, d]));
    (emps.data || []).forEach(e => {
      const d = dept.get(e.department_id);
      out.set(codeKey(e.code), { department: d ? d.name || '' : '', sector: d ? sector.get(d.sector_id) || '' : '' });
    });
  } catch (_){ /* left blank */ }
  return out;
}

let loadToken = 0;
async function loadPortal(){
  const per = currentPeriod(), token = ++loadToken;
  if (state.periodKey !== per.key){ state.choices = {}; state.payslipPicks = new Set(); }
  state.periodKey = per.key;
  state.portal = null; state.portalNote = '';
  $('portalState').textContent = `Loading ${per.label} from the portal…`;
  refresh();
  try {
    const supabase = await window.PAYROLL.client();
    if (!settings.loaded) await window.PAYROLL.loadSettings().catch(() => { state.settingsNote = 'Could not read the Settings page; the built-in tax table and S.I. shares are used.'; });
    let rows, note = '';
    const res = await supabase.rpc('payroll_transfer_data', { p_from: per.from, p_to: per.to });
    if (res.error){
      if (!/payroll_transfer_data|PGRST202|42883|does not exist|schema cache/i.test(res.error.message + ' ' + res.error.code)) throw res.error;
      rows = await loadFallback(supabase, per);
      note = ' The payroll database update is not installed yet, so only the employees you can see are loaded.';
    } else rows = res.data || [];
    const [statuses, departments] = await Promise.all([loadStatuses(supabase), loadDepartments(supabase)]);
    if (token !== loadToken) return;
    state.departments = departments;
    rows.forEach(r => { if (!r.status_name) r.status_name = statuses.get(codeKey(r.code)) || ''; });
    state.portal = { period: per, people: rows.map(portalPerson) };
    loadExtras();
    state.portalNote = note;
    const withReport = state.portal.people.filter(p => p.inReport).length;
    $('portalState').textContent = `${state.portal.people.length} active employees in payroll, ${withReport} with attendance or variables in ${per.label} (${dmy(per.from)} → ${dmy(per.to)}).` + note;
  } catch (err){
    if (token !== loadToken) return;
    $('portalState').textContent = 'Could not load from the portal: ' + (err && err.message ? err.message : err);
  }
  refresh();
}

/* ---------- the upload: Code, Name, Basic Salary, Medical Insurance ---------- */
const readBook = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onerror = () => reject(new Error('could not read ' + file.name));
  r.onload = () => {
    try { resolve(XLSX.read(new Uint8Array(r.result), { type: 'array' })); }
    catch(e){ reject(new Error(file.name + ' is not a workbook this can read')); }
  };
  r.readAsArrayBuffer(file);
});
const grid = ws => XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
const label = v => String(v || '').toLowerCase().replace(/[^a-z0-9ء-ي]/g, '');
const UPLOAD_COLUMNS = {
  code:  ['Code', 'Employee Code', 'الكود', 'كود'],
  name:  ['English Name', 'Name', 'Employee Name', 'Name (English)', 'الاسم', 'الاسم بالكامل'],
  nationalId: ['ID No.', 'ID No', 'ID Number', 'National ID', 'National ID No.', 'الرقم القومي'],
  siNo:  ['S.I. No.', 'SI No.', 'SI No', 'S.I. No', 'Social Insurance No.', 'Insurance No.', 'الرقم التأميني'],
  nameAr: ['Arabic Name', 'Name (Arabic)', 'الاسم بالعربي', 'الاسم بالعربية'],
  basic: ['Basic Salary', 'Basic', 'Basic Gross Salary', 'Gross Salary', 'الأجر الأساسي', 'الراتب الأساسي', 'الأجر الشامل الأساسي'],
  medical: ['Medical Insurance', 'Medical', 'التأمين الطبي', 'التأمين الطبي الخاص'],
  net: ['Net Salary', 'Net Pay', 'Net', 'صافي الراتب', 'صافي المرتب', 'الصافي'],
  bank: ['Bank Acc. No.', 'Bank Account', 'Bank Account No.', 'Account Number', 'Account No.', 'رقم الحساب البنكي', 'رقم الحساب'],
};
/* Medical insurance may be blank (zero), but a list without that column
   at all is refused, so nobody pays out a month with
   the deductions silently missing. The bank account is the only place the
   transfer sheet's account comes from. The Arabic name column is optional:
   it names someone the portal does not have, or lacks an Arabic name for. */
const OPTIONAL_UPLOAD = new Set(['nameAr', 'medical']);
/* Digits only, Arabic-Indic digits read as Western: "29001011234567",
   "٢٩٠٠..." and "2900-1011-234567" all compare the same. */
const digitsOf = v => String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '');
function readSalaries(wb){
  let found = null;
  for (const sheet of wb.SheetNames){
    const rows = grid(wb.Sheets[sheet]);
    const head = rows.slice(0, 30).findIndex(row => {
      const labels = row.map(label);
      return UPLOAD_COLUMNS.code.some(n => labels.includes(label(n))) && UPLOAD_COLUMNS.basic.some(n => labels.includes(label(n)));
    });
    if (head !== -1){ found = { rows, head }; break; }
  }
  if (!found) throw new Error('No header row with Code and Basic Salary was found.');
  const { rows, head } = found, labels = rows[head].map(label), col = {};
  for (const [key, names] of Object.entries(UPLOAD_COLUMNS)){
    col[key] = labels.findIndex(l => names.some(n => label(n) === l));
    if (col[key] === -1 && !OPTIONAL_UPLOAD.has(key)) throw new Error('The salary list is missing column: ' + names[0]);
  }
  const people = [];
  for (const r of rows.slice(head + 1)){
    const code = codeKey(r[col.code]);
    if (!/^\d+$/.test(code)) continue;          // totals and blank rows
    people.push({ code, nameEn: String(r[col.name] ?? '').trim(),
      nationalId: digitsOf(r[col.nationalId]), nationalIdRaw: String(r[col.nationalId] ?? '').trim(),
      siNo: digitsOf(r[col.siNo]), siNoRaw: String(r[col.siNo] ?? '').trim(),
      nameAr: col.nameAr === -1 ? '' : String(r[col.nameAr] ?? '').replace(/\s+/g, ' ').trim(), basicRaw: r[col.basic], basic: num(r[col.basic]),
      medicalRaw: col.medical === -1 ? '' : r[col.medical], medical: col.medical === -1 ? 0 : num(r[col.medical]),
      netRaw: r[col.net], net: round2(num(r[col.net])),
      bank: col.bank === -1 ? '' : String(r[col.bank] ?? '').replace(/\s+/g, '').trim(), seq: people.length });
  }
  if (!people.length) throw new Error('No employee rows were found in the salary list.');
  return people;
}

/* ---------- putting the month together ---------- */
/* A usable bank account has at least one non-zero digit. */
const hasAccount = bank => /[1-9١-٩]/.test(String(bank || ''));
const MIN_BASIC = 5500;
const blankPerson = code => ({ id: null, code, nameEn: '', nameAr: '', title: '', si: '', siBasic: null, siGross: null,
  siDate: '', siTitle: '', nationalId: '', mobile: '', inReport: false, allowances: 0, incentive: 0, bonus: 0,
  salaryAdjustment: 0, overtimeHours: 0, lateHours: 0, deductionDays: 0, penaltiesDays: 0, adjustmentDays: 0,
  adjustmentHours: 0, advance: 0 });
const notNumber = raw => { const t = String(raw ?? '').replace(/,/g, '').trim(); return t !== '' && t !== '-' && !isFinite(Number(t)); };

/* The year-to-date tax, when drafts are uploaded and in use: the month
   being paid is the month the period ends in. */
let draftIndex = null;
const payrollMonth = () => Number((state.portal ? state.portal.period.to : currentPeriod().to).split('-')[1]);
const draftsInUse = () => state.drafts.use && state.drafts.files.some(f => TD.usage(f, payrollMonth()).used);
function rebuildDraftIndex(){
  draftIndex = draftsInUse() ? TD.buildIndex(state.drafts.files, payrollMonth(), settings) : null;
}

function compute(up, emp){
  let ytd = null;
  const overrides = draftIndex ? { taxes: scope => {
    const hist = TD.find(draftIndex, emp.code, (up && up.nationalId) || emp.nationalId, (up && up.siNo) || emp.si);
    ytd = TD.monthTax(hist, scope.taxable, payrollMonth(), 30, settings);
    return ytd.tax;
  } } : undefined;
  const p = {
    basic: up.basic, insurableBase: emp.siBasic || 0, siGross: emp.siGross || 0,
    allowances: emp.allowances, incentive: emp.incentive, bonus: emp.bonus,
    overtimeHours: emp.overtimeHours, deductionDays: emp.deductionDays, lateHours: emp.lateHours,
    penaltiesDays: emp.penaltiesDays, adjustmentDays: emp.adjustmentDays, adjustmentHours: emp.adjustmentHours,
    salaryAdjustment: emp.salaryAdjustment, medicalInsurance: up.medical, advanceLoan: emp.advance,
  };
  const r = computeMonth(p, overrides);
  return { p, r, ytd };
}

/* The net salary typed in the salary list: it is what the transfer sheet
   and the debit order pay (the payroll sheet keeps the portal's figures).
   Left blank, the payroll calculation's paid salary is paid instead. */
const netBlank = up => { const t = String(up.netRaw ?? '').replace(/,/g, '').trim(); return t === '' || t === '-'; };
const netCheck = up => netBlank(up) ? ''
  : notNumber(up.netRaw) ? `Net salary is not a number: "${up.netRaw}"`
  : !(up.net > 0) ? `Net salary must be more than 0: "${up.netRaw}"` : '';
/* The transfer sheet is the only place amounts are rounded: up to the
   whole pound. The payroll sheet shows the calculation unrounded. */
const transferAmount = x => Math.ceil((netBlank(x.up) ? x.r.paid : x.up.net) - 1e-9);

/* ID No. and S.I. No.: the list's own shape, repeats inside the list, and
   the employee record (when there is one) must agree. */
let idCounts = {}, siCounts = {};
function identityChecks(up, emp){
  const out = [];
  if (!up.nationalId) out.push(up.nationalIdRaw ? `ID No. is not a number in the salary list: "${up.nationalIdRaw}"` : 'ID No. is missing in the salary list');
  else {
    if (!/^[23]\d{13}$/.test(up.nationalId)) out.push(`ID No. in the salary list is not 14 numbers starting with 2 or 3: "${up.nationalIdRaw}"`);
    if (idCounts[up.nationalId] > 1) out.push('Same ID No. is used by more than one employee in the salary list');
    if (emp){
      const portalId = digitsOf(emp.nationalId);
      if (!portalId) out.push('ID No. is missing in the portal');
      else if (portalId !== up.nationalId) out.push(`ID No. is different: portal ${portalId}, salary list ${up.nationalId}`);
    }
  }
  const portalSi = emp ? digitsOf(emp.si) : '';
  if (!up.siNo){
    if (up.siNoRaw) out.push(`S.I. No. is not a number in the salary list: "${up.siNoRaw}"`);
    else if (portalSi) out.push(`S.I. No. is missing in the salary list (portal ${portalSi})`);
  } else {
    if (siCounts[up.siNo] > 1) out.push('Same S.I. No. is used by more than one employee in the salary list');
    if (emp){
      if (!portalSi) out.push(`S.I. No. is missing in the portal (salary list ${up.siNo})`);
      else if (portalSi !== up.siNo) out.push(`S.I. No. is different: portal ${portalSi}, salary list ${up.siNo}`);
    }
  }
  return out;
}

/* Clean rows go into both sheets. A mismatched row goes into a sheet only
   when it is ticked for it; nothing ticked, neither. */
function build(){
  state.rows = []; state.mismatches = [];
  rebuildDraftIndex();
  if (!state.salaries || !state.portal) return;
  const choice = key => state.choices[key] || { payroll: false, transfer: false };
  const push = (up, emp, inPayroll, inTransfer) => {
    const { p, r, ytd } = compute(up, emp);
    state.rows.push({ up, emp, p, r, ytd, inPayroll, inTransfer });
  };
  const mismatch = (source, who, reason, up, emp) => {
    const key = source + '|' + (up ? up.code : '') + '|' + (emp ? emp.code : '');
    let canPayroll = !!(up && emp && up.basic > 0), gross = null;
    if (canPayroll){ gross = compute(up, emp).r.gross; if (gross < 0) canPayroll = false; }
    const canTransfer = canPayroll && hasAccount(emp.bank) && !!emp.nameAr && !netCheck(up);
    const m = { key, source, code: who.code, name: who.nameEn, bank: up ? up.bank : '', reason, canPayroll, canTransfer,
      nationalId: up ? up.nationalIdRaw : (emp ? emp.nationalId : ''), siNo: up ? up.siNoRaw : (emp ? emp.si : ''),
      why: !up ? 'No basic salary in the upload' : !(up.basic > 0) ? 'No basic salary in the upload' : gross < 0 ? 'Gross salary is negative' : '' };
    state.mismatches.push(m);
    if (canPayroll){
      const c = choice(key), inPayroll = !!c.payroll, inTransfer = !!c.transfer && canTransfer;
      if (inPayroll || inTransfer) push(up, emp, inPayroll, inTransfer);
    }
  };

  const portal = new Map(state.portal.people.map(e => [e.code, e]));
  // the account paid into comes from the salary list only
  const bankCounts = {};
  state.salaries.forEach(u => { if (hasAccount(u.bank)) bankCounts[u.bank] = (bankCounts[u.bank] || 0) + 1; });
  const counts = {};
  state.salaries.forEach(u => { counts[u.code] = (counts[u.code] || 0) + 1; });
  idCounts = {}; siCounts = {};
  new Map(state.salaries.map(u => [u.code, u])).forEach(u => {
    if (u.nationalId) idCounts[u.nationalId] = (idCounts[u.nationalId] || 0) + 1;
    if (u.siNo) siCounts[u.siNo] = (siCounts[u.siNo] || 0) + 1;
  });
  const uploadCodes = new Set(state.salaries.map(u => u.code));
  const unmatched = state.portal.people.filter(e => !uploadCodes.has(e.code));
  const claimed = new Set(), seen = new Set();

  for (const up of state.salaries){
    if (seen.has(up.code)) continue;
    seen.add(up.code);
    let emp = portal.get(up.code);
    const reasons = [];
    if (!emp){
      const other = unmatched.find(e => !claimed.has(e.code) && up.nationalId && digitsOf(e.nationalId) === up.nationalId)
        || unmatched.find(e => !claimed.has(e.code) && e.nameEn && clean(e.nameEn) === clean(up.nameEn));
      if (!other){
        // not an active employee: paid on the list's figures alone, with no
        // attendance, variables or insurance from the portal
        const record = state.extras && state.extras[up.code];
        const outsider = Object.assign(blankPerson(up.code), record ? {
            nameEn: record.nameEn, nameAr: record.nameAr, title: record.title, si: record.si, siBasic: record.siBasic,
            siGross: record.siGross, siDate: record.siDate, siTitle: record.siTitle, nationalId: record.nationalId, mobile: record.mobile } : {},
          { nameEn: (record && record.nameEn) || up.nameEn, nameAr: (record && record.nameAr) || up.nameAr, bank: up.bank, outsider: true,
            nationalId: (record && record.nationalId) || up.nationalId, si: (record && record.si) || up.siNo });
        const why = [record ? 'Not active in payroll in the portal (details from their record; no attendance or variables)' : 'Not an employee in the portal (no attendance, variables or insurance)'];
        if (!hasAccount(up.bank)) why.push(up.bank ? `Bank account is not valid in the salary list: "${up.bank}"` : 'Bank account is missing in the salary list');
        else if (bankCounts[up.bank] > 1) why.push('Same bank account is used by more than one employee');
        if (!outsider.nameAr) why.push('Arabic name is missing in the salary list');
        why.push(...identityChecks(up, record));
        if (!(up.basic > 0)) why.push('Basic salary is missing');
        if (netCheck(up)) why.push(netCheck(up));
        mismatch('Salary list', up, why.join('; '), up, outsider);
        continue;
      }
      claimed.add(other.code);
      emp = other;
      reasons.push(`Code is different: portal ${other.code}, salary list ${up.code}`);
    }
    if (counts[up.code] > 1) reasons.push('Code appears more than once in the salary list');
    if (!up.nameEn) reasons.push('English name is missing in the salary list');
    else if (emp.nameEn && clean(up.nameEn) !== clean(emp.nameEn)) reasons.push(`English name is different: portal "${emp.nameEn}", salary list "${up.nameEn}"`);
    reasons.push(...identityChecks(up, emp));
    if (!(up.basic > 0)) reasons.push(String(up.basicRaw ?? '').trim() ? `Basic salary is not a number: "${up.basicRaw}"` : 'Basic salary is missing');
    else if (up.basic < MIN_BASIC) reasons.push(`Basic salary is below ${MIN_BASIC.toLocaleString('en-US')}`);
    for (const [raw, value, name] of [[up.medicalRaw, up.medical, 'Medical insurance']]){
      if (notNumber(raw)) reasons.push(`${name} is not a number: "${raw}"`);
      else if (value < 0) reasons.push(`${name} is negative`);
    }
    if (emp.siBasic == null || !(emp.siBasic > 0)) reasons.push('S.I. basic wage is missing in the portal (no insurance is taken)');
    else if (emp.siBasic < settings.siMin || emp.siBasic > settings.siMax) reasons.push(`S.I. basic wage ${emp.siBasic.toLocaleString('en-US')} is outside the Settings range ${settings.siMin.toLocaleString('en-US')} – ${settings.siMax.toLocaleString('en-US')}`);
    emp = Object.assign({}, emp, { bank: up.bank, nameAr: emp.nameAr || up.nameAr });
    if (!hasAccount(emp.bank)) reasons.push(emp.bank ? `Bank account is not valid in the salary list: "${emp.bank}"` : 'Bank account is missing in the salary list');
    else if (bankCounts[emp.bank] > 1) reasons.push('Same bank account is used by more than one employee');
    if (!emp.nameAr) reasons.push('Arabic name is missing in the portal and the salary list');
    if (netCheck(up)) reasons.push(netCheck(up));
    if (!emp.inReport) reasons.push(`No attendance or variables in ${state.portal.period.label}`);
    if (up.basic > 0 && compute(up, emp).r.gross < 0) reasons.push('Gross salary is negative');
    if (reasons.length){ mismatch('Portal & salary list', emp, reasons.join('; '), up, emp); continue; }
    push(up, emp, true, true);
  }
  unmatched.forEach(emp => {
    if (!claimed.has(emp.code)) mismatch('Portal', emp, 'Active in the portal but not in the salary list (no basic salary)', null, emp);
  });
  // the salary list's own order
  // both tables: highest net salary first; equal nets keep the list's order
  state.rows.sort((a, b) => (b.r.net - a.r.net) || (a.up.seq - b.up.seq));
}

const payrollRows = () => state.rows.filter(r => r.inPayroll);

/* ---------- tables: what is shown is what is exported ---------- */
const siDateText = iso => /^\d{4}-\d{2}-\d{2}/.test(String(iso)) ? String(iso).slice(0, 10).split('-').reverse().join('/') : (iso || '');
const PAYROLL_COLS = [
  // first, in the order asked for
  ['الكود', 'Code',                         x => x.emp.code,           'text'],
  ['الاسم بالعربي', 'Arabic Name',          x => x.emp.nameAr,         'ar'],
  ['الرقم القومي', 'ID No.',                x => x.emp.nationalId,     'text'],
  ['رقم الموبايل', 'Mobile No.',            x => x.emp.mobile,         'text'],
  ['المسمى التأميني', 'S.I. Title',         x => x.emp.siTitle,        'ar'],
  ['الرقم التأميني', 'S.I. No.',            x => x.emp.si,             'text'],
  ['تاريخ التأمين', 'S.I. Date',            x => siDateText(x.emp.siDate), 'text'],
  ['الأجر الشامل التأميني', 'S.I. Gross Wage', x => x.emp.siGross || 0, 'num'],
  ['البدلات التأمينية', 'S.I. Allowances (S.I. Gross − S.I. Basic)', x => x.emp.siGross ? x.emp.siGross - (x.emp.siBasic || 0) : 0, 'num'],
  ['أجر الاشتراك التأميني', 'S.I. Basic Wage', x => x.p.insurableBase, 'num'],
  ['الأجر الأساسي', 'Basic Salary',         x => x.p.basic,            'num'],
  // then the rest of the payroll
  ['البدلات', 'Allowances',                 x => x.p.allowances,       'num'],
  ['الحافز', 'Incentive',                   x => x.p.incentive,        'num'],
  ['مكافأة', 'Bonus',                       x => x.p.bonus,            'num'],
  ['ساعات الوقت الإضافي', 'Overtime Hours', x => x.p.overtimeHours,    'qty'],
  ['قيمة الوقت الإضافي', 'Overtime Value',  x => x.r.overtimeValue,    'num'],
  ['إجمالي الإضافات', 'Total Additions',    x => x.r.totalAdditions,   'num'],
  ['أيام التسوية', 'Adjusted Days',         x => x.p.adjustmentDays,   'qty'],
  ['ساعات التسوية', 'Adjusted Hours',       x => x.p.adjustmentHours,  'qty'],
  ['تسوية الراتب', 'Salary Adjustment',     x => x.p.salaryAdjustment, 'num'],
  ['إجمالي المتغيرات', 'Total Variables',   x => x.r.totalVariables,   'num'],
  ['الأجر الشامل', 'Gross Salary',          x => x.r.gross,            'num'],
  ['حصة الموظف في التأمينات', 'S.I. Emp. Share', x => x.r.siEmployee, 'num'],
  ['حصة الشركة في التأمينات', 'S.I. Com. Share', x => x.r.siCompany,  'num'],
  ['الراتب الخاضع للضريبة', 'Taxable Salary', x => x.r.taxable,        'num'],
  ['ض. كسب العمل', 'Salary Tax',            x => x.r.taxes,            'num'],
  ['صندوق الشهداء', 'Martyrs Fund',         x => x.r.funds,            'num'],
  ['صافي الراتب', 'Net Salary',             x => x.r.net,              'num'],
  ['أيام الخصم', 'Deducted Days',           x => x.p.deductionDays,    'qty'],
  ['خصومات الراتب', 'Payroll Deductions',   x => x.r.payrollDeductions,'num'],
  ['أيام الجزاءات', 'Penalty Days',         x => x.p.penaltiesDays,    'qty'],
  ['ساعات التأخير المخصومة', 'Late Hours Deducted', x => x.r.lateDeductedHours, 'qty'],
  ['جزاءات وتأخير', 'Penalties and Latency', x => x.r.penaltiesLatency, 'num'],
  ['السلف', 'Salary Advance',               x => x.p.advanceLoan,      'num'],
  ['خصومات أخرى', 'Other Deductions', x => x.r.otherDeductions, 'num'],
  ['الراتب النقدي', 'Paid Salary',          x => x.r.paid,             'num'],
];
const NUMERIC = k => k === 'num' || k === 'qty';
const showValue = (v, kind) => kind === 'num' ? (Math.abs(v) < 0.005 ? '–' : money(v))
  : kind === 'qty' ? (v ? String(round2(v)) : '–') : (v ?? '');
// every figure is totalled except the taxable salary, which is not a payment
const SUMMED = new Set(PAYROLL_COLS.map((c, i) => i).filter(i => NUMERIC(PAYROLL_COLS[i][3]) && PAYROLL_COLS[i][1] !== 'Taxable Salary'));
const colTotal = (rows, i) => rows.reduce((s, r) => s + (PAYROLL_COLS[i][2](r) || 0), 0);

function renderPayroll(){
  const t = $('tblPayroll'); t.replaceChildren();
  const thead = el('thead'), hr = el('tr');
  // English header only (the Arabic titles stay in PAYROLL_COLS, unused)
  PAYROLL_COLS.forEach(c => { const th = el('th'); th.append(el('span', 'en', c[1])); hr.appendChild(th); });
  thead.appendChild(hr); t.appendChild(thead);
  const rows = payrollRows(), tb = el('tbody');
  for (const r of rows){
    const tr = el('tr');
    PAYROLL_COLS.forEach(([, , get, kind]) => {
      const td = el('td', NUMERIC(kind) ? 'n' : kind === 'ar' ? 'ar-cell' : null, showValue(get(r), kind));
      if (kind === 'ar') td.dir = 'rtl';
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  }
  t.appendChild(tb);
  const tf = el('tfoot'), fr = el('tr');
  PAYROLL_COLS.forEach(([, , , kind], i) => {
    if (i === 1) fr.appendChild(el('td', null, 'عدد الموظفين'));
    else if (i === 2) fr.appendChild(el('td', 'n', String(rows.length)));
    else if (SUMMED.has(i)) fr.appendChild(el('td', 'n', showValue(colTotal(rows, i), kind)));
    else fr.appendChild(el('td', null, ''));
  });
  tf.appendChild(fr); t.appendChild(tf);
  freezePayroll(t);
  window.TableTools.apply(t);
  $('payrollCount').textContent = rows.length + ' employees';
  const s = settings;
  const ytdNote = draftIndex
    ? ` Salary tax worked out year to date from ${draftIndex.files.length} ETA draft${draftIndex.files.length === 1 ? '' : 's'} (${draftIndex.files.map(f => f.name).join(', ')}), replacing the Taxes formula; martyrs’ fund on this month’s basic payroll.`
    : '';
  $('calcNote').textContent = `Payroll formulas from Settings > Payroll, with the Settings values: employee S.I. ${s.empRatePct}%, company S.I. ${s.comRatePct}%, personal exemption ${s.exemption.toLocaleString('en-US')} a year, late grace ${s.lateGrace} h.` + ytdNote + (s.formulasNote ? ' ' + s.formulasNote : '') + (state.settingsNote ? ' ' + state.settingsNote : '');
  renderYtd(rows);
}

/* How each employee's tax was reached from the drafts. */
function renderYtd(rows){
  const box = $('ytdSection');
  const list = rows.filter(r => r.ytd);
  box.hidden = !draftIndex || !list.length;
  if (box.hidden) return;
  const t = $('tblYtd'); t.replaceChildren();
  const cols = [
    ['Code', x => x.emp.code, 'text'],
    ['English Name', x => x.emp.nameEn, 'text'],
    ['Drafts found', x => x.ytd.drafts, 'qty'],
    ['Earlier net income', x => x.ytd.earlierNet, 'num'],
    ['This month taxable', x => x.r.taxable, 'num'],
    ['Net income to date', x => x.ytd.cumNet, 'num'],
    ['Days to date', x => x.ytd.days, 'qty'],
    ['Annual base', x => x.ytd.base, 'num'],
    ['Tax due to date', x => x.ytd.dueToDate, 'num'],
    ['Tax already counted', x => x.ytd.counted, 'num'],
    ['This month tax', x => x.r.taxes, 'num'],
    ['Martyrs fund', x => x.r.funds, 'num'],
  ];
  const hr = el('tr');
  cols.forEach(c => hr.appendChild(el('th', null, c[0])));
  const thead = el('thead'); thead.appendChild(hr); t.appendChild(thead);
  const tb = el('tbody');
  list.forEach(x => {
    const tr = el('tr');
    cols.forEach(([, get, kind]) => tr.appendChild(el('td', kind === 'text' ? null : 'n', kind === 'num' ? money(get(x) || 0) : String(get(x) ?? ''))));
    if (!x.ytd.drafts) tr.title = 'No earlier draft for this employee: this month only';
    tb.appendChild(tr);
  });
  t.appendChild(tb);
  const tf = el('tfoot'), fr = el('tr');
  cols.forEach(([name, get, kind], i) => {
    const sum = ['This month tax', 'Martyrs fund', 'Tax already counted', 'Tax due to date'].includes(name);
    fr.appendChild(el('td', sum ? 'n' : null, i === 0 ? 'Total' : sum ? money(list.reduce((s, x) => s + (get(x) || 0), 0)) : ''));
  });
  tf.appendChild(fr); t.appendChild(tf);
  $('ytdCount').textContent = list.length + ' employees';
  window.TableTools.apply(t);
}

/* Code and Arabic name stay in view while the payroll sheet scrolls
   sideways (see #tblPayroll .freeze in styles.css). The name column sits
   just inside the code column, so its offset follows the code column's
   width, which changes with the data, the fonts and the window. */
let freezeObserver = null;
function freezePayroll(t){
  for (const row of t.rows){
    const [a, b] = row.cells;
    if (a) a.classList.add('freeze', 'freeze-1');
    if (b) b.classList.add('freeze', 'freeze-2');
  }
  const first = t.rows[0] && t.rows[0].cells[0];
  if (!first) return;
  const place = () => t.style.setProperty('--freeze-1', first.getBoundingClientRect().width + 'px');
  place();
  if (window.ResizeObserver){
    if (freezeObserver) freezeObserver.disconnect();
    freezeObserver = new ResizeObserver(place);
    freezeObserver.observe(first);
  }
}

function transferRows(){
  return state.rows.filter(r => r.inTransfer && hasAccount(r.emp.bank) && r.emp.nameAr && transferAmount(r) > 0).map((r, i) => ({
    serial: String(i + 1).padStart(2, '0'), name: r.emp.nameAr, bank: r.emp.bank, salary: transferAmount(r), fromList: !netBlank(r.up),
  }));
}
const transferTotal = () => round2(transferRows().reduce((s, r) => s + r.salary, 0));

function renderTransfer(){
  const t = $('tblTransfer'); t.replaceChildren();
  const thead = el('thead'), hr = el('tr');
  ['Serial', 'Full Name', 'Account Number', 'Salary'].forEach(h => hr.appendChild(el('th', null, h)));
  thead.appendChild(hr); t.appendChild(thead);
  const tb = el('tbody'), rows = transferRows();
  for (const r of rows){
    const tr = el('tr');
    tr.appendChild(el('td', null, r.serial));
    const nm = el('td', 'ar-cell', r.name); nm.dir = 'rtl'; tr.appendChild(nm);
    tr.appendChild(el('td', 'n', r.bank));
    tr.appendChild(el('td', 'n', amountText(r.salary)));
    tb.appendChild(tr);
  }
  t.appendChild(tb);
  const tf = el('tfoot'), fr = el('tr');
  fr.append(el('td', null, ''), el('td', 'n', String(rows.length)), el('td', null, 'Total'), el('td', 'n', amountText(transferTotal())));
  tf.appendChild(fr); t.appendChild(tf);
  $('transferCount').textContent = rows.length + ' employees';
}

/* ---------- exports ---------- */
function monthLabel(){ return state.portal ? state.portal.period.label : 'payroll'; }

function styleExport(ws, rowCount, columnCount, headerRows, centered){
  for (let r = 0; r < rowCount; r++) for (let c = 0; c < columnCount; c++){
    const address = XLSX.utils.encode_cell({ r, c });
    const cell = ws[address] || (ws[address] = { t: 's', v: '' });
    const header = r < headerRows, total = r === rowCount - 1;
    cell.s = {
      font: { name: 'Arial', sz: 11, bold: header || total, color: { rgb: header ? 'FFFFFF' : '1A2233' } },
      alignment: { horizontal: header || centered.includes(c) ? 'center' : cell.t === 'n' ? 'right' : 'left', vertical: 'center', wrapText: header },
      fill: { patternType: 'solid', fgColor: { rgb: header ? '1F5FA9' : total ? 'DCE8F5' : r % 2 ? 'F3F6FB' : 'FFFFFF' } },
      border: { bottom: { style: total ? 'double' : 'thin', color: { rgb: 'D8DEE8' } } },
    };
  }
  ws['!rows'] = Array.from({ length: rowCount }, () => ({ hpt: 18 }));
}

/* Header rows tall enough for their wrapped text: each header cell is
   word-wrapped to its column width, and the row takes the tallest. */
function fitHeaderRows(ws, aoa, headerRows){
  const cols = ws['!cols'] || [];
  for (let r = 0; r < headerRows; r++){
    let lines = 1;
    aoa[r].forEach((text, c) => {
      const width = Math.max(4, ((cols[c] && cols[c].wch) || 10) - 1);
      let count = 0;
      String(text ?? '').split('\n').forEach(part => {
        let line = 0; count++;
        part.split(/\s+/).filter(Boolean).forEach(word => {
          const w = Math.ceil(word.length * 1.15);   // bold is a little wider
          if (line && line + 1 + w > width){ count++; line = 0; }
          if (w > width){ count += Math.ceil(w / width) - 1; line = w % width; }
          else line += (line ? 1 : 0) + w;
        });
      });
      lines = Math.max(lines, count);
    });
    ws['!rows'][r] = { hpt: Math.max(18, lines * 15 + 5) };
  }
}

/* Totals as live formulas that end at the row just above the total, so rows
   added or removed anywhere stay counted. The computed value is cached. */
function totalCell(ws, r, c, firstDataRow, fn, cached, sourceCol = c){
  const col = XLSX.utils.encode_col(sourceCol);
  ws[XLSX.utils.encode_cell({ r, c })] = { t: 'n', v: cached, f: `${fn}(${col}${firstDataRow}:INDEX(${col}:${col},ROW()-1))` };
}

function exportPayroll(){
  const rows = payrollRows();
  const aoa = [PAYROLL_COLS.map(c => c[1])];   // English header only
  // unrounded: the cells show two decimals but keep the full figure
  for (const r of rows) aoa.push(PAYROLL_COLS.map(([, , get, kind]) => NUMERIC(kind) ? (get(r) || 0) : (get(r) ?? '')));
  const foot = PAYROLL_COLS.map((c, i) => i === 1 ? 'عدد الموظفين' : i === 2 ? rows.length : SUMMED.has(i) ? colTotal(rows, i) : '');
  aoa.push(foot);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const totalRow = aoa.length - 1;   // data starts on Excel row 2
  PAYROLL_COLS.forEach((c, i) => {
    if (i === 2) totalCell(ws, totalRow, i, 2, 'COUNTA', rows.length, 0);
    else if (SUMMED.has(i)) totalCell(ws, totalRow, i, 2, 'SUM', foot[i]);
  });
  for (let row = 1; row < aoa.length; row++) PAYROLL_COLS.forEach((c, i) => {
    const cell = ws[XLSX.utils.encode_cell({ r: row, c: i })];
    if (cell && cell.t === 'n' && NUMERIC(c[3]) && !(row === totalRow && i === 2)) cell.z = c[3] === 'num' ? '#,##0.00' : 'General';
  });
  const centred = ['Code', 'ID No.', 'Mobile No.', 'S.I. No.', 'S.I. Date'];
  styleExport(ws, aoa.length, PAYROLL_COLS.length, 1, PAYROLL_COLS.map((c, i) => centred.includes(c[1]) ? i : -1).filter(i => i >= 0));
  // right to left: text reads from the right edge of its cell
  for (let row = 1; row < aoa.length; row++) PAYROLL_COLS.forEach((c, i) => {
    const cell = ws[XLSX.utils.encode_cell({ r: row, c: i })];
    if (cell && cell.s && cell.s.alignment.horizontal === 'left') cell.s.alignment.horizontal = 'right';
  });
  const wide = { 'Arabic Name': 30, 'Employee Name': 28, 'Title': 24, 'S.I. Title': 24, 'ID No.': 17, 'Mobile No.': 15, 'Bank Acc. No.': 20 };
  ws['!cols'] = PAYROLL_COLS.map(c => ({ wch: wide[c[1]] || (c[1].length > 20 ? 22 : 14) }));
  fitHeaderRows(ws, aoa, 1);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Payroll');
  wb.Workbook = { Views: [{ RTL: true }] };   // Arabic, right to left
  XLSX.writeFile(wb, `Payroll Sheet - ${monthLabel()}.xlsx`);
  flash('Saved the payroll sheet.');
}

function exportTransfer(){
  const rows = transferRows();
  const aoa = [['Serial', 'Full Name', 'Account Number', 'Salary']];
  for (const r of rows) aoa.push([r.serial, r.name, r.bank, r.salary]);
  aoa.push(['', rows.length, 'Total', transferTotal()]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const totalRow = aoa.length - 1;
  totalCell(ws, totalRow, 1, 2, 'COUNTA', rows.length);
  totalCell(ws, totalRow, 3, 2, 'SUM', aoa[totalRow][3]);
  const decimals = false;   // transfer amounts are whole pounds
  for (let row = 1; row < aoa.length; row++){ const cell = ws['D' + (row + 1)]; if (cell && cell.t === 'n') cell.z = decimals ? '#,##0.00' : '#,##0'; }
  styleExport(ws, aoa.length, 4, 1, [0, 1, 2]);
  ws['!cols'] = [{ wch: 8 }, { wch: 30 }, { wch: 18 }, { wch: 14 }];
  fitHeaderRows(ws, aoa, 1);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Transfer');
  XLSX.writeFile(wb, `Transfer Sheet - ${monthLabel()}.xlsx`);
  flash('Saved the transfer sheet.');
}

/* Payroll taxes draft: the Tax Authority's private-sector salary form
   (نموذج القطاع الخاص), one row per employee in the payroll sheet. Only the
   coded header row is written (no Arabic titles row above it). The columns
   filled are the ones the company fills by hand; the tax system works out the
   rest (taxes, net), so those stay blank.
   The employee's own details (code, name, ID, mobile, S.I. No. and date ...)
   are filled here. The money columns come from Settings > Payroll > Payroll
   formulas: each formula row's "Taxes draft column" says where its Payroll
   transfer value goes (rows sharing a column are added up). The defaults:
     EI100 S.I. gross wage, EI105 S.I. gross − S.I. basic wage,
     DTE160 basic salary, DTE170 total additions, DTE265 total variables,
     NAD650 penalties and latency, NAD660 other deductions.
   A consultant (employee status "Consultant") has the whole gross salary in
   DTE235 instead, with every other DTE column left blank.
   A CEO (job title "CEO" or "Chief Executive Officer"), when insured, has S.I.
   status 15 instead of 01, and S.I. allowances (EI105) set to 0. */
const TAX_CODES = window.PayrollFormulas.TAX_DRAFT_COLUMNS;
const TAX_BRANCH = 'اى انيرجي لصناعه العدادات';
/* the mobile is written as the local 11-digit number with its leading 0
   (01xxxxxxxxx): a +20 / 0020 country code is dropped, and a number stored
   without its 0 (1xxxxxxxxx) gets it back */
const taxPhone = v => {
  const d = String(v || '').replace(/\D/g, '').replace(/^(?:0020|20(?=1\d{9}$))/, '').replace(/^0+/, '');
  return d ? '0' + d : '';
};
const taxDate = iso => /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? Number(String(iso).slice(0, 10).replace(/-/g, '')) : '';
const taxNumber = v => { const s = String(v ?? '').replace(/\D/g, ''); return s ? Number(s) : ''; };
const isConsultant = emp => /^\s*consultant\s*$/i.test(String(emp && emp.status || ''));
const isCeo = emp => /^\s*(ceo|chief\s+executive(\s+officer)?)\s*$/i.test(String(emp && emp.title || ''));
const orBlank = v => Math.abs(v) < 0.005 ? '' : round2(v);

function taxRow(x){
  const insured = x.p.insurableBase > 0;
  const ceo = isCeo(x.emp);
  const v = {
    EI010: Number(x.emp.code) || x.emp.code,
    EI015: x.emp.nameAr,
    EI020: '01',
    EI025: String(x.emp.nationalId || ''),
    EI030: taxPhone(x.emp.mobile),
    EI045: x.emp.siTitle || x.emp.title,
    EI055: TAX_BRANCH,
    EI060: '01',
    EI130: 30,
    EI070: insured ? (ceo ? '15' : '01') : '21',   // 15: CEO, 21: not insured
    EI075: insured ? taxNumber(x.emp.si) : '',
    EI080: insured ? taxDate(x.emp.siDate) : '',
    EI110: round2(x.p.insurableBase || 0),
    EI115: '02',
  };
  // the mapped formula rows; a column chosen in Settings replaces the fixed value
  const sums = {};
  for (const m of window.PAYROLL.taxColumns()){
    const n = Number(x.r.all[m.key]);
    sums[m.col] = (sums[m.col] || 0) + (Number.isFinite(n) ? n : 0);
  }
  for (const [col, n] of Object.entries(sums)) v[col] = col.startsWith('EI') ? round2(n) : orBlank(n);
  if (ceo && insured) v.EI105 = 0;   // a CEO has no S.I. allowances
  if (isConsultant(x.emp)){
    for (const col of Object.keys(v)) if (col.startsWith('DTE')) v[col] = '';
    v.DTE235 = round2(x.r.gross);
  }
  return TAX_CODES.map(c => v[c] ?? '');
}

/* Saved as CSV UTF-8 (with the byte-order mark Excel writes, so Arabic
   reads correctly). Every value is written plain: no quotes or ="" around
   the text fields; a value is quoted only if it holds a comma, quote or
   line break, as CSV requires. */
const csvCell = v => {
  const t = v == null ? '' : String(v);
  return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};
function exportTaxes(){
  const rows = payrollRows().slice().sort((a, b) => (Number(b.emp.code) || 0) - (Number(a.emp.code) || 0));
  const lines = [TAX_CODES.join(','), ...rows.map(taxRow).map(values => values.map(csvCell).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Payroll Taxes Draft - ${monthLabel()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  flash(`Saved the payroll taxes draft with ${rows.length} employees.`);
}

/* The salary list form, to fill in and upload: Code, English Name, ID No.,
   S.I. No., Bank Acc. No., Basic Salary, then Net Salary, the amount the
   transfer sheet and the debit order pay. (Medical insurance is no longer
   in the list; an older list that still has the column is read as before.) Every active employee in
   payroll for the period is listed by code and English name only; ID No.,
   S.I. No., account and figures are always left blank to type in, whatever
   was uploaded before, and the upload checks them against the portal. */
function exportTemplate(){
  const heads = ['Code', 'English Name', 'ID No.', 'S.I. No.', 'Bank Acc. No.', 'Basic Salary', 'Net Salary'];
  const TEXT = [2, 3, 4], MONEY = [5, 6];
  const people = state.portal ? state.portal.people.slice().sort((a, b) => Number(a.code) - Number(b.code)) : [];
  const aoa = [heads];
  for (const e of people){
    aoa.push([Number(e.code), e.nameEn, '', '', '', '', '']);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  for (let r = 0; r < aoa.length; r++) for (let c = 0; c < heads.length; c++){
    const address = XLSX.utils.encode_cell({ r, c });
    const cell = ws[address] || (ws[address] = { t: 's', v: '' });
    if (r && MONEY.includes(c)) cell.z = '#,##0.00';
    // as text: long ID, insurance and account numbers keep every digit
    if (r && TEXT.includes(c)){ cell.t = 's'; cell.v = String(cell.v ?? ''); cell.z = '@'; }
    const toFill = r && c >= 2;
    cell.s = {
      font: { name: 'Arial', sz: 11, bold: r === 0, color: { rgb: r === 0 ? 'FFFFFF' : '1A2233' } },
      alignment: { horizontal: r === 0 || c === 0 || TEXT.includes(c) ? 'center' : MONEY.includes(c) ? 'right' : 'left', vertical: 'center' },
      fill: { patternType: 'solid', fgColor: { rgb: r === 0 ? '1F5FA9' : toFill ? 'FFF8E1' : r % 2 ? 'F3F6FB' : 'FFFFFF' } },
      border: { bottom: { style: 'thin', color: { rgb: 'D8DEE8' } } },
    };
  }
  ws['!cols'] = [{ wch: 10 }, { wch: 34 }, { wch: 18 }, { wch: 14 }, { wch: 22 }, { wch: 16 }, { wch: 16 }];
  ws['!rows'] = [{ hpt: 20 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Salaries');
  XLSX.writeFile(wb, `Salary List - ${monthLabel()}.xlsx`);
  flash(people.length ? `Saved the salary list form with ${people.length} employees.` : 'Saved an empty salary list form (the portal list is not loaded).');
}

/* ---------- payroll debit order ---------- */
const DEBIT = window.FORM_DEFS['payroll-debit-order'];
const AR_MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const arDigits = s => String(s).replace(/[0-9]/g, d => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
const todayDmy = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
const amountText = n => n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const EDITABLE_DEBIT = ['accountNo', 'branch', 'signatory', 'date', 'month'];

function debitMonth(){
  if (!state.portal) return '';
  const [y, m] = state.portal.period.to.split('-').map(Number);
  return AR_MONTHS[m - 1] + ' ' + arDigits(y);
}

/* Account, branch, signatory and date start from Default values (or the
   form's own default), the month from the period; the user may change them. */
function debitDefaults(){
  const saved = (window.LISTS && LISTS.formDefaults('payroll-debit-order').values) || {};
  const out = {};
  for (const id of ['accountNo', 'branch', 'signatory', 'date']){
    const f = DEBIT.fields.find(x => x.id === id), custom = saved[id];
    out[id] = custom ? (custom.today ? todayDmy() : custom.value || '') : (f.today ? todayDmy() : (f.def || ''));
  }
  return out;
}

function debitValues(){
  const total = transferTotal();
  const amount = total > 0 ? amountText(total) : '';
  return Object.assign({}, state.debit.values, {
    amount, amountWords: amount ? amountInWordsArBare(amount) : '',
  });
}

function buildDebitFields(){
  const mount = $('debitFields');
  if (mount.childElementCount) return;
  if (!state.debit.values) state.debit.values = Object.assign(debitDefaults(), { month: '' });
  for (const f of DEBIT.fields){
    const row = el('div', 'row'), lab = el('label', 'lbl', f.label);
    lab.htmlFor = 'debit-' + f.id; row.appendChild(lab);
    let input;
    if (f.type === 'select'){
      input = el('select'); input.add(new Option('— select —', ''));
      f.options.forEach(o => input.add(new Option(o, o)));
    } else if (f.multi){ input = el('textarea'); input.rows = 2; }
    else { input = el('input'); input.type = 'text'; }
    input.id = 'debit-' + f.id; input.dir = f.latin ? 'ltr' : 'rtl';
    if (f.hint) input.placeholder = f.hint;
    if (!EDITABLE_DEBIT.includes(f.id)){ input.readOnly = true; input.title = f.id === 'amount' ? 'The transfer sheet total' : 'Written from the amount'; }
    else input.addEventListener('input', () => { state.debit.values[f.id] = input.value; state.debit.edited = true; if (f.id === 'month') state.debit.monthTouched = true; renderDebit(); });
    if (f.type === 'select') input.addEventListener('change', () => { state.debit.values[f.id] = input.value; state.debit.monthTouched = true; renderDebit(); });
    row.appendChild(input); mount.appendChild(row);
  }
  const reset = el('button', 'mini', 'Reset to default values'); reset.type = 'button';
  reset.addEventListener('click', () => { state.debit.values = Object.assign(debitDefaults(), { month: debitMonth() }); state.debit.monthTouched = false; state.debit.edited = false; syncDebitInputs(); renderDebit(); });
  mount.appendChild(reset);
}

function syncDebitInputs(){
  const v = debitValues();
  for (const f of DEBIT.fields){
    const input = $('debit-' + f.id);
    if (!input || document.activeElement === input) continue;
    if (f.type === 'select' && v[f.id] && !Array.from(input.options).some(o => o.value === v[f.id])) input.add(new Option(v[f.id], v[f.id]));
    input.value = v[f.id] || '';
  }
}

function renderDebit(){
  const show = transferRows().length > 0;
  $('debitSection').hidden = !show;
  if (!show) return;
  buildDebitFields();
  if (!state.debit.monthTouched) state.debit.values.month = debitMonth();
  syncDebitInputs();
  const v = debitValues();
  const missing = DEBIT.fields.filter(f => f.required && !String(v[f.id] || '').trim());
  missing.forEach(f => $('debit-' + f.id).classList.add('bad'));
  DEBIT.fields.filter(f => !missing.includes(f)).forEach(f => $('debit-' + f.id).classList.remove('bad'));
  $('btnPrintDebit').disabled = !!missing.length;
  $('debitState').textContent = missing.length ? 'Fill in: ' + missing.map(f => f.label.split(' — ').pop()).join(', ') : '';
  const frame = $('debitPreview'), wrap = $('debitPreviewWrap');
  const width = DEBIT.page.w * 4 / 3, height = DEBIT.page.h * 4 / 3;
  const scale = (wrap.clientWidth || 420) / width;
  frame.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;border:0;background:#fff;transform:scale(${scale});transform-origin:top left`;
  wrap.style.height = (height * scale) + 'px';
  const html = payrollLetterHtml(v, DEBIT.fontSize || 16);
  if (frame.srcdoc !== html) frame.srcdoc = html;
}

/* Prints go to the change log (../activity-log.js). */
function logPrint(item, codes){
  if (window.IEnergyActivity) window.IEnergyActivity.log({ page: 'Bank forms > Payroll transfer', action: 'print', item, codes });
}

function printDebit(){
  const frame = $('printFrame');
  frame.onload = async () => {
    try { await frame.contentDocument.fonts.ready; } catch(e){}
    frame.contentWindow.focus(); frame.contentWindow.print();
  };
  frame.removeAttribute('src');
  frame.srcdoc = payrollLetterHtml(debitValues(), DEBIT.fontSize || 16);
  logPrint(`Debit order - ${debitValues().month || monthLabel()}`);
}

/* ---------- payroll taxes drafts ---------- */
const MONTHS_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
/* Get past payroll drafts from ETA: the eta-payroll-drafts edge function
   signs in to the ETA payroll portal with the login saved in Settings and
   returns the payroll year's submitted monthly forms with every employee row
   in the form's codes. Each is read exactly as an uploaded draft would be,
   named the way the uploads are: the month's basic form(s) "01 ETA <form>",
   its additional forms "01-1 ETA <form>", "01-2 ..." in the order ETA
   received them. The fetched forms replace whatever drafts were in the list,
   so nothing is counted twice. */
async function fetchDrafts(){
  const btn = $('btnFetchDrafts'), note = $('etaDraftState');
  const year = Number((state.portal ? state.portal.period.to : currentPeriod().to).slice(0, 4));
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = `Getting ${year} drafts from ETA…`;
  try {
    const supabase = await window.PAYROLL.client();
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Your session has expired. Sign in again.');
    const res = await fetch(`${supabase.supabaseUrl}/functions/v1/eta-payroll-drafts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, apikey: supabase.supabaseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ year }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    const forms = body.forms || [];
    if (!forms.length) throw new Error(`ETA has no submitted monthly payroll tax forms for ${year}.`);
    const seq = {}, files = [], short = [];
    for (const f of forms){
      const mm = String(f.month).padStart(2, '0');
      let name;
      if (f.payType === 2){ seq[mm] = (seq[mm] || 0) + 1; name = `${mm}-${seq[mm]} ETA ${f.formNo}`; }
      else name = `${mm} ETA ${f.formNo}`;
      const sheet = XLSX.utils.aoa_to_sheet([f.codes, ...f.rows]);
      const rows = TD.readDraft({ SheetNames: ['Draft'], Sheets: { Draft: sheet } });
      files.push(Object.assign({ name, rows, eta: { formNo: f.formNo, received: f.received }, raw: { codes: f.codes, rows: f.rows } }, TD.parseName(name)));
      if (f.expected && rows.length < f.expected) short.push(`${name}: ${rows.length} of ${f.expected} employees`);
    }
    state.drafts.files = files.sort(TD.fileOrder);
    refresh();
    const when = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    note.textContent = `Got ${files.length} form${files.length === 1 ? '' : 's'} for ${year} from ETA on ${when}.` + (short.length ? ' Some forms came back short — ' + short.join(' · ') : '');
    flash(`Got ${files.length} payroll tax form${files.length === 1 ? '' : 's'} for ${year} from ETA.`);
  } catch(e){
    note.textContent = 'ETA: ' + e.message;
    flash('Could not get the drafts from ETA — ' + e.message);
  } finally {
    btn.disabled = false; btn.textContent = label;
  }
}

function renderDrafts(){
  const files = state.drafts.files, month = payrollMonth();
  $('draftTools').hidden = !files.length;
  $('draftListWrap').hidden = !files.length;
  $('useDrafts').checked = state.drafts.use;
  const used = files.filter(f => TD.usage(f, month).used);
  $('draftState').textContent = !files.length ? 'No drafts yet: click Get past payroll drafts from ETA. Until then the Taxes formula in Settings > Payroll is used for this month alone.'
    : `${files.length} draft${files.length === 1 ? '' : 's'} from ETA, ${used.length} used for ${MONTHS_EN[month - 1]}` + (state.drafts.use ? '.' : ' (switched off: the Taxes formula is used).');
  const t = $('tblDrafts'); t.replaceChildren();
  if (!files.length){ $('draftPeople').hidden = true; return; }
  const hr = el('tr');
  ['File', 'Draft', 'Month', 'Employees', 'Used', ''].forEach(h => hr.appendChild(el('th', null, h)));
  const thead = el('thead'); thead.appendChild(hr); t.appendChild(thead);
  const tb = el('tbody');
  const firstBasic = new Map();
  files.forEach(f => { if (f.kind === 'basic' && !firstBasic.has(f.month)) firstBasic.set(f.month, f); });
  files.forEach(f => {
    const u = TD.usage(f, month);
    const extra = f.kind === 'basic' && firstBasic.get(f.month) !== f;
    const tr = el('tr');
    tr.appendChild(el('td', null, f.name));
    tr.appendChild(el('td', null, TD.label(f)));
    tr.appendChild(el('td', null, MONTHS_EN[f.month - 1]));
    tr.appendChild(el('td', 'n', String(f.rows.length)));
    tr.appendChild(el('td', u.used ? null : 'off', !u.used ? 'No — ' + u.why.toLowerCase()
      : extra ? 'Yes — with the other monthly draft for this month (adds its income, not days)' : 'Yes'));
    const td = el('td', 'draftBtns'), dl = el('button', 'mini', 'Download');
    dl.type = 'button';
    if (f.raw){ dl.title = 'Download ' + f.name + ' with ETA\'s Arabic column titles (CSV UTF-8)'; dl.addEventListener('click', () => downloadDraft(f)); }
    else { dl.disabled = true; dl.title = 'Get the drafts from ETA again to download this one'; }
    td.appendChild(dl);
    const rm = el('button', 'rm', '×');
    rm.type = 'button'; rm.title = 'Remove ' + f.name; rm.setAttribute('aria-label', 'Remove ' + f.name);
    rm.addEventListener('click', () => { state.drafts.files = state.drafts.files.filter(x => x !== f); refresh(); });
    td.appendChild(rm); tr.appendChild(td);
    tb.appendChild(tr);
  });
  t.appendChild(tb);
  renderDraftPeople();
}

/* One draft from the list as a file: every employee row exactly as ETA
   returned it, under the form's own Arabic column titles (as on ETA's
   form, not the codes), in CSV UTF-8. A column with no known title keeps
   its code. */
function downloadDraft(f){
  const titles = f.raw.codes.map(c => TD.TITLES[c] || c);
  const lines = [titles.map(csvCell).join(','), ...f.raw.rows.map(r => r.map(csvCell).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Payroll Taxes Draft - ${f.name}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  flash(`Saved ${f.name} with ${f.raw.rows.length} employees.`);
}

/* Everyone in the drafts used, with how many drafts each has, their year's
   taxable salary, tax and martyrs' fund in the drafts, and whether they are
   in this month's payroll (matched by ID No., S.I. No., then code). */
let draftPeopleRows = [];
const DRAFT_PEOPLE_COLS = [
  ['#', 'n'], ['Code', null], ['Name', 'ar-cell'], ['ID No.', null], ['S.I. No.', null],
  ['Monthly drafts', 'n'], ['Additional drafts', 'n'], ['Months', null],
  ['Total earnings', 'n'], ['Total annual taxable salary', 'n'], ['Total paid taxes', 'n'], ['Total paid martyrs fund', 'n'], ['In payroll', null],
];
function renderDraftPeople(){
  const list = TD.summary(draftIndex, settings);
  const box = $('draftPeople');
  box.hidden = !list.length;
  $('btnExportDraftPeople').disabled = !list.length;
  draftPeopleRows = [];
  if (!list.length) return;
  const inPayroll = new Set(state.rows.map(x => x.ytd && TD.find(draftIndex, x.emp.code, (x.up && x.up.nationalId) || x.emp.nationalId, (x.up && x.up.siNo) || x.emp.si)).filter(Boolean));
  const matched = list.filter(x => inPayroll.has(x.person)).length;
  $('draftPeopleCount').textContent = `${list.length} employees` + (state.rows.length ? `, ${matched} in this month’s payroll` : '');
  const t = $('tblDraftPeople'); t.replaceChildren();
  const hr = el('tr');
  DRAFT_PEOPLE_COLS.forEach(([h]) => hr.appendChild(el('th', null, h)));
  const thead = el('thead'); thead.appendChild(hr); t.appendChild(thead);
  const tb = el('tbody');
  list.slice().sort((a, b) => (Number(a.code) || 0) - (Number(b.code) || 0)).forEach((x, i) => {
    const payroll = !state.rows.length ? '' : inPayroll.has(x.person) ? 'Yes' : 'No';
    draftPeopleRows.push([i + 1, x.code, x.name, x.nationalId, x.siNo, x.monthly, x.additional,
      x.months.map(m => String(m).padStart(2, '0')).join(', '), x.gross, x.annual, x.taxPaid, x.martyrs, payroll]);
    const tr = el('tr');
    tr.appendChild(el('td', 'n', String(i + 1)));
    tr.appendChild(el('td', null, x.code));
    const nm = el('td', 'ar-cell', x.name); nm.dir = 'rtl'; tr.appendChild(nm);
    tr.appendChild(el('td', null, x.nationalId));
    tr.appendChild(el('td', null, x.siNo));
    tr.appendChild(el('td', 'n', String(x.monthly)));
    tr.appendChild(el('td', 'n', String(x.additional)));
    tr.appendChild(el('td', null, x.months.map(m => String(m).padStart(2, '0')).join(', ')));
    tr.appendChild(el('td', 'n', money(x.gross)));
    tr.appendChild(el('td', 'n', money(x.annual)));
    tr.appendChild(el('td', 'n', money(x.taxPaid)));
    tr.appendChild(el('td', 'n', money(x.martyrs)));
    tr.appendChild(el('td', inPayroll.has(x.person) ? null : 'off', payroll));
    tb.appendChild(tr);
  });
  t.appendChild(tb);
  const sum = k => list.reduce((s, x) => s + x[k], 0);
  const tf = el('tfoot'), fr = el('tr');
  fr.append(el('td', null, ''), el('td', 'n', String(list.length)), el('td', null, 'employees'),
    el('td', null, ''), el('td', null, ''),
    el('td', 'n', String(sum('monthly'))), el('td', 'n', String(sum('additional'))),
    el('td', null, ''), el('td', 'n', money(sum('gross'))), el('td', 'n', money(sum('annual'))), el('td', 'n', money(sum('taxPaid'))), el('td', 'n', money(sum('martyrs'))),
    el('td', null, ''));
  tf.appendChild(fr); t.appendChild(tf);
  window.TableTools.apply(t);
}

/* The employees-in-the-drafts table as an Excel file: every row, with a
   total row whose sums are live formulas. */
function exportDraftPeople(){
  const rows = draftPeopleRows;
  if (!rows.length) return;
  const head = DRAFT_PEOPLE_COLS.map(c => c[0]);
  const aoa = [head, ...rows.map(r => r.slice())];
  const MONEY = [8, 9, 10, 11], COUNTS = [5, 6];
  const foot = head.map((h, i) => i === 1 ? rows.length : i === 2 ? 'employees'
    : MONEY.includes(i) || COUNTS.includes(i) ? rows.reduce((s, r) => s + (Number(r[i]) || 0), 0) : '');
  aoa.push(foot);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const totalRow = aoa.length - 1;
  totalCell(ws, totalRow, 1, 2, 'COUNTA', rows.length);
  [...MONEY, ...COUNTS].forEach(i => totalCell(ws, totalRow, i, 2, 'SUM', foot[i]));
  // codes, IDs and S.I. numbers stay text so their leading zeros are kept
  for (let row = 1; row < totalRow; row++) [1, 3, 4].forEach(i => {
    const cell = ws[XLSX.utils.encode_cell({ r: row, c: i })];
    if (cell){ cell.t = 's'; cell.v = String(cell.v ?? ''); cell.z = '@'; }
  });
  for (let row = 1; row < aoa.length; row++) MONEY.forEach(i => {
    const cell = ws[XLSX.utils.encode_cell({ r: row, c: i })];
    if (cell && cell.t === 'n') cell.z = '#,##0.00';
  });
  styleExport(ws, aoa.length, head.length, 1, [0, 1, 3, 4, 5, 6, 7, 12]);
  const nameCol = 2;
  for (let row = 1; row < totalRow; row++){
    const cell = ws[XLSX.utils.encode_cell({ r: row, c: nameCol })];
    if (cell && cell.s) cell.s.alignment.horizontal = 'right';
  }
  ws['!cols'] = [6, 9, 32, 17, 13, 10, 11, 22, 16, 18, 16, 16, 11].map(wch => ({ wch }));
  fitHeaderRows(ws, aoa, 1);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Employees in drafts');
  XLSX.writeFile(wb, `Payroll Taxes Drafts - Employees - ${monthLabel()}.xlsx`);
  flash('Saved the employees in the drafts.');
}

/* ---------- social insurance status ----------
   Every active employee with their S.I. No. and S.I. title, S.I. date, S.I. basic
   and gross wages, and the S.I. allowance (gross less basic). Read straight
   from the employee records; where this account cannot read them, the
   active employees already loaded for payroll are used.

   Shown as a table in the "Social insurance status" section, with each
   employee's SI Form 1 PDF (from the personnel file on the cPanel server)
   to view, print or download, and exported to Excel from there. Opening a
   Form 1 is written to the change log by the server. */
const EMPLOYEE_FILE_API = '../api/employee-file.php';
const SI_HEAD = ['Code', 'Name', 'S.I. No.', 'S.I. Title', 'S.I. Date', 'S.I. Basic', 'S.I. Gross', 'S.I. Allowance'];
let siStatus = null;   // { rows, forms: Set of employee ids with an SI Form 1 }

async function fileApiHeaders(){
  const supabase = await window.PAYROLL.client();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Your sign-in has expired. Sign in again on iEnergy Home.');
  return { Authorization: `Bearer ${session.access_token}`, 'X-Supabase-Token': session.access_token };
}
async function fileApiError(res){
  try { const body = await res.json(); if (body && body.error) return body.error; } catch(e){}
  if (res.status === 404) return 'The documents service is not on this server yet.';
  return `The server answered ${res.status}.`;
}

async function siStatusRows(){
  const supabase = await window.PAYROLL.client();
  const byCode = new Map();
  const { data, error } = await supabase.from('employees')
    .select('id, code, name, si_no, si_code, si_date, si_basic_wage, si_gross_wage').eq('is_active', true).order('code');
  if (!error) (data || []).forEach(e => byCode.set(codeKey(e.code), {
    id: e.id, code: codeKey(e.code), name: e.name || '', siNo: e.si_no || '', siCode: e.si_code == null ? '' : String(e.si_code), siTitle: '',
    siDate: e.si_date || '', siBasic: e.si_basic_wage, siGross: e.si_gross_wage }));
  ((state.portal && state.portal.people) || []).forEach(p => {
    const row = byCode.get(p.code);
    if (row){ if (!row.siTitle) row.siTitle = p.siTitle || ''; if (!row.siNo) row.siNo = p.si || ''; if (!row.id) row.id = p.id; return; }
    byCode.set(p.code, { id: p.id, code: p.code, name: p.nameEn, siNo: p.si || '', siCode: '', siTitle: p.siTitle || '',
      siDate: p.siDate || '', siBasic: p.siBasic, siGross: p.siGross });
  });
  const rows = [...byCode.values()].sort((x, y) => Number(x.code) - Number(y.code));
  // S.I. titles from the employees' S.I. codes
  const codes = [...new Set(rows.map(r => r.siCode).filter(Boolean))];
  const byCodeRes = codes.length ? await supabase.from('si_codes').select('code, title').in('code', codes) : { data: [] };
  const titleOf = new Map((byCodeRes.data || []).map(c => [String(c.code), c.title]));
  rows.forEach(r => { if (r.siCode && titleOf.has(r.siCode)) r.siTitle = titleOf.get(r.siCode) || r.siTitle; });
  const num = v => v == null || v === '' ? '' : Number(v);
  rows.forEach(r => {
    r.basic = num(r.siBasic); r.gross = num(r.siGross);
    r.allowance = r.basic === '' && r.gross === '' ? '' : (Number(r.gross) || 0) - (Number(r.basic) || 0);
  });
  return rows;
}

async function siFormIds(){
  const res = await fetch(`${EMPLOYEE_FILE_API}?action=si_form_1_list`, { headers: await fileApiHeaders(), cache: 'no-store' });
  if (!res.ok) throw new Error(await fileApiError(res));
  const body = await res.json();
  return new Set((body && body.ids) || []);
}

async function loadSiStatus(){
  $('siStatusState').textContent = 'Loading the social insurance status…';
  $('btnSiStatus').disabled = true;
  try {
    const rows = await siStatusRows();
    let forms = new Set(), formsError = '';
    try { forms = await siFormIds(); } catch(e){ formsError = e.message; }
    siStatus = { rows, forms, formsError };
    renderSiStatus();
  } catch(err){
    siStatus = null;
    $('siStatusState').textContent = 'Could not load the social insurance status: ' + (err && err.message ? err.message : err);
  }
}

function renderSiStatus(){
  const t = $('tblSiStatus');
  t.innerHTML = '';
  if (!siStatus){ $('siStatusCount').textContent = ''; return; }
  const { rows, forms, formsError } = siStatus;
  $('siStatusCount').textContent = rows.length;
  $('btnSiStatus').disabled = !rows.length;
  const withForm = rows.filter(r => r.id && forms.has(r.id)).length;
  $('siStatusState').textContent = !rows.length ? 'No active employees could be read from the portal.'
    : formsError ? `${rows.length} active employees. SI Form 1 files could not be checked: ${formsError}`
    : `${rows.length} active employees · SI Form 1 uploaded for ${withForm}.`;
  if (!rows.length) return;
  const th = el('thead'), hr = el('tr');
  [...SI_HEAD, 'SI Form 1'].forEach(h => hr.appendChild(el('th', null, h)));
  th.appendChild(hr); t.appendChild(th);
  const tb = el('tbody');
  rows.forEach(r => {
    const tr = el('tr');
    tr.appendChild(el('td', null, r.code));
    tr.appendChild(el('td', null, r.name));
    tr.appendChild(el('td', null, r.siNo));
    tr.appendChild(el('td', null, r.siTitle));
    tr.appendChild(el('td', null, r.siDate ? dmy(r.siDate) : ''));
    [r.basic, r.gross, r.allowance].forEach(v => tr.appendChild(el('td', 'n', v === '' ? '' : money(Number(v)))));
    const td = el('td', 'siForm');
    if (r.id && forms.has(r.id)){
      [['View', 'view'], ['Print', 'print'], ['Download', 'download']].forEach(([label, purpose]) => {
        const b = el('button', 'mini', label);
        b.type = 'button';
        b.addEventListener('click', () => openSiForm(r, purpose, b));
        td.appendChild(b);
      });
    } else {
      td.appendChild(el('span', 'off', formsError ? '—' : 'Not uploaded'));
    }
    tr.appendChild(td);
    tb.appendChild(tr);
  });
  t.appendChild(tb);
  const sum = k => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const tf = el('tfoot'), fr = el('tr');
  fr.append(el('td', 'n', String(rows.length)), el('td', null, 'employees'), el('td', null, ''), el('td', null, ''), el('td', null, ''),
    el('td', 'n', money(sum('basic'))), el('td', 'n', money(sum('gross'))), el('td', 'n', money(sum('allowance'))),
    el('td', 'n', String(withForm)));
  tf.appendChild(fr); t.appendChild(tf);
  window.TableTools.apply(t);
}

/* One employee's SI Form 1: fetched with the sign-in (the file is not on
   any public URL), then shown in a new tab, printed, or saved. */
async function openSiForm(r, purpose, btn){
  // a tab opened only after the download would be stopped as a pop-up
  const tab = purpose === 'view' ? window.open('', '_blank') : null;
  btn.disabled = true;
  try {
    const url = `${EMPLOYEE_FILE_API}?id=${encodeURIComponent(r.id)}&doc=doc_si_form_1&purpose=${purpose}`;
    const res = await fetch(url, { headers: await fileApiHeaders(), cache: 'no-store' });
    if (!res.ok) throw new Error(await fileApiError(res));
    const blob = new Blob([await res.blob()], { type: 'application/pdf' });
    const href = URL.createObjectURL(blob);
    const name = `SI Form 1 - ${r.code} - ${r.name}`.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.pdf';
    if (purpose === 'view'){
      if (tab) tab.location.href = href; else window.open(href, '_blank');
    } else if (purpose === 'download'){
      const a = document.createElement('a');
      a.href = href; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      flash(`Saved ${name}`);
    } else {
      const frame = $('pdfFrame');
      frame.onload = () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); }
        catch(e){ window.open(href, '_blank'); }
      };
      frame.src = href;
    }
    setTimeout(() => URL.revokeObjectURL(href), 10 * 60 * 1000);
  } catch(err){
    if (tab) tab.close();
    flash('Could not open SI Form 1: ' + (err && err.message ? err.message : err));
  } finally {
    btn.disabled = false;
  }
}

/* The table above as an Excel file, in the same layout as before. */
function exportSiStatus(){
  const rows = siStatus ? siStatus.rows : [];
  if (!rows.length){ flash('No active employees could be read from the portal.'); return; }
  const head = SI_HEAD;
  const aoa = [head, ...rows.map(r => [r.code, r.name, r.siNo, r.siTitle, r.siDate ? dmy(r.siDate) : '', r.basic, r.gross, r.allowance])];
  // totals: the employee count under Code, and live sums of the wages
  const MONEY = [5, 6, 7];
  const foot = head.map((h, i) => i === 0 ? rows.length : i === 1 ? 'employees'
    : MONEY.includes(i) ? aoa.slice(1).reduce((t, r) => t + (Number(r[i]) || 0), 0) : '');
  aoa.push(foot);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const totalRow = aoa.length - 1;
  totalCell(ws, totalRow, 0, 2, 'COUNTA', rows.length);
  MONEY.forEach(i => totalCell(ws, totalRow, i, 2, 'SUM', foot[i]));
  for (let row = 1; row < totalRow; row++){
    [0, 2].forEach(c => {
      const cell = ws[XLSX.utils.encode_cell({ r: row, c })];
      if (cell){ cell.t = 's'; cell.v = String(cell.v ?? ''); cell.z = '@'; }
    });
  }
  for (let row = 1; row < aoa.length; row++) MONEY.forEach(c => {
    const cell = ws[XLSX.utils.encode_cell({ r: row, c })];
    if (cell && cell.t === 'n') cell.z = '#,##0.00';
  });
  styleExport(ws, aoa.length, head.length, 1, [0, 2, 4]);
  ws['!cols'] = [8, 32, 11, 40, 12, 13, 13, 14].map(wch => ({ wch }));
  fitHeaderRows(ws, aoa, 1);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Social insurance status');
  const d = new Date(), pad = x => String(x).padStart(2, '0');
  XLSX.writeFile(wb, `Social Insurance Status - ${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}.xlsx`);
  flash(`Saved the social insurance status of ${rows.length} active employees.`);
}

/* ---------- screen ---------- */
function refresh(){
  const up = state.upload;
  $('salaryState').textContent = up ? `${up.name} — ${up.count} employees` : 'No file uploaded.';
  $('masterTools').hidden = !up;
  build();
  renderDrafts();
  const ready = state.rows.length > 0;
  $('results').hidden = !ready;
  $('btnPayroll').disabled = !payrollRows().length;
  $('btnTransfer').disabled = !transferRows().length;
  $('btnTaxes').disabled = !payrollRows().length;
  if (ready){
    renderPayroll(); renderTransfer();
    // the payroll table reads right to left: open it at its right edge
    const wrap = $('tblPayroll').parentElement;
    if (!wrap.dataset.placed){ wrap.scrollLeft = wrap.scrollWidth; wrap.dataset.placed = '1'; }
  }
  renderDebit();
  renderPayslips();

  const table = $('tblMismatch'); table.replaceChildren();
  const head = el('thead'), hr = el('tr');
  ['Payroll', 'Bank transfer', 'Source', 'Employee code', 'English name', 'ID No.', 'S.I. No.', 'Account', 'Reason'].forEach(l => hr.appendChild(el('th', null, l)));
  head.appendChild(hr); table.appendChild(head);
  const body = el('tbody');
  state.mismatches.forEach(row => {
    const tr = el('tr'), picked = state.choices[row.key] || { payroll: false, transfer: false };
    for (const [kind, allowed, why] of [
      ['payroll', row.canPayroll, row.why],
      ['transfer', row.canTransfer, row.canPayroll ? 'No valid bank account or net salary in the salary list, or no Arabic name in the portal' : row.why]]){
      const td = el('td', 'pick'), box = el('input');
      box.type = 'checkbox'; box.checked = allowed && !!picked[kind]; box.disabled = !allowed;
      box.setAttribute('aria-label', (kind === 'payroll' ? 'Add to payroll sheet: ' : 'Add to transfer sheet: ') + (row.name || row.code));
      if (!allowed) td.title = why;
      box.addEventListener('change', () => {
        state.choices[row.key] = Object.assign({ payroll: false, transfer: false }, state.choices[row.key], { [kind]: box.checked });
        refresh();
      });
      td.appendChild(box); tr.appendChild(td);
    }
    ['source', 'code', 'name', 'nationalId', 'siNo', 'bank', 'reason'].forEach(k => tr.appendChild(el('td', null, row[k])));
    body.appendChild(tr);
  });
  table.appendChild(body);
  $('mismatchSection').hidden = !state.mismatches.length;
  $('mismatchCount').textContent = state.mismatches.length + ' mismatches';
}

/* ---------- payslips: the user picks whose to print ---------- */
/* Picks are kept by employee code while the payroll is rebuilt (drafts,
   ticks, reloads); someone who drops out of the payroll sheet drops out
   of the picks. A new salary list or period starts with none ticked. */
const payslipPicks = () => state.payslipPicks || (state.payslipPicks = new Set());
const foldText = v => String(v ?? '').toLowerCase()
  .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  .replace(/[\u064B-\u0652\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/\s+/g, ' ').trim();
function payslipMatches(x, q){
  if (!q) return true;
  const e = x.emp;
  return String(e.code).includes(q) || foldText(e.nameEn).includes(q) || foldText(e.nameAr).includes(q);
}
function shownPayslipRows(){
  const q = foldText($('payslipSearch').value);
  // by code, the order people look a payslip up in
  return payrollRows().filter(x => payslipMatches(x, q))
    .sort((a, b) => (Number(a.emp.code) || 0) - (Number(b.emp.code) || 0));
}
function pickedPayslipRows(){
  const picks = payslipPicks();
  return payrollRows().filter(x => picks.has(x.emp.code))
    .sort((a, b) => (Number(a.emp.code) || 0) - (Number(b.emp.code) || 0));
}
function renderPayslips(){
  const all = payrollRows();
  $('payslipSection').hidden = !all.length;
  if (!all.length) return;
  const picks = payslipPicks();
  const inPayroll = new Set(all.map(x => x.emp.code));
  [...picks].forEach(c => { if (!inPayroll.has(c)) picks.delete(c); });

  const t = $('tblPayslips'); t.replaceChildren();
  const head = el('thead'), hr = el('tr');
  const allBox = el('input'); allBox.type = 'checkbox'; allBox.setAttribute('aria-label', 'Tick every employee shown');
  const th0 = el('th'); th0.appendChild(allBox); hr.appendChild(th0);
  ['Code', 'English name', 'Arabic name', 'Paid salary'].forEach(l => hr.appendChild(el('th', null, l)));
  head.appendChild(hr); t.appendChild(head);
  const body = el('tbody'), shown = shownPayslipRows();
  shown.forEach(x => {
    const tr = el('tr', picks.has(x.emp.code) ? 'on' : null);
    const td = el('td', 'pick'), box = el('input');
    box.type = 'checkbox'; box.checked = picks.has(x.emp.code);
    box.setAttribute('aria-label', 'Print payslip: ' + (x.emp.nameEn || x.emp.nameAr || x.emp.code));
    box.addEventListener('change', () => {
      if (box.checked) picks.add(x.emp.code); else picks.delete(x.emp.code);
      renderPayslips();
    });
    td.appendChild(box); tr.appendChild(td);
    tr.appendChild(el('td', null, x.emp.code));
    tr.appendChild(el('td', null, x.emp.nameEn));
    const ar = el('td', 'ar-cell', x.emp.nameAr); ar.dir = 'rtl'; tr.appendChild(ar);
    tr.appendChild(el('td', 'n', money(x.r.paid)));
    body.appendChild(tr);
  });
  if (!shown.length){
    const tr = el('tr'), td = el('td', null, 'No employees match the search.');
    td.colSpan = 5; tr.appendChild(td); body.appendChild(tr);
  }
  t.appendChild(body);
  const ticked = shown.filter(x => picks.has(x.emp.code)).length;
  allBox.checked = shown.length > 0 && ticked === shown.length;
  allBox.indeterminate = ticked > 0 && ticked < shown.length;
  allBox.disabled = !shown.length;
  allBox.addEventListener('change', () => {
    shown.forEach(x => { if (allBox.checked) picks.add(x.emp.code); else picks.delete(x.emp.code); });
    renderPayslips();
  });

  const n = pickedPayslipRows().length, per = window.PayslipTemplate.PER_PAGE;
  const pages = Math.ceil(n / per);
  $('payslipCount').textContent = `${n} of ${all.length} selected`;
  const btn = $('btnPrintPayslips');
  btn.disabled = !n;
  btn.textContent = n ? `Print ${n} payslip${n === 1 ? '' : 's'} (${pages} page${pages === 1 ? '' : 's'})` : 'Print payslips';
  btn.title = n ? '' : 'Tick at least one employee';
}

function printPayslips(){
  const rows = pickedPayslipRows();
  if (!rows.length || !state.portal) return;
  const period = state.portal.period, depts = state.departments || new Map();
  const slips = rows.map(x => {
    const d = depts.get(x.emp.code) || {};
    return {
      period,
      emp: { code: x.emp.code, name: x.emp.nameEn || x.emp.nameAr, title: x.emp.title,
             department: d.department || '', sector: d.sector || '', si: x.emp.si },
      p: x.p, r: x.r,
    };
  });
  const html = window.PayslipTemplate.pageHtml(slips, {
    title: `Payslips - ${period.label}`,
    logo: new URL('../logo.png', location.href).href,
  });
  const frame = $('printFrame');
  frame.onload = async () => {
    const doc = frame.contentDocument;
    try { await doc.fonts.ready; } catch(e){}
    // wait for the logo (one image, reused) before printing
    const img = doc.querySelector('img');
    if (img && !img.complete) await new Promise(res => { img.addEventListener('load', res, { once: true }); img.addEventListener('error', res, { once: true }); });
    frame.contentWindow.focus(); frame.contentWindow.print();
  };
  frame.removeAttribute('src');
  frame.srcdoc = html;
  logPrint(`Payslip - ${period.label}`, rows.map(x => x.emp.code));
  flash(`Printing ${rows.length} payslip${rows.length === 1 ? '' : 's'}.`);
}

let flashTimer = null;
function flash(msg){
  const n = $('toast');
  n.textContent = msg; n.classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => n.classList.remove('show'), 3200);
}

/* ---------- wiring ---------- */
function hookDrop(dropId, inputId, handler){
  const drop = $(dropId), input = $(inputId);
  const take = async file => {
    if (!file) return;
    drop.classList.add('busy');
    try { await handler(file); }
    catch(e){ flash(e.message); }
    finally { drop.classList.remove('busy'); input.value = ''; }
  };
  input.addEventListener('change', () => take(input.files[0]));
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => take(e.dataTransfer.files[0]));
}

/* Everything that came from, or was decided about, the last salary list:
   the list itself, mismatch choices, details looked up for people outside
   the period, the built rows and the debit order's figures. The portal
   period stays loaded. */
function clearUpload(){
  state.salaries = null; state.upload = null; state.choices = {};
  state.extras = {}; state.rows = []; state.mismatches = [];
  state.payslipPicks = new Set();
  state.debit = {};
  if (!$('debitSection').hidden) renderDebit();
}

async function boot(){
  await setupGate();
  fillPeriods();
  hookDrop('dropSalaries', 'fileSalaries', async file => {
    const people = readSalaries(await readBook(file));
    // A new list replaces everything from the last one: nothing carries over.
    clearUpload();
    state.salaries = people; state.upload = { name: file.name, count: people.length };
    refresh();
    loadExtras();
  });
  $('useDrafts').addEventListener('change', () => { state.drafts.use = $('useDrafts').checked; refresh(); });
  $('btnFetchDrafts').addEventListener('click', fetchDrafts);
  $('btnClearDrafts').addEventListener('click', () => { state.drafts.files = []; refresh(); flash('Drafts cleared.'); });
  $('periodSelect').addEventListener('change', loadPortal);
  $('btnReload').addEventListener('click', loadPortal);
  $('btnSiStatus').addEventListener('click', exportSiStatus);
  // the table loads the first time the section is opened
  $('siStatusSection').addEventListener('toggle', () => { if ($('siStatusSection').open && !siStatus) loadSiStatus(); });
  $('btnSiReload').addEventListener('click', loadSiStatus);
  $('btnTemplate').addEventListener('click', exportTemplate);
  $('btnPayroll').addEventListener('click', exportPayroll);
  $('btnTransfer').addEventListener('click', exportTransfer);
  $('btnTaxes').addEventListener('click', exportTaxes);
  $('btnExportDraftPeople').addEventListener('click', exportDraftPeople);
  $('btnPrintDebit').addEventListener('click', printDebit);
  $('btnPrintPayslips').addEventListener('click', printPayslips);
  $('payslipSearch').addEventListener('input', renderPayslips);
  $('btnPayslipAll').addEventListener('click', () => { shownPayslipRows().forEach(x => payslipPicks().add(x.emp.code)); renderPayslips(); });
  $('btnPayslipNone').addEventListener('click', () => { payslipPicks().clear(); renderPayslips(); });
  $('btnForget').addEventListener('click', () => {
    clearUpload(); refresh(); flash('Uploaded file cleared.');
  });
  window.addEventListener('resize', () => { if (!$('debitSection').hidden) renderDebit(); });
  // the default account, branch and signatory for the debit order
  if (window.LISTS) LISTS.loadFormDefaults().then(() => {
    if (state.debit.values && !state.debit.edited) Object.assign(state.debit.values, debitDefaults());
    renderDebit();
  }).catch(() => {});
  refresh();
  await loadPortal();
}

boot().catch(err => flash('Could not start: ' + err.message));

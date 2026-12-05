/* Payroll taxes drafts already filed this year, for the Payroll transfer.

   The files are the Tax Authority's private-sector salary form (نموذج القطاع
   الخاص): the CSV this page exports, or the Excel form with the Arabic titles
   row above the coded header row. Each file is named for its month:
     01, 02 ... 12            the month's basic payroll (الصرفية الأساسية)
     add 01, add 02 ...       an additional payroll in that month (الصرفية الإضافية)
   (anything after the number is ignored, so "add 03 bonus.csv" is read as an
   additional draft for March).

   The salary tax is worked out the way the Tax Authority's payroll system
   does it: cumulatively from the start of the year, by days.
     net income of a draft  = total entitlements (the DTE columns)
                              − employee S.I. share − exempt deductions (DAE)
     cumulative net income  = every earlier draft + this month
     annual base            = cumulative net × 360 ÷ days worked so far
                              − annual personal exemption
     tax due to date        = tax(annual base) × days worked so far ÷ 360
     this month's tax       = tax due to date − tax already counted for the
                              earlier drafts
   The tax already counted for a draft is its TC535 (tax for the period) when
   the file carries it (a file downloaded back from the Tax Authority), and
   otherwise the same calculation run draft by draft.
   Days worked are each month's EI130 from its basic draft (30 when blank);
   an additional draft adds income, never days. */
window.TAX_DRAFTS = (function(){

const num = v => {
  if (v == null || v === '' || v === '-') return 0;
  const n = parseFloat(String(v).replace(/,/g, '').trim());
  return isNaN(n) ? 0 : n;
};
const blank = v => v == null || String(v).trim() === '' || String(v).trim() === '-';
const digitsOf = v => String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '');
const codeKey = v => { const s = digitsOf(v); return s ? String(Number(s)) : String(v ?? '').trim(); };
const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100;

/* "01", "1", "add 01", "Add_1", "ADD-03 bonus" ... */
function parseName(fileName){
  const base = String(fileName || '').replace(/\.[^.]+$/, '').trim();
  const m = /^(add)?[\s._-]*(\d{1,2})(?!\d)/i.exec(base);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return { kind: m[1] ? 'add' : 'basic', month };
}

const DTE_SKIP = new Set(['DTE295']);                     // the total, an output
const DAE_EXEMPT = ['DAE420', 'DAE425', 'DAE435', 'DAE440'];
const DAE_FUNDS = ['DAE450', 'DAE451', 'DAE455', 'DAE460', 'DAE465'];   // their total is DAE470

/* The rows of one draft. Throws when there is no coded header row. */
function readDraft(wb){
  let found = null;
  for (const sheet of wb.SheetNames){
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: '' });
    const head = rows.slice(0, 20).findIndex(r => r.some(c => String(c).trim().toUpperCase() === 'EI010'));
    if (head !== -1){ found = { rows, head }; break; }
  }
  if (!found) throw new Error('no coded header row (EI010, EI015 ...) was found');
  const { rows, head } = found;
  const col = {};
  rows[head].forEach((c, i) => { const k = String(c).trim().toUpperCase(); if (k && !(k in col)) col[k] = i; });
  const cell = (r, k) => (k in col ? r[col[k]] : '');
  const dteCols = Object.keys(col).filter(k => /^DTE\d+$/.test(k) && !DTE_SKIP.has(k));
  const out = [];
  for (const r of rows.slice(head + 1)){
    const code = codeKey(cell(r, 'EI010')), nationalId = digitsOf(cell(r, 'EI025'));
    if (!/^\d+$/.test(code) && !nationalId) continue;        // blank and total rows
    let gross = dteCols.reduce((s, k) => s + num(cell(r, k)), 0);
    if (!gross && !blank(cell(r, 'DTE295'))) gross = num(cell(r, 'DTE295'));
    const status = String(cell(r, 'EI070')).trim();
    const funds = blank(cell(r, 'DAE470')) ? DAE_FUNDS.reduce((s, k) => s + num(cell(r, k)), 0) : num(cell(r, 'DAE470'));
    out.push({
      code: /^\d+$/.test(code) ? code : '', nationalId, name: String(cell(r, 'EI015') || '').trim(),
      days: num(cell(r, 'EI130')),
      gross,
      insured: status !== '' && Number(status) !== 21,
      siWage: num(cell(r, 'EI110')),
      siShare: blank(cell(r, 'DAE405')) ? null : num(cell(r, 'DAE405')),
      health: num(cell(r, 'DAE410')),
      exempt: DAE_EXEMPT.reduce((s, k) => s + num(cell(r, k)), 0) + funds,
      tax: blank(cell(r, 'TC535')) ? null : num(cell(r, 'TC535')),
    });
  }
  if (!out.length) throw new Error('no employee rows were found under the coded header row');
  return out;
}

/* Which uploaded drafts count towards a payroll month: the basic drafts of
   the earlier months and the additional drafts up to and including it. */
function usage(file, month){
  if (file.month > month) return { used: false, why: 'After the payroll month' };
  if (file.kind === 'basic' && file.month === month) return { used: false, why: 'Same month as the payroll being worked out (worked out here instead)' };
  return { used: true, why: '' };
}

/* Every employee's earlier drafts, in filing order, for a payroll month.
   A month with two basic drafts keeps the one uploaded last. */
function buildIndex(files, month, settings){
  const pct = Number(settings.empRatePct) || 0;
  const used = files.filter(f => usage(f, month).used);
  const lastBasic = new Map();
  used.forEach(f => { if (f.kind === 'basic') lastBasic.set(f.month, f); });
  const ordered = used.filter(f => f.kind === 'add' || lastBasic.get(f.month) === f)
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.month - b.f.month) || ((a.f.kind === 'add') - (b.f.kind === 'add')) || (a.i - b.i))
    .map(x => x.f);
  const people = new Map(), byId = new Map();
  for (const f of ordered){
    for (const r of f.rows){
      let key = r.code || ('id:' + r.nationalId);
      if (!people.has(key) && r.nationalId && byId.has(r.nationalId)) key = byId.get(r.nationalId);
      if (!people.has(key)) people.set(key, { steps: [] });
      if (r.nationalId && !byId.has(r.nationalId)) byId.set(r.nationalId, key);
      const basic = f.kind === 'basic';
      const si = r.siShare != null ? r.siShare : (basic && r.insured ? r.siWage * pct / 100 : 0);
      people.get(key).steps.push({
        month: f.month, kind: f.kind, file: f.name,
        net: r.gross - si - r.health - r.exempt,
        days: basic && r.days > 0 ? Math.min(30, r.days) : null,
        tax: r.tax,
      });
    }
  }
  return { people, byId, files: ordered };
}

function find(index, code, nationalId){
  if (!index) return null;
  const c = codeKey(code);
  if (c && index.people.has(c)) return index.people.get(c);
  const id = digitsOf(nationalId);
  if (id && index.byId.has(id)) return index.people.get(index.byId.get(id));
  return null;
}

/* This month's tax for one employee.
     hist          from find(), or null for someone with no earlier draft
     taxable       this month's taxable salary (gross − employee S.I. share)
     month, days   the payroll month and its days worked (30)
     settings      { exemption, brackets } */
function monthTax(hist, taxable, month, days, settings){
  const exemption = Number(settings.exemption) || 0;
  const annualTax = income => window.PayrollFormulas.annualTax(income, settings.brackets);
  const dayMap = new Map();
  let cumNet = 0, counted = 0;
  const due = upTo => {
    const d = [...dayMap].filter(([m]) => m <= upTo).reduce((s, [, v]) => s + v, 0) || 30;
    const base = Math.max(0, cumNet * 360 / d - exemption);
    return { d, base, tax: annualTax(base) * d / 360 };
  };
  for (const s of (hist ? hist.steps : [])){
    if (s.days != null) dayMap.set(s.month, s.days);
    else if (!dayMap.has(s.month)) dayMap.set(s.month, 30);
    cumNet += s.net;
    const owed = due(s.month).tax;
    counted += s.tax != null ? s.tax : owed - counted;
  }
  const earlierNet = cumNet;
  dayMap.set(month, days || 30);
  cumNet += taxable;
  const now = due(month);
  return {
    tax: round2(now.tax - counted),
    dueToDate: round2(now.tax), counted: round2(counted),
    earlierNet: round2(earlierNet), cumNet: round2(cumNet), days: now.d, base: round2(now.base),
    drafts: hist ? hist.steps.length : 0,
    months: hist ? [...new Set(hist.steps.map(s => s.month))].length : 0,
  };
}

return { parseName, readDraft, usage, buildIndex, find, monthTax };
})();

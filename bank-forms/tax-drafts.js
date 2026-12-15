/* Payroll taxes drafts already filed this year, for the Payroll transfer.

   The files are the Tax Authority's private-sector salary form (نموذج القطاع
   الخاص): the CSV this page exports, or the Excel form with the Arabic titles
   row above the coded header row. Each file is named for its month:
     01, 02 ... 12            the month's basic payroll (الصرفية الأساسية)
     01-1, 01-2 ... 12-1 ...  an additional payroll in that month (الصرفية الإضافية):
                              "01-1" is January's first additional draft,
                              "01-2" its second, and so on
     add 01, add 02 ...       also read as an additional draft (older naming)
   (anything after that is ignored, so "03-1 bonus.csv" is read as March's
   first additional draft and "01 2026.csv" as January's monthly draft).
   Additional drafts count in their number's order, after the month's
   monthly draft.

   The salary tax is worked out the way the Tax Authority's payroll system
   does it: cumulatively from the start of the year, by days.
     net income of a draft  = total entitlements (the DTE columns)
                              − employee S.I. share − exempt deductions (DAE)
     cumulative net income  = every earlier draft + this month
     annual base            = cumulative net × 360 ÷ days worked so far
                              − annual personal exemption, rounded down
                              to the nearest 10 pounds
     tax due to date        = tax(annual base) × days worked so far ÷ 360
     this month's tax       = tax due to date − tax already counted for the
                              earlier drafts
   The tax already counted for a draft is, when the file carries it (a file
   downloaded back from the Tax Authority, or a form fetched from it), its
   TC530 (total tax due to date) less TC540 (tax counted before it), never
   below zero (the Tax Authority refunds nothing when the tax due falls); otherwise
   the same calculation run draft by draft. (END705 is the employee's net pay
   in the Tax Authority's data, so it is not read as tax.) When a draft carries
   TC505, the Tax Authority's own taxable income for the period, that is used
   as the draft's taxable income.

   A file's columns are found by their codes (EI010, DTE160 ...) or, when it
   has no row of codes, by the form's Arabic column titles (TITLES below,
   from the Payroll Draft Items sheet). Two titles are shared by two
   columns each (علاوات خاصة معفاة: DTE180 then DAE420; نصيب العامل في
   الأرباح: DTE230 then DAE440); they are taken in the form's order.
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

/* "01", "1", "01-1", "01_2", "1 - 3 bonus", "add 01", "ADD-03 bonus" ...
   kind 'basic' or 'add'; seq orders a month's additional drafts (01-1 is 1). */
function parseName(fileName){
  const base = String(fileName || '').replace(/\.[^.]+$/, '').trim();
  let m = /^add[\s._-]*(\d{1,2})(?!\d)(?:[\s._-]+(\d{1,2})(?!\d))?/i.exec(base);
  if (m){
    const month = Number(m[1]);
    return month >= 1 && month <= 12 ? { kind: 'add', month, seq: m[2] ? Number(m[2]) : 0 } : null;
  }
  m = /^(\d{1,2})(?!\d)(?:\s*[-_.(]\s*(\d{1,2})(?!\d)|\s+(\d{1,2})(?![\d]))?/.exec(base);
  if (m && m[2] == null && m[3] != null) m[2] = m[3];
  if (!m) return null;
  const month = Number(m[1]);
  if (month < 1 || month > 12) return null;
  if (m[2] != null && Number(m[2]) >= 1) return { kind: 'add', month, seq: Number(m[2]) };
  return { kind: 'basic', month, seq: 0 };
}

/* A draft's name in words: "Monthly" or "Additional 2". */
const label = f => f.kind === 'add' ? 'Additional' + (f.seq ? ' ' + f.seq : '') : 'Monthly';

/* Filing order: by month, the monthly draft first, then the additional
   drafts by their number (01-1, 01-2 ...), then by name. */
const fileOrder = (a, b) => (a.month - b.month) || ((a.kind === 'add') - (b.kind === 'add'))
  || ((a.seq || 0) - (b.seq || 0)) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true });

const TITLES = {
  EI005: "مسلسل",
  EI010: "كود الموظف",
  EI015: "اسم الموظف",
  EI020: "الجنسية",
  EI025: "الرقم القومي",
  EI026: "رقم جواز السفر",
  EI027: "رقم جواز السفر الجديد",
  EI030: "رقم التليفون",
  EI035: "حالة تصريح العمل لغير المصريين",
  EI040: "رقم تصريح العمل",
  EI045: "الوظيفة",
  EI055: "اسم الجهة/الفرع",
  EI060: "المعاملة الضريبية",
  EI065: "رقم التسجيل الضريبي لجهة العمل الأصلية",
  EI130: "مدة العمل",
  EI070: "الحالة التأمينية",
  EI075: "الرقم التأمينى",
  EI080: "تاريخ الالتحاق بالتأمينات",
  EI085: "قسط مدة سابقة",
  EI090: "تاريخ نهاية الخدمة",
  EI095: "تاريخ انتهاء الاشتراك من التأمينات الاجتماعية",
  EI100: "الأجر الشامل",
  EI105: "بدلات غير خاضعة تأمينيأ",
  EI110: "الأجر التأميني",
  EI115: "حالة التأمين الصحي الشامل",
  EI120: "عدد الزوجات الغير عاملات (التأمين الصحي الشامل)",
  EI125: "عدد المعالين (التأمين الصحي الشامل)",
  DTE160: "المرتب الأساسي",
  DTE170: "مكافات وحوافز/أجر إضافي/منح",
  DTE180: "علاوات خاصة معفاة",
  DTE175: "علاوات خاصة خاضعة",
  DTE190: "عمولات",
  DTE230: "نصيب العامل في الأرباح",
  DTE235: "مقابل الخدمة",
  DTE260: "البقشيش",
  DTE240: "مرتبات ومكافات رؤساء اعضاء مجلس الادارة (مقابل العمل الإداري)",
  DTE245: "المقابل النقدى لرصيد الاجازات أثناء الخدمة",
  DTE250: "مكافأة نهاية الخدمة الخاضعة",
  DTE255: "مبالغ منصرفة بقوانين خاصة (الجزء المعفي منها)",
  DTE265: "إضافات وبدلات اخرى خاضعة",
  DTE270: "ما تحملته المنشاة من ضريبة مرتبات",
  DTE275: "ما تحملته المنشاة من التأمينات الاجتماعية",
  DTE280: "مبالغ خاضعة منصرفة بصورة ربع سنوية",
  DTE285: "مبالغ خاضعة منصرفة بصورة نصف سنوية",
  DTE290: "مبالغ خاضعة منصرفة بصورة سنوية",
  DTE200: "مزايا: السيارات",
  DTE205: "مزايا: الهواتف المحمولة",
  DTE210: "مزايا: قروض وسلف",
  DTE215: "مزايا: التأمين على الحياة (حصة صاحب العمل)",
  DTE220: "مزايا: اسهم الشركة داخل مصر او خارج مصر",
  DTE225: "مزايا أخرى",
  DTE295: "اجمالى الاستحقاقات",
  DAE405: "حصة العامل فى التأمينات الإجتماعية والمعاشات",
  DAE410: "حصة العامل المستقطعة في التأمين الصحي الشامل",
  DAE415: "مبالغ معفاة بقوانين خاصة",
  DAE420: "علاوات خاصة معفاة",
  DAE425: "العلاوة الاجتماعية/الإضافية لجهات حكومية و ق.ع. وغير خاضع للخدمة المدنية",
  DAE430: "الاعفاء الشخصى",
  DAE435: "اقساط (مدة سابقة/اعارة/اعتبارية)",
  DAE440: "نصيب العامل في الأرباح",
  DAE450: "اشتراكات العاملين فى صناديق التامين التى تنشاء طبقا لاحكام ق 54 لسنة 75",
  DAE451: "اشتراكات العاملين فى صناديق التامين التى تنشأ طبقا لاحكام ق 155 لسنة 2024",
  DAE455: "أقساط التأمين على حياة الممول لمصلحتة ومصلحةزوجته وأولاده القصر",
  DAE460: "أقساط التأمين الصحي",
  DAE465: "أقساط تأمين لإستحقاق معاش",
  DAE470: "إجمالي اشتراكات صناديق التأمين",
  DAE475: "اجمالى الاستقطاعات",
  TC505: "صافى الدخل (وعاء الفتره)",
  TC510: "الوعاء السنوى",
  TC515: "الضريبة المستحقة عن الفترة للعمالة الاصلية",
  TC520: "الضريبة المستحقة عن الفترة للعمالة المدرجه بنموذج 3 مرتبات",
  TC525: "الضريبة المستحقة عن الفترة للعمالة المدرجه بنموذج 2 مرتبات",
  TC530: "اجمالى الضريبة المستحقة عن جميع انواع العمالة",
  END705: "الضريبة المحتسبة عن الفترة",
  TC535: "الضريبة المحتسبة عن الفترات السابقة للمعاملات الضريبية 1 و4 و5 و6 و7",
  TC540: "الضريبة المحتسبة عن الفترة للمعاملات الضريبية 1 و4 و5 و6 و7",
  TC545: "الضريبة المحتسبة عن الفترات السابقة للمعاملة ضريبية 2",
  TC550: "الضريبة المحتسبة عن الفترة للمعاملة ضريبية 2",
  TC555: "الضريبة المحتسبة عن الفترات السابقة للمعاملة ضريبية 3",
  TC560: "الضريبة المحتسبة عن الفترة للمعاملة ضريبية 3",
  TC565: "صافي الأجر النهائي",
  NAD610: "مشاركه اجتماعيه استقطاع لصندوق الشهداء وما فى حكمها",
  CLD825: "دعم ذوي الهمم (قانون 200 لسنة 2020)",
  NAD615: "اضافات: قيمة السلفة/قروض",
  NAD620: "اضافات: قيمة مكافأة نهاية الخدمة الغير خاضعة",
  NAD625: "اضافات: قيمة رصيد الأجازات الغير خاضعة",
  NAD630: "اضافات أخرى",
  NAD635: "استقطاعات: نفقة",
  NAD640: "استقطاعات: قيمة قسط السلفة/القرض",
  NAD645: "استقطاعات: اشتراكات نقابات/أندية",
  NAD650: "استقطاعات: جزاءات",
  NAD655: "استقطاعات: قيمة قسط بوليصة التأمين على الحياة",
  NAD660: "استقطاعات أخرى",
  CLD805: "حصة الشركة في التأمينات الاجتماعية",
  CLD810: "حصة الشركة في التأمين الصحي الشامل",
  CLD815: "المساهمة فى صندوق الشهداء",
  CLD820: "الدمغات",
  NAD665: "المبالغ المحولة فعلياً",
};

/* Arabic titles compared loosely: spaces, tatweel, hamza forms, ى/ي and ة/ه. */
const looseAr = v => String(v ?? '').replace(/[\u0640\u064B-\u0652]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^\u0600-\u06FFA-Za-z0-9]/g, '').toLowerCase();
const CODES = Object.keys(TITLES);
const BY_TITLE = new Map();
CODES.forEach(c => { const k = looseAr(TITLES[c]); if (!BY_TITLE.has(k)) BY_TITLE.set(k, []); BY_TITLE.get(k).push(c); });

/* A header row's cells as codes: a cell holding a code is that code, one
   holding a form title is the next unused code with that title. */
function headerCodes(row){
  const taken = new Set();
  return row.map(cell => {
    const t = String(cell ?? '').trim().toUpperCase();
    if (CODES.includes(t)){ taken.add(t); return t; }
    const options = BY_TITLE.get(looseAr(cell)) || [];
    const c = options.find(o => !taken.has(o));
    if (c){ taken.add(c); return c; }
    return '';
  });
}

const DTE_SKIP = new Set(['DTE295']);                     // the total, an output
const DAE_EXEMPT = ['DAE415', 'DAE420', 'DAE425', 'DAE435', 'DAE440'];
const DAE_FUNDS = ['DAE450', 'DAE451', 'DAE455', 'DAE460', 'DAE465'];   // their total is DAE470

/* The rows of one draft. Throws when there is no coded header row. */
function readDraft(wb){
  // the header is the row naming the most form columns, by code or title,
  // and it must name the employee code or the national ID
  let found = null;
  for (const sheet of wb.SheetNames){
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, raw: true, defval: '' });
    rows.slice(0, 40).forEach((r, i) => {
      const codes = headerCodes(r), hits = codes.filter(Boolean).length;
      if (hits >= 5 && (codes.includes('EI010') || codes.includes('EI025')) && (!found || hits > found.hits))
        found = { rows, head: i, codes, hits };
    });
    if (found) break;
  }
  if (!found) throw new Error('no header row was found: the columns need the form\'s codes (EI010, DTE160 ...) or its Arabic titles (كود الموظف، المرتب الأساسي ...)');
  const { rows, head } = found;
  const col = {};
  found.codes.forEach((k, i) => { if (k && !(k in col)) col[k] = i; });
  // a row of codes just under a titles row is a header too, not an employee
  const start = rows[head + 1] && headerCodes(rows[head + 1]).filter(Boolean).length >= 5 ? head + 2 : head + 1;
  const cell = (r, k) => (k in col ? r[col[k]] : '');
  const dteCols = Object.keys(col).filter(k => /^DTE\d+$/.test(k) && !DTE_SKIP.has(k));
  const out = [];
  for (const r of rows.slice(start)){
    const code = codeKey(cell(r, 'EI010')), nationalId = digitsOf(cell(r, 'EI025'));
    if (!/^\d+$/.test(code) && !nationalId) continue;        // blank and total rows
    let gross = dteCols.reduce((s, k) => s + num(cell(r, k)), 0);
    if (!gross && !blank(cell(r, 'DTE295'))) gross = num(cell(r, 'DTE295'));
    const status = String(cell(r, 'EI070')).trim();
    const funds = blank(cell(r, 'DAE470')) ? DAE_FUNDS.reduce((s, k) => s + num(cell(r, k)), 0) : num(cell(r, 'DAE470'));
    out.push({
      code: /^\d+$/.test(code) ? code : '', nationalId, siNo: digitsOf(cell(r, 'EI075')).replace(/^0+/, ''),
      name: String(cell(r, 'EI015') || '').trim(),
      days: num(cell(r, 'EI130')),
      gross,
      insured: status !== '' && Number(status) !== 21,
      siWage: num(cell(r, 'EI110')),
      siShare: blank(cell(r, 'DAE405')) ? null : num(cell(r, 'DAE405')),
      health: num(cell(r, 'DAE410')),
      exempt: DAE_EXEMPT.reduce((s, k) => s + num(cell(r, k)), 0) + funds,
      // The tax counted for this draft: TC530 (total tax due to date) less
      // TC540 (what was counted before it), never below zero — when the tax
      // due to date falls, the Tax Authority charges nothing that month and
      // refunds nothing (its TC535 is then blank). END705 is not used: in
      // the Tax Authority's data it holds the employee's net pay, not tax.
      tax: blank(cell(r, 'TC530')) ? null : Math.max(0, num(cell(r, 'TC530')) - num(cell(r, 'TC540'))),
      taxToDate: blank(cell(r, 'TC530')) ? null : num(cell(r, 'TC530')),
      // the Tax Authority's own taxable income for the period (TC505), which
      // has the monthly personal exemption (DAE430) already taken off
      etaTaxable: blank(cell(r, 'TC505')) ? null : num(cell(r, 'TC505')),
      personal: num(cell(r, 'DAE430')),
      // the employee's martyrs' fund deduction (NAD610), else the company's contribution line (CLD815)
      martyrs: blank(cell(r, 'NAD610')) ? num(cell(r, 'CLD815')) : num(cell(r, 'NAD610')),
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
   Every uploaded draft is used. When a month has more than one monthly
   draft, the first (in file-name order) is that month's monthly draft for
   each employee and gives the days worked; the others add their income the
   way an additional draft does.
   A person is the same person across drafts, and is matched to the payroll,
   by ID No. (EI025) first, then S.I. No. (EI075), and only then by code. */
function buildIndex(files, month, settings){
  const pct = Number(settings.empRatePct) || 0;
  const used = files.filter(f => usage(f, month).used);
  const ordered = used.slice().sort(fileOrder);
  const people = [], byId = new Map(), bySi = new Map(), byCode = new Map();
  const lookup = (id, si, code) => (id && byId.get(id)) || (si && bySi.get(si)) || (code && byCode.get(code)) || null;
  for (const f of ordered){
    for (const r of f.rows){
      let p = lookup(r.nationalId, r.siNo, r.code);
      if (!p){ p = { code: '', name: '', nationalId: '', siNo: '', steps: [], basicMonths: new Set() }; people.push(p); }
      // fill in what this draft adds, and index the person by it
      if (r.nationalId && !p.nationalId) p.nationalId = r.nationalId;
      if (r.siNo && !p.siNo) p.siNo = r.siNo;
      if (r.code) p.code = r.code;
      if (r.name) p.name = r.name;
      if (p.nationalId && !byId.has(p.nationalId)) byId.set(p.nationalId, p);
      if (p.siNo && !bySi.has(p.siNo)) bySi.set(p.siNo, p);
      if (p.code && !byCode.has(p.code)) byCode.set(p.code, p);
      // a second monthly draft for the same month counts like an additional one
      const basic = f.kind === 'basic' && !p.basicMonths.has(f.month);
      if (basic) p.basicMonths.add(f.month);
      const si = r.siShare != null ? r.siShare : (basic && r.insured ? r.siWage * pct / 100 : 0);
      p.steps.push({
        month: f.month, kind: basic ? 'basic' : 'add', file: f.name,
        // the Tax Authority's taxable income when the draft carries it (with
        // its personal exemption put back: the exemption is taken off once,
        // for the year, below); otherwise worked out from the columns
        net: r.etaTaxable != null ? r.etaTaxable + (r.personal || 0) : r.gross - si - r.health - r.exempt,
        etaTaxable: r.etaTaxable,
        days: basic && r.days > 0 ? Math.min(30, r.days) : null,
        tax: r.tax, taxToDate: r.taxToDate, martyrs: r.martyrs || 0, gross: r.gross || 0,
      });
    }
  }
  return { people, byId, bySi, byCode, files: ordered };
}

/* An employee's drafts: by ID No., then S.I. No., then code. */
function find(index, code, nationalId, siNo){
  if (!index) return null;
  const id = digitsOf(nationalId), si = digitsOf(siNo).replace(/^0+/, ''), c = codeKey(code);
  return (id && index.byId.get(id)) || (si && index.bySi.get(si)) || (c && index.byCode.get(c)) || null;
}

/* Who is in the drafts: one line per person, for the list on the page.
   taxable  the year's taxable salary in the drafts (gross − employee S.I.
            − exemptions and funds), before the personal exemption
   gross    the year's total earnings in the drafts
   taxCalc  the tax due to date worked out from the annual taxable amount
            (taxable annualised by the days, less the personal exemption,
            rounded down to 10 pounds, then taxed for the days worked)
   taxPaid  the tax the drafts count as paid, worked out the same way as
            monthTax does for the earlier drafts
   martyrs  the martyrs' fund in the drafts */
function summary(index, settings){
  if (!index) return [];
  return index.people.map(p => ({
    person: p, code: p.code, name: p.name, nationalId: p.nationalId, siNo: p.siNo,
    monthly: p.steps.filter(s => s.kind === 'basic').length,
    additional: p.steps.filter(s => s.kind === 'add').length,
    months: [...new Set(p.steps.map(s => s.month))].sort((a, b) => a - b),
    net: round2(p.steps.reduce((t, s) => t + s.net, 0)),
    ...(() => {
      // annual taxable salary as the Tax Authority shows it: the year's
      // taxable income annualised by the days worked (× 360 ÷ days), after
      // the personal exemption, before rounding to 10 pounds
      const st = settings ? taxCounted(p, settings) : null;
      const d = st ? st.due(Math.max(0, ...p.steps.map(s => s.month))).d : 30 * new Set(p.steps.map(s => s.month)).size;
      const eta = p.steps.every(s => s.etaTaxable != null);
      const annual = eta ? p.steps.reduce((t, s) => t + s.etaTaxable, 0) * 360 / d
        : Math.max(0, p.steps.reduce((t, s) => t + s.net, 0) * 360 / d - (settings ? Number(settings.exemption) || 0 : 0));
      return { annual: round2(annual), days: d };
    })(),
    gross: round2(p.steps.reduce((t, s) => t + (s.gross || 0), 0)),
    ...(() => {
      if (!settings) return { taxPaid: 0, taxCalc: 0, base: 0 };
      const st = taxCounted(p, settings);
      const due = st.due(Math.max(0, ...p.steps.map(s => s.month)));
      return { taxPaid: round2(st.counted), taxCalc: round2(due.tax), base: round2(due.base) };
    })(),
    martyrs: round2(p.steps.reduce((t, s) => t + (s.martyrs || 0), 0)),
  }));
}

/* This month's tax for one employee.
     hist          from find(), or null for someone with no earlier draft
     taxable       this month's taxable salary (gross − employee S.I. share)
     month, days   the payroll month and its days worked (30)
     settings      { exemption, brackets } */
/* The tax counted for an employee's earlier drafts: each draft's END705,
   or TC530 as the total to date, or else what was due to date then. */
function taxCounted(hist, settings){
  const exemption = Number(settings.exemption) || 0;
  const annualTax = income => window.PayrollFormulas.annualTax(income, settings.brackets);
  const st = { dayMap: new Map(), cumNet: 0, counted: 0 };
  st.due = upTo => {
    const d = [...st.dayMap].filter(([m]) => m <= upTo).reduce((s, [, v]) => s + v, 0) || 30;
    // rounded down to the nearest 10 pounds, as the tax law and the Tax Authority's system do
    const base = Math.floor(Math.max(0, st.cumNet * 360 / d - exemption) / 10 + 1e-9) * 10;
    return { d, base, tax: annualTax(base) * d / 360 };
  };
  for (const s of (hist ? hist.steps : [])){
    if (s.days != null) st.dayMap.set(s.month, s.days);
    else if (!st.dayMap.has(s.month)) st.dayMap.set(s.month, 30);
    st.cumNet += s.net;
    const owed = st.due(s.month).tax;
    if (s.tax != null) st.counted += s.tax;
    else if (s.taxToDate != null) st.counted = s.taxToDate;
    else st.counted = Math.max(st.counted, owed);   // tax already counted is never given back
  }
  return st;
}

function monthTax(hist, taxable, month, days, settings){
  const st = taxCounted(hist, settings);
  const dayMap = st.dayMap, due = st.due, counted = st.counted;
  const earlierNet = st.cumNet;
  dayMap.set(month, days || 30);
  st.cumNet += taxable;
  const cumNet = st.cumNet;
  const now = due(month);
  return {
    // never below zero: a month whose tax due to date is less than what was
    // already counted pays nothing, as in the Tax Authority's system
    tax: round2(Math.max(0, now.tax - counted)),
    dueToDate: round2(now.tax), counted: round2(counted),
    earlierNet: round2(earlierNet), cumNet: round2(cumNet), days: now.d, base: round2(now.base),
    drafts: hist ? hist.steps.length : 0,
    months: hist ? [...new Set(hist.steps.map(s => s.month))].length : 0,
  };
}

return { parseName, label, fileOrder, readDraft, usage, buildIndex, find, summary, taxCounted, monthTax, TITLES };
})();

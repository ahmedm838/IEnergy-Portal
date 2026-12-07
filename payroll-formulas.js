/* Payroll formulas, shared by every page that works out a salary.

   One file, three users:
     - the Salary Calculator (salary-calculator/app.js) and its payslip
     - Bank forms > Payroll transfer (bank-forms/payroll-calc.js)
     - Settings > Payroll > Payroll formulas (the attendance tracker), which
       edits the formulas, checks them and shows a worked example

   The formulas themselves live in app_settings under the key
   "payroll_formulas", edited on the Settings page. DEFAULT_ROWS below is
   the set used when nothing has been saved, and is exactly what the two
   pages had written into their code before the formulas became editable,
   so nothing changes until somebody edits them.

   Each row is one result:
     key       the name later formulas use for it (fixed for built-in rows)
     label     what people read
     calc      formula for the Salary Calculator and its payslip
     transfer  formula for the Payroll transfer; blank = same as calc
     custom    true for a helper row somebody added; can be removed
     tax_col   the payroll taxes draft column (نموذج القطاع الخاص code, such as
               DTE160) the row's Payroll transfer value is written to; blank =
               not in the draft. Several rows on one column are added up.

   A formula can use the inputs, the Settings values and any row ABOVE it.

   Formula language: numbers, + - * / and brackets, comparisons
   (< <= > >= == !=, true = 1) and these functions:
     max(a, b, ...)  min(a, b, ...)  abs(x)
     round(x)  round(x, 2)   nearest whole number / to 2 decimals
     roundup(x)              up to the next whole pound
     rounddown(x)            down to the whole pound
     if(test, then, else)
     tax(annual)             the annual salary tax from the Settings tax table

   Written as a plain script that sets globalThis.PayrollFormulas, so the
   static pages load it with a <script> tag and the tracker imports it. */
(function (root) {
  'use strict';

  /* What the calculation is given. The Salary Calculator's fields and the
     Payroll transfer's upload and attendance fill these. */
  const INPUTS = [
    { key: 'basic', label: 'Basic salary' },
    { key: 'si_basic_wage', label: 'S.I. basic wage' },
    { key: 'si_gross_wage', label: 'S.I. gross wage', note: 'from the Employee Database; Payroll transfer only' },
    { key: 'allowances', label: 'Allowances' },
    { key: 'incentive', label: 'Incentive' },
    { key: 'bonus', label: 'Bonus' },
    { key: 'overtime_hours', label: 'Overtime hours' },
    { key: 'deducted_days', label: 'Deducted days' },
    { key: 'late_hours', label: 'Late hours' },
    { key: 'penalty_days', label: 'Penalty days' },
    { key: 'adjusted_days', label: 'Adjusted days' },
    { key: 'adjusted_hours', label: 'Adjusted hours' },
    { key: 'salary_adjustment', label: 'Salary adjustment' },
    { key: 'medical_insurance', label: 'Medical insurance' },
    { key: 'salary_advance', label: 'Salary advance' },
  ];

  /* Values from the same Settings tab. */
  const SETTINGS = [
    { key: 'employee_si_pct', label: 'Employee S.I. share (%)' },
    { key: 'company_si_pct', label: 'Company S.I. share (%)' },
    { key: 'personal_exemption', label: 'Annual personal exemption' },
    { key: 'late_grace', label: 'Late grace hours' },
  ];

  /* Every column of the payroll taxes draft (the Tax Authority's
     private-sector form), in the form's own order. */
  const TAX_DRAFT_COLUMNS = ['EI005','EI010','EI015','EI020','EI025','EI026','EI027','EI030','EI035','EI040','EI045','EI055','EI060',
    'EI065','EI130','EI070','EI075','EI080','EI085','EI090','EI095','EI100','EI105','EI110','EI115','EI120','EI125',
    'DTE160','DTE170','DTE180','DTE175','DTE190','DTE230','DTE235','DTE260','DTE240','DTE245','DTE250','DTE255','DTE265',
    'DTE270','DTE275','DTE280','DTE285','DTE290','DTE200','DTE205','DTE210','DTE215','DTE220','DTE225','DTE295',
    'DAE405','DAE410','DAE415','DAE420','DAE425','DAE430','DAE435','DAE440','DAE450','DAE451','DAE455','DAE460','DAE465',
    'DAE470','DAE475','TC505','TC510','TC515','TC520','TC525','TC530','END705','TC535','TC540','TC545','TC550','TC555',
    'TC560','TC565','NAD610','CLD825','NAD615','NAD620','NAD625','NAD630','NAD635','NAD640','NAD645','NAD650','NAD655',
    'NAD660','CLD805','CLD810','CLD815','CLD820','NAD665'];

  const DEFAULT_ROWS = [
    { key: 'basic_salary', label: 'Basic salary', calc: 'basic', tax_col: 'DTE160' },
    // An insured employee with no S.I. gross wage on record is taken as
    // gross = basic wage, as the taxes draft always did.
    { key: 'si_gross', label: 'S.I. gross wage', calc: 'if(si_basic_wage > 0, if(si_gross_wage > 0, si_gross_wage, si_basic_wage), 0)', tax_col: 'EI100' },
    { key: 'si_allowances', label: 'S.I. gross − S.I. basic wage', calc: 'max(0, si_gross - si_basic_wage)', tax_col: 'EI105' },
    { key: 'hourly_rate', label: 'Hour value', calc: 'basic / 240' },
    { key: 'day_value', label: 'Day value', calc: 'hourly_rate * 8' },
    { key: 'overtime_value', label: 'Overtime value', calc: 'overtime_hours * hourly_rate * 1.5' },
    { key: 'total_additions', label: 'Total additions', calc: 'allowances + incentive + bonus + overtime_value', tax_col: 'DTE170' },
    { key: 'adjusted_days_total', label: 'Adjusted days in total', calc: 'adjusted_days + adjusted_hours / 8' },
    { key: 'total_variables', label: 'Total variables', calc: 'adjusted_days_total * day_value + salary_adjustment', tax_col: 'DTE265' },
    { key: 'payroll_deductions', label: 'Total payroll deductions', calc: 'deducted_days * day_value', tax_col: 'NAD660' },
    { key: 'gross', label: 'Gross salary', calc: 'basic + total_additions + total_variables' },
    { key: 'si_employee', label: 'Employee S.I. share', calc: 'si_basic_wage * employee_si_pct / 100' },
    { key: 'si_company', label: 'Company S.I. share', calc: 'si_basic_wage * company_si_pct / 100' },
    { key: 'taxable', label: 'Taxable salary', calc: 'gross - si_employee' },
    // Rounded down to the nearest 10 pounds, as the tax law and the Tax
    // Authority's system do.
    { key: 'taxable_annual', label: 'Taxable income (annual)', calc: 'rounddown(max(0, taxable * 12 - personal_exemption) / 10) * 10' },
    { key: 'taxes_annual', label: 'Taxes (annual)', calc: 'tax(taxable_annual)' },
    { key: 'taxes', label: 'Taxes', calc: 'taxes_annual / 12' },
    { key: 'other_funds', label: "Other funds (martyrs' fund)", calc: 'max(0, gross) * 0.0005' },
    { key: 'net', label: 'Net salary', calc: 'gross - si_employee - taxes - other_funds' },
    { key: 'late_deducted_hours', label: 'Late hours deducted', calc: 'max(0, late_hours - late_grace)' },
    { key: 'penalties_latency_days', label: 'Penalties and latency (days)', calc: 'penalty_days + late_deducted_hours / 8' },
    { key: 'penalties_latency', label: 'Penalties and latency', calc: 'penalties_latency_days * day_value', tax_col: 'NAD650' },
    { key: 'other_deductions', label: 'Other deductions', calc: 'medical_insurance', tax_col: 'NAD660' },
    { key: 'advance_deduction', label: 'Salary advance deducted', calc: 'salary_advance', tax_col: 'NAD640' },
    // Not rounded here: the Payroll transfer's transfer sheet rounds the
    // amount it pays up to the whole pound.
    { key: 'paid', label: 'Paid salary', calc: 'net - payroll_deductions - penalties_latency - salary_advance - other_deductions' },
  ];

  /* The built-in rows the pages read by name. They can be edited, not
     removed or renamed. */
  const REQUIRED = DEFAULT_ROWS.map((r) => r.key);

  const FUNCTIONS = {
    max: { min: 1, fn: (...a) => Math.max(...a) },
    min: { min: 1, fn: (...a) => Math.min(...a) },
    abs: { min: 1, max: 1, fn: (x) => Math.abs(x) },
    round: { min: 1, max: 2, fn: (x, d) => { const f = Math.pow(10, d || 0); return Math.round(x * f + (x >= 0 ? 1e-9 : -1e-9)) / f; } },
    // The small epsilon stops 1234.0000001 of floating-point noise
    // becoming 1235; the same rule the Payroll transfer always used.
    roundup: { min: 1, max: 1, fn: (x) => Math.ceil(x - 1e-9) },
    rounddown: { min: 1, max: 1, fn: (x) => Math.floor(x + 1e-9) },
    if: { min: 3, max: 3, lazy: true },
    tax: { min: 1, max: 1, needsTax: true },
  };

  /* ---------- parsing ---------- */

  function tokenize(src) {
    const out = [];
    const s = String(src == null ? '' : src);
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9.]/.test(c)) {
        const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
        if (!m) throw new Error(`"${c}" is not a number`);
        out.push({ t: 'num', v: Number(m[0]) });
        i += m[0].length;
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
        out.push({ t: 'id', v: m[0].toLowerCase() });
        i += m[0].length;
        continue;
      }
      const two = s.slice(i, i + 2);
      if (['<=', '>=', '==', '!='].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
      if ('+-*/(),<>'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
      // Signs people type from Word or a phone keyboard.
      if (c === '×') { out.push({ t: 'op', v: '*' }); i++; continue; }
      if (c === '÷') { out.push({ t: 'op', v: '/' }); i++; continue; }
      if (c === '−') { out.push({ t: 'op', v: '-' }); i++; continue; }
      throw new Error(`"${c}" is not allowed in a formula`);
    }
    return out;
  }

  /* Recursive descent into a small tree:
       {n: number} | {v: name} | {u: '-', a} | {b: op, l, r} | {f: name, args} */
  function parse(src) {
    const toks = tokenize(src);
    if (!toks.length) throw new Error('The formula is empty');
    let p = 0;
    const peek = () => toks[p];
    const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
    const expect = (v) => {
      if (!isOp(v)) throw new Error(peek() ? `Expected "${v}" before "${peek().v}"` : `Missing "${v}" at the end`);
      p++;
    };

    function comparison() {
      let l = additive();
      while (peek() && peek().t === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(peek().v)) {
        const op = toks[p++].v;
        l = { b: op, l, r: additive() };
      }
      return l;
    }
    function additive() {
      let l = term();
      while (isOp('+') || isOp('-')) { const op = toks[p++].v; l = { b: op, l, r: term() }; }
      return l;
    }
    function term() {
      let l = unary();
      while (isOp('*') || isOp('/')) { const op = toks[p++].v; l = { b: op, l, r: unary() }; }
      return l;
    }
    function unary() {
      if (isOp('-')) { p++; return { u: '-', a: unary() }; }
      if (isOp('+')) { p++; return unary(); }
      return primary();
    }
    function primary() {
      const t = peek();
      if (!t) throw new Error('The formula ends too soon');
      if (t.t === 'num') { p++; return { n: t.v }; }
      if (t.t === 'id') {
        p++;
        if (isOp('(')) {
          p++;
          const args = [];
          if (!isOp(')')) {
            args.push(comparison());
            while (isOp(',')) { p++; args.push(comparison()); }
          }
          expect(')');
          const f = FUNCTIONS[t.v];
          if (!f) throw new Error(`"${t.v}" is not a function. Use: ${Object.keys(FUNCTIONS).join(', ')}`);
          if (args.length < f.min || (f.max != null && args.length > f.max)) {
            throw new Error(`${t.v}() takes ${f.max == null ? `at least ${f.min}` : f.min === f.max ? f.min : `${f.min} or ${f.max}`} value${(f.max || f.min) > 1 ? 's' : ''}`);
          }
          return { f: t.v, args };
        }
        return { v: t.v };
      }
      if (isOp('(')) { p++; const e = comparison(); expect(')'); return e; }
      throw new Error(`Unexpected "${t.v}"`);
    }

    const tree = comparison();
    if (p < toks.length) throw new Error(`Unexpected "${toks[p].v}"`);
    return tree;
  }

  function names(tree, out) {
    out = out || new Set();
    if (!tree) return out;
    if (tree.v) out.add(tree.v);
    if (tree.a) names(tree.a, out);
    if (tree.l) names(tree.l, out);
    if (tree.r) names(tree.r, out);
    if (tree.args) tree.args.forEach((a) => names(a, out));
    return out;
  }

  function evaluate(tree, scope, taxFn) {
    if ('n' in tree) return tree.n;
    if ('v' in tree) return scope[tree.v];
    if ('u' in tree) return -evaluate(tree.a, scope, taxFn);
    if ('b' in tree) {
      const l = evaluate(tree.l, scope, taxFn);
      const r = evaluate(tree.r, scope, taxFn);
      switch (tree.b) {
        case '+': return l + r;
        case '-': return l - r;
        case '*': return l * r;
        case '/': return r === 0 ? 0 : l / r; // a zero basic must not poison the month with NaN
        case '<': return l < r ? 1 : 0;
        case '<=': return l <= r ? 1 : 0;
        case '>': return l > r ? 1 : 0;
        case '>=': return l >= r ? 1 : 0;
        case '==': return Math.abs(l - r) < 1e-9 ? 1 : 0;
        case '!=': return Math.abs(l - r) < 1e-9 ? 0 : 1;
      }
    }
    if ('f' in tree) {
      const f = FUNCTIONS[tree.f];
      if (tree.f === 'if') {
        return evaluate(tree.args[0], scope, taxFn) ? evaluate(tree.args[1], scope, taxFn) : evaluate(tree.args[2], scope, taxFn);
      }
      const args = tree.args.map((a) => evaluate(a, scope, taxFn));
      if (f.needsTax) return taxFn(args[0]);
      return f.fn(...args);
    }
    return 0;
  }

  /* ---------- the tax table ---------- */

  /* Relief removal: find the LAST bracket whose all_from_above the income
     exceeds; everything up to that bracket's top is then charged at its
     rate, and the brackets after it as normal. */
  function annualTax(income, brackets) {
    const I = Math.max(0, Number(income) || 0);
    if (!brackets || !brackets.length) return 0;
    let merged = -1;
    brackets.forEach((b, i) => { if (b.all_from_above != null && I > Number(b.all_from_above)) merged = i; });
    let tax = 0, from = 0;
    for (let i = 0; i < brackets.length; i++) {
      const b = brackets[i];
      const top = b.up_to == null ? Infinity : Number(b.up_to);
      if (i < merged) { from = top; continue; }
      const lo = i === merged ? 0 : from;
      if (I > lo) tax += (Math.min(I, top) - lo) * (Number(b.rate) / 100);
      from = top;
      if (I <= top) break;
    }
    return tax;
  }

  /* ---------- rows ---------- */

  /* Saved rows, put in a usable shape. Built-in rows missing from what was
     saved (a row added in a later version of the portal) are slotted back
     in where the defaults have them, so a page never reads a name nobody
     computed. */
  /* Union membership was removed from payroll. A formula saved before
     that still naming it reads it as 0, so it keeps working unchanged. */
  function dropUnion(text) {
    return String(text == null ? '' : text).replace(/\bunion_membership\b/gi, '0');
  }

  /* A taxes draft column as saved: one of the form's codes, or blank. */
  function taxCol(v) {
    const c = String(v == null ? '' : v).trim().toUpperCase();
    return TAX_DRAFT_COLUMNS.includes(c) ? c : '';
  }
  const fresh = (d) => ({ ...d, transfer: d.transfer || '', tax_col: d.tax_col || '', custom: false });

  function normalize(saved) {
    const list = Array.isArray(saved) ? saved : (saved && Array.isArray(saved.rows) ? saved.rows : null);
    if (!list || !list.length) return DEFAULT_ROWS.map(fresh);
    // A set saved before rows had a taxes draft column keeps the built-in
    // rows' default columns; once saved with columns, blank means blank.
    const hasCols = list.some((r) => r && Object.prototype.hasOwnProperty.call(r, 'tax_col'));
    const rows = list
      .filter((r) => r && typeof r.key === 'string')
      .map((r) => {
        const key = String(r.key).trim().toLowerCase();
        const def = DEFAULT_ROWS.find((d) => d.key === key);
        return {
          key,
          label: String(r.label || r.key),
          calc: dropUnion(r.calc),
          transfer: dropUnion(r.transfer),
          tax_col: hasCols ? taxCol(r.tax_col) : (def && def.tax_col) || '',
          custom: !REQUIRED.includes(key),
        };
      });
    DEFAULT_ROWS.forEach((d, i) => {
      if (rows.some((r) => r.key === d.key)) return;
      const prev = i > 0 ? rows.findIndex((r) => r.key === DEFAULT_ROWS[i - 1].key) : -1;
      // A built-in row added later starts with no column if somebody has
      // already chosen the columns, so it cannot double a value they mapped.
      rows.splice(prev + 1, 0, { ...fresh(d), tax_col: hasCols ? '' : d.tax_col || '' });
    });
    return rows;
  }

  const KEY_RE = /^[a-z_][a-z0-9_]*$/;

  /* Check every formula. Returns { ok, errors: [{ row, which, message }], compiled }.
     compiled: [{ key, calc: tree, transfer: tree|null }] */
  function compile(rowsIn) {
    const rows = normalize(rowsIn);
    const errors = [];
    const known = new Set([...INPUTS.map((x) => x.key), ...SETTINGS.map((x) => x.key)]);
    const reserved = new Set([...known, ...Object.keys(FUNCTIONS)]);
    const seen = new Set();
    const compiled = [];
    rows.forEach((row, i) => {
      const err = (which, message) => errors.push({ row: i, key: row.key, which, message });
      if (!KEY_RE.test(row.key)) err('key', 'A name uses only small English letters, digits and _ , and starts with a letter.');
      else if (reserved.has(row.key)) err('key', `"${row.key}" is already an input, a Settings value or a function.`);
      else if (seen.has(row.key)) err('key', `"${row.key}" is used twice.`);
      const one = (which, text) => {
        if (which === 'transfer' && !String(text || '').trim()) return null;
        let tree;
        try { tree = parse(text); } catch (e) { err(which, e.message); return null; }
        const unknown = [...names(tree)].filter((n) => !known.has(n));
        if (unknown.length) {
          const later = unknown.filter((n) => rows.some((r, j) => j >= i && r.key === n));
          const missing = unknown.filter((n) => !later.includes(n));
          if (later.length) err(which, `${later.map((n) => `"${n}"`).join(', ')} is worked out at or below this row; a formula can use only rows above it.`);
          if (missing.length) err(which, `${missing.map((n) => `"${n}"`).join(', ')} is not an input, a Settings value or a row above.`);
          return null;
        }
        return tree;
      };
      compiled.push({ key: row.key, calc: one('calc', row.calc), transfer: one('transfer', row.transfer) });
      seen.add(row.key);
      known.add(row.key);
    });
    return { ok: errors.length === 0, errors, compiled, rows };
  }

  /* Work out the month.
       compiled  from compile()
       inputs    { basic, si_basic_wage, ... } (missing = 0)
       settings  { employee_si_pct, company_si_pct, personal_exemption, late_grace, brackets }
       which     'calc' or 'transfer'
       overrides optional { rowKey: function(scope) -> number }: that row's
                 value is taken from the function instead of its formula,
                 and every row below it uses the replacement. The Payroll
                 transfer uses it for the year-to-date tax worked out from
                 the uploaded payroll taxes drafts.
     Returns every input, Settings value and row by name. */
  function run(compiledSet, inputs, settings, which, overrides) {
    const scope = {};
    INPUTS.forEach((x) => { const n = Number(inputs && inputs[x.key]); scope[x.key] = Number.isFinite(n) ? n : 0; });
    SETTINGS.forEach((x) => { const n = Number(settings && settings[x.key]); scope[x.key] = Number.isFinite(n) ? n : 0; });
    const brackets = (settings && settings.brackets) || [];
    const taxFn = (x) => annualTax(x, brackets);
    for (const c of compiledSet.compiled) {
      const tree = (which === 'transfer' && c.transfer) || c.calc;
      const swap = overrides && typeof overrides[c.key] === 'function' ? overrides[c.key] : null;
      const v = swap ? Number(swap(scope)) : tree ? evaluate(tree, scope, taxFn) : 0;
      scope[c.key] = Number.isFinite(v) ? v : 0;
    }
    return scope;
  }

  /* A formula with the names swapped for their labels, for the hints the
     Salary Calculator shows under its results. */
  function describe(text, rowsIn) {
    const rows = normalize(rowsIn);
    const labels = {};
    INPUTS.forEach((x) => { labels[x.key] = x.label; });
    SETTINGS.forEach((x) => { labels[x.key] = x.label; });
    rows.forEach((r) => { labels[r.key] = r.label; });
    return String(text || '')
      .replace(/[A-Za-z_][A-Za-z0-9_]*/g, (m) => labels[m.toLowerCase()] || m)
      .replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−');
  }

  /* The camelCase results the two pages have always read, from a run(). */
  function toResult(s) {
    return {
      hourlyRate: s.hourly_rate,
      dayRate: s.day_value,
      overtimeValue: s.overtime_value,
      totalAdditions: s.total_additions,
      adjustmentDaysTotal: s.adjusted_days_total,
      totalVariables: s.total_variables,
      totalAdjustments: s.total_variables,
      payrollDeductions: s.payroll_deductions,
      gross: s.gross,
      siEmployee: s.si_employee,
      siCompany: s.si_company,
      taxable: s.taxable,
      taxableAnnual: s.taxable_annual,
      taxesAnnual: s.taxes_annual,
      taxes: s.taxes,
      funds: s.other_funds,
      net: s.net,
      lateDeductedHours: s.late_deducted_hours,
      penaltiesLatencyDays: s.penalties_latency_days,
      penaltiesLatency: s.penalties_latency,
      otherDeductions: s.other_deductions,
      paid: s.paid,
      all: s,
    };
  }

  /* The pages' own field names in, formula names out. */
  function fromPageInputs(p) {
    return {
      basic: p.basic,
      si_basic_wage: p.insurableBase,
      si_gross_wage: p.siGross,
      allowances: p.allowances,
      incentive: p.incentive,
      bonus: p.bonus,
      overtime_hours: p.overtimeHours,
      deducted_days: p.deductionDays,
      late_hours: p.lateHours,
      penalty_days: p.penaltiesDays,
      adjusted_days: p.adjustmentDays,
      adjusted_hours: p.adjustmentHours,
      salary_adjustment: p.salaryAdjustment,
      medical_insurance: p.medicalInsurance,
      salary_advance: p.advanceLoan,
    };
  }

  root.PayrollFormulas = {
    INPUTS, SETTINGS, DEFAULT_ROWS, REQUIRED, TAX_DRAFT_COLUMNS, FUNCTIONS: Object.keys(FUNCTIONS),
    SETTINGS_KEY: 'payroll_formulas',
    parse, compile, run, normalize, describe, annualTax, toResult, fromPageInputs,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

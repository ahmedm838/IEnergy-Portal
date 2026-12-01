"use strict";

// Page access is restricted to portal admins by ensureAuth in index.html.

function $(id) { return document.getElementById(id); }

document.addEventListener("DOMContentLoaded", () => {
  initCalculatorBindings();
});


// Social insurance (employee insurable wage base) accepted range.
// Requirement: any value outside this range must show an error and stop calculation.
// These are fallbacks only: the real values come from the tracker's
// Settings page (app_settings si_wage_min / si_wage_max), loaded by
// loadSalarySettings() once the user is signed in.
let INSURABLE_BASE_MIN = 5500;
let INSURABLE_BASE_MAX = 16700;

// Annual progressive tax table. Fallback copy of the default table on the
// Settings page (app_settings salary_tax_brackets), replaced on load.
//   up_to           top of the bracket, null on the last (no limit)
//   rate            percent charged inside the bracket
//   all_from_above  when annual taxable income is above this, every
//                   earlier bracket is charged at this bracket's rate
let TAX_BRACKETS = [
  { up_to: 40000, rate: 0, all_from_above: null },
  { up_to: 55000, rate: 10, all_from_above: 600000 },
  { up_to: 70000, rate: 15, all_from_above: 700000 },
  { up_to: 200000, rate: 20, all_from_above: 800000 },
  { up_to: 400000, rate: 22.5, all_from_above: 900000 },
  { up_to: 1200000, rate: 25, all_from_above: 1200000 },
  { up_to: null, rate: 27.5, all_from_above: null }
];

let salarySettingsState = "loading"; // loading | ready | fallback

// Default parameters (not user-editable in UI)
// S.I. shares (% of the S.I. basic wage). Fallbacks; the real values come
// from the Settings page (app_settings si_employee_share_pct /
// si_company_share_pct), loaded by loadSalarySettings().
let DEFAULT_EMPLOYEE_SI_RATE_PCT = 11;
let DEFAULT_COMPANY_SI_RATE_PCT = 18.75;
// Annual personal exemption. Fallback only: the real value comes from the
// Settings page (app_settings personal_exemption_annual).
let DEFAULT_PERSONAL_EXEMPTION_ANNUAL = 20000;
// Late hours not deducted each month (the grace). Fallback only: the real
// value is the tracker's Settings value (app_settings late_grace_hours),
// the same one the Period report uses.
let LATE_GRACE_HOURS = 2;


let calculatorBindingsInitialized = false;

const CAP_TABLE = {
  2024: { min: 2000, max: 12600 },
  2025: { min: 2300, max: 14500 },
  2026: { min: 2700, max: 16700 },
  2027: { min: 3200, max: 19300 }
};


function parseNumber(v) {
  if (v == null) return NaN;
  const s = String(v).trim().replace(/,/g, "");
  if (s === "") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function clamp(x, lo, hi) {
  return Math.min(Math.max(x, lo), hi);
}

function fmtEGP(n) {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " EGP";
}

function fmtNumber(n, maximumFractionDigits = 2) {
  if (!Number.isFinite(n)) return "";
  return n.toLocaleString("en-US", { maximumFractionDigits });
}

function setText(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
}

function formatInputThousands(id, maximumFractionDigits = 2) {
  const el = $(id);
  if (!el) return;
  const raw = String(el.value ?? "").trim();
  if (raw === "") return;
  const n = parseNumber(raw);
  if (!Number.isFinite(n)) return;
  el.value = fmtNumber(n, maximumFractionDigits);
}

function wireThousandsSeparators() {
  // Amount-like fields
  const amountFields = [
    "basicGross",
    "solveTargetNet",
    "solveAllowances",
    "solveInsurableBase",
        "allowances",
    "incentive",
    "bonus",
    "medicalInsurance",
    "unionMembership",
    "advanceLoan",
    "salaryAdjustment",
    "insurableBase"
  ];

  // Rate / hours fields (still formatted, but typically won't show separators)
  const otherFields = [
    "overtimeHours",
    "deductionHours",
    "deductionDays",
    "penaltiesDays",
    "adjustmentDays",
    "adjustmentHours"
  ];

  [...amountFields, ...otherFields].forEach((id) => {
    const el = $(id);
    if (!el) return;

    // Format when leaving the field to avoid cursor jump while typing.
    el.addEventListener("blur", () => {
      const mfd = 2;
      formatInputThousands(id, mfd);
    });
  });

  // Format defaults immediately (e.g., personal exemption).
  amountFields.forEach((id) => {
    const mfd = 2;
    formatInputThousands(id, mfd);
  });
}

/**
 * Annual progressive salary tax from TAX_BRACKETS (Settings page table).
 *
 * Standard case: each bracket's slice of income is charged at its rate.
 * Relief removal: find the LAST bracket whose all_from_above the income
 * exceeds; everything up to that bracket's top is then charged at its
 * rate, and the brackets after it as normal. With the default table this
 * reproduces the Egyptian rules exactly (e.g. above 1.2M: 25% of the first
 * 1.2M plus 27.5% above).
 */
function calcAnnualTaxEG(annualTaxableIncome) {
  return window.PayrollFormulas.annualTax(annualTaxableIncome, TAX_BRACKETS);
}

function validateNonNegative(name, n, errs) {
  if (!Number.isFinite(n)) errs.push(`${name} is not a valid number.`);
  else if (n < 0) errs.push(`${name} must be 0 or more.`);
}

function validateMin(name, n, min, errs) {
  if (!Number.isFinite(n)) return;
  if (n < min) errs.push(`${name} must be at least ${min.toLocaleString("en-US")} EGP.`);
}

function validateMax(name, n, max, errs) {
  if (!Number.isFinite(n)) return;
  if (n > max) errs.push(`${name} must be at most ${max.toLocaleString("en-US")} EGP.`);
}

function validateRangeInclusive(name, n, min, max, errs) {
  if (!Number.isFinite(n)) return;
  if (n < min || n > max) {
    errs.push(`${name} must be between ${min.toLocaleString("en-US")} and ${max.toLocaleString("en-US")} EGP.`);
  }
}

function showErrors(errs) {
  const boxes = [$("errorsTop"), $("errors")].filter(Boolean);

  if (!errs.length) {
    boxes.forEach((box) => {
      box.hidden = true;
      box.innerHTML = "";
    });
    return;
  }

  const html = "<strong>Please fix:</strong><ul>" + errs.map(e => `<li>${e}</li>`).join("") + "</ul>";
  boxes.forEach((box) => {
    box.hidden = false;
    box.innerHTML = html;
  });

  // Bring the message into view (especially helpful on long pages)
  const topBox = $("errorsTop") || $("errors");
  try { topBox.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {}
}

function clearResults() {
  [
    "totalAdditions","totalAdjustments","payrollDeductions","grossMonthly","siMonthly","taxableMonthly",
    "taxesMonthly","fundsMonthly","netMonthly","penaltiesLatency","otherDeductions","paidMonthly",
    "hourlyRate","dayRate","overtimeValue","lateDeducted","companySiMonthly","taxableAnnual","taxesAnnual",
    "totalCostExcludingTransportation"
  ].forEach((id) => {
    const el = $(id);
    if (el) el.textContent = "—";
  });
}

/**
 * The whole month in one place, used by the calculator, the payslip and the
 * "basic salary from target net" solver, so they can never disagree.
 *
 * The formulas come from Settings > Payroll > Payroll formulas
 * (app_settings payroll_formulas), worked out by the shared
 * ../payroll-formulas.js that the Payroll transfer uses too. Until somebody
 * saves their own, the defaults there are exactly the formulas this page
 * always had:
 *
 *   day value          = Basic / 30   (hourly = Basic / 240, x 8)
 *   Total additions    = Allowances + Incentive + Bonus + Overtime hrs x hourly x 1.5
 *   Total variables    = (Adjusted days + Adjusted hours / 8) x day value + Salary adjustment
 *   Payroll deductions = Deducted days x day value
 *   Gross              = Basic + Total additions + Total variables - Payroll deductions
 *   Taxable            = Gross - Employee S.I. share
 *   Taxes              = tax table on (Taxable x 12 - personal exemption), / 12
 *   Other funds        = Gross x 0.05%   (martyrs' fund)
 *   Net                = Gross - Employee S.I. - Taxes - Other funds
 *   Penalties and latency = (Penalty days + max(0, Late hours - grace) / 8) x day value
 *   Other deductions   = Medical insurance + Union membership
 *   Paid               = Net - Penalties and latency - Salary advance - Other deductions
 */
let PAYROLL_FORMULAS = window.PayrollFormulas.compile(null);
let payrollFormulasNote = "";

function computeMonth(p) {
  const PF = window.PayrollFormulas;
  const scope = PF.run(PAYROLL_FORMULAS, PF.fromPageInputs(p), {
    employee_si_pct: DEFAULT_EMPLOYEE_SI_RATE_PCT,
    company_si_pct: DEFAULT_COMPANY_SI_RATE_PCT,
    personal_exemption: DEFAULT_PERSONAL_EXEMPTION_ANNUAL,
    late_grace: LATE_GRACE_HOURS,
    brackets: TAX_BRACKETS,
  }, "calc");
  return PF.toResult(scope);
}

/** Show the saved formula under each result whose formula was changed in
 *  Settings; the hand-written hints stay while a formula is the default. */
function applyFormulaHints() {
  const PF = window.PayrollFormulas;
  const rows = PAYROLL_FORMULAS.rows;
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  const defaults = Object.fromEntries(PF.DEFAULT_ROWS.map((r) => [r.key, r.calc]));
  const same = (a, b) => String(a || "").replace(/\s+/g, "") === String(b || "").replace(/\s+/g, "");
  document.querySelectorAll("[data-formula]").forEach((el) => {
    if (!el.dataset.original) el.dataset.original = el.innerHTML;
    const keys = el.dataset.formula.split(",").filter((k) => byKey[k]);
    const changed = keys.some((k) => !same(byKey[k].calc, defaults[k]));
    if (!changed) { el.innerHTML = el.dataset.original; return; }
    const text = (k) => PF.describe(byKey[k].calc, rows);
    if (el.tagName === "DT") el.textContent = `${byKey[keys[0]].label} = ${text(keys[0])}`;
    else if (keys.length === 1) el.textContent = text(keys[0]);
    else el.textContent = keys.map((k) => `${byKey[k].label} = ${text(k)}`).join("; ");
  });
}

// The last successful calculation (inputs + results), for the payslip.
// Cleared whenever a field changes, so a payslip never prints stale figures.
let lastCalc = null;

function calculate(opts) {
  const quiet = !!(opts && opts.quiet);
  lastCalc = null;
  updatePrintButton();
  const errs = [];
  const v = (id) => parseNumber($(id).value);

  const p = {
    basic: v("basicGross"),
    insurableBase: v("insurableBase"),
    allowances: v("allowances"),
    incentive: v("incentive"),
    bonus: v("bonus"),
    overtimeHours: v("overtimeHours"),
    deductionDays: v("deductionDays"),
    lateHours: v("deductionHours"),
    penaltiesDays: v("penaltiesDays"),
    adjustmentDays: v("adjustmentDays"),
    adjustmentHours: v("adjustmentHours"),
    salaryAdjustment: v("salaryAdjustment"),
    medicalInsurance: v("medicalInsurance"),
    unionMembership: v("unionMembership"),
    advanceLoan: v("advanceLoan"),
  };

  validateNonNegative("Basic salary", p.basic, errs);
  validateMin("Basic salary", p.basic, 5500, errs);
  validateNonNegative("S.I. Basic wage", p.insurableBase, errs);
  // Insurable base must be strictly within the allowed band; do NOT auto-clamp.
  validateRangeInclusive("S.I. Basic wage", p.insurableBase, INSURABLE_BASE_MIN, INSURABLE_BASE_MAX, errs);
  validateNonNegative("Allowances", p.allowances, errs);
  validateNonNegative("Incentive", p.incentive, errs);
  validateNonNegative("Bonus", p.bonus, errs);
  validateNonNegative("Overtime hours", p.overtimeHours, errs);
  validateNonNegative("Deducted days", p.deductionDays, errs);
  validateNonNegative("Late hours", p.lateHours, errs);
  validateNonNegative("Penalty days", p.penaltiesDays, errs);
  // Adjustments can go either way: negative takes money back.
  if (!Number.isFinite(p.adjustmentDays)) errs.push("Adjusted days is not a valid number.");
  if (!Number.isFinite(p.adjustmentHours)) errs.push("Adjusted hours is not a valid number.");
  if (!Number.isFinite(p.salaryAdjustment)) errs.push("Salary adjustment is not a valid number.");
  validateNonNegative("Medical insurance", p.medicalInsurance, errs);
  validateNonNegative("Union membership", p.unionMembership, errs);
  validateNonNegative("Salary advance", p.advanceLoan, errs);

  if (errs.length) {
    clearResults();
    if (quiet) return null;
    showErrors(errs);
    if (!Number.isFinite(p.basic) || p.basic < 5500) {
      try { $("basicGross").focus(); } catch (_) {}
    } else if (!Number.isFinite(p.insurableBase) || p.insurableBase < INSURABLE_BASE_MIN || p.insurableBase > INSURABLE_BASE_MAX) {
      try { $("insurableBase").focus(); } catch (_) {}
    }
    return null;
  }

  const r = computeMonth(p);

  if (r.gross < 0) {
    clearResults();
    if (quiet) return null;
    showErrors(["Gross salary became negative. Please review deducted days and adjustments."]);
    try { $("deductionDays").focus(); } catch (_) {}
    return null;
  }

  showErrors([]);

  setText("totalAdditions", fmtEGP(r.totalAdditions));
  setText("totalAdjustments", fmtEGP(r.totalAdjustments));
  setText("payrollDeductions", fmtEGP(r.payrollDeductions));
  setText("grossMonthly", fmtEGP(r.gross));
  setText("siMonthly", fmtEGP(r.siEmployee));
  setText("taxableMonthly", fmtEGP(r.taxable));
  setText("taxesMonthly", fmtEGP(r.taxes));
  setText("fundsMonthly", fmtEGP(r.funds));
  setText("netMonthly", fmtEGP(r.net));
  setText("penaltiesLatency", fmtEGP(r.penaltiesLatency));
  setText("otherDeductions", fmtEGP(r.otherDeductions));
  setText("paidMonthly", fmtEGP(r.paid));

  setText("hourlyRate", fmtEGP(r.hourlyRate));
  setText("dayRate", fmtEGP(r.dayRate));
  setText("overtimeValue", fmtEGP(r.overtimeValue));
  setText("lateDeducted", fmtNumber(r.lateDeductedHours) + " h");
  setText("companySiMonthly", fmtEGP(r.siCompany));
  setText("taxableAnnual", fmtEGP(r.taxableAnnual));
  setText("taxesAnnual", fmtEGP(r.taxesAnnual));
  // Employer cost: gross plus the company S.I. share.
  setText("totalCostExcludingTransportation", fmtEGP(r.gross + r.siCompany));

  lastCalc = { p, r };
  updatePrintButton();
  return lastCalc;
}


function computeNetMonthlyForBasicGross(basicGross, p) {
  const r = computeMonth({
    basic: basicGross,
    insurableBase: p.insurableBase,
    allowances: p.allowances,
    incentive: 0, bonus: 0, overtimeHours: 0,
    deductionDays: 0, lateHours: 0, penaltiesDays: 0,
    adjustmentDays: 0, adjustmentHours: 0, salaryAdjustment: 0,
    medicalInsurance: 0, unionMembership: 0, advanceLoan: 0,
  });
  if (r.gross < 0) return { ok: false, reason: "Gross salary became negative." };
  return { ok: true, netMonthly: r.paid, taxMonthly: r.taxes, martyrsMonthly: r.funds, siMonthly: r.siEmployee };
}

function showErrorsIn(containerId, messages) {
  const box = $(containerId);
  if (!box) return;
  if (!messages || !messages.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML = "<ul>" + messages.map((m) => `<li>${m}</li>`).join("") + "</ul>";
}

function solveBasicGrossSection() {
  const errs = [];

  const targetNet = parseNumber($("solveTargetNet").value);
  const allowances = parseNumber($("solveAllowances").value);
  const insurableBase = parseNumber($("solveInsurableBase").value);

  validateNonNegative("Target net salary", targetNet, errs);
  validateNonNegative("Total allowances and additions", allowances, errs);
  validateNonNegative("S.I. Basic wage", insurableBase, errs);
  validateRangeInclusive("S.I. Basic wage", insurableBase, INSURABLE_BASE_MIN, INSURABLE_BASE_MAX, errs);

  if (errs.length) {
    $("solveOutBasicGross").value = "";
    ["solveOutTaxes", "solveOutFunds", "solveOutSi"].forEach((id) => { $(id).value = ""; });
    $("solveOutNet").value = "";
    showErrorsIn("errorsSolve", errs);
    return;
  }

  showErrorsIn("errorsSolve", []);

  const p = {
    allowances,
    incentive: 0,
    bonus: 0,
    overtimeHours: 0,
    deductionHours: 0,
    medicalInsurance: 0,
    advanceLoan: 0,
    insurableBase
  };

  // Enforce the same minimum basic gross salary rule used by the forward calculator.
  const MIN_BASIC_GROSS = 5500;

  // We solve for the BASIC gross salary that produces a total net paid equal to:
  // (Target net salary + Allowances).
  // This matches the requirement that the basic gross net after deductions equals the sum of target net and allowances.
  const targetNetTotal = targetNet + allowances;

  let low = MIN_BASIC_GROSS;
  let high = Math.max(20000, targetNetTotal * 2 + 50000);

  const lowRes = computeNetMonthlyForBasicGross(low, p);
  if (!lowRes.ok) {
    showErrorsIn("errorsSolve", [lowRes.reason]);
    return;
  }
  if (targetNetTotal < MIN_BASIC_GROSS) {
    showErrorsIn("errorsSolve", [
      `Target net salary is too low. The sum of target net salary and total allowances and additions must be at least ${MIN_BASIC_GROSS.toLocaleString("en-US")} EGP.`
    ]);
    return;
  }

  // Increase upper bound until we bracket the target.
  let highRes = computeNetMonthlyForBasicGross(high, p);
  let guard = 0;
  while ((highRes.ok && highRes.netMonthly < targetNetTotal) && high < 5000000 && guard < 40) {
    high *= 1.5;
    highRes = computeNetMonthlyForBasicGross(high, p);
    guard += 1;
  }
  if (!highRes.ok) {
    showErrorsIn("errorsSolve", [highRes.reason]);
    return;
  }
  if (highRes.netMonthly < targetNetTotal) {
    showErrorsIn("errorsSolve", [
      "Unable to solve: target net salary is too high given the current assumptions. Please review allowances or try a lower net."
    ]);
    return;
  }

  // Higher-accuracy solve:
  // Search on 0.01 EGP steps (piastres) and pick the closest match to the target net.
  // This eliminates drift that can appear when we later format the basic gross for display.

  const toCents = (x) => Math.round(x * 100);
  const fromCents = (c) => c / 100;

  let lo = toCents(low);
  let hi = toCents(high);

  for (let i = 0; i < 120 && lo < hi; i++) {
    const mid = Math.floor((lo + hi) / 2);
    const res = computeNetMonthlyForBasicGross(fromCents(mid), p);
    if (!res.ok) {
      showErrorsIn("errorsSolve", [res.reason]);
      return;
    }
    if (res.netMonthly < targetNetTotal) lo = mid + 1;
    else hi = mid;
  }

  const candidates = [];
  const window = 500; // +/- 5.00 EGP
  const start = Math.max(toCents(MIN_BASIC_GROSS), lo - window);
  const end = lo + window;
  for (let c = start; c <= end; c++) {
    const g = fromCents(c);
    const r = computeNetMonthlyForBasicGross(g, p);
    if (r.ok) candidates.push({ g, ...r, diff: Math.abs(r.netMonthly - targetNetTotal) });
  }

  if (!candidates.length) {
    showErrorsIn("errorsSolve", ["Unable to solve due to invalid intermediate values."]);
    return;
  }

  candidates.sort((a, b) => a.diff - b.diff || a.g - b.g);
  const best = candidates[0];

  $("solveOutBasicGross").value = fmtNumber(best.g, 2);
  $("solveOutTaxes").value = fmtNumber(best.taxMonthly, 2);
  $("solveOutFunds").value = fmtNumber(best.martyrsMonthly, 2);
  $("solveOutSi").value = fmtNumber(best.siMonthly, 2);
  $("solveOutNet").value = fmtNumber(best.netMonthly, 2);
}



function resetForm() {
  $("basicGross").value = "";  $("allowances").value = "";
  $("incentive").value = "";
  $("bonus").value = "";
  $("adjustmentDays").value = "";
  $("adjustmentHours").value = "";
  $("salaryAdjustment").value = "";

  $("overtimeHours").value = "";
  $("deductionHours").value = "";
  $("deductionDays").value = "";
  $("penaltiesDays").value = "";

  $("medicalInsurance").value = "";
  $("unionMembership").value = "";
  $("advanceLoan").value = "";

  $("insurableBase").value = "";

  // Reset Basic Gross from Net section
  $("solveTargetNet").value = "";
  $("solveInsurableBase").value = "";
  $("solveAllowances").value = "";
  $("solveOutBasicGross").value = "";
  ["solveOutTaxes", "solveOutFunds", "solveOutSi"].forEach((id) => { $(id).value = ""; });
  $("solveOutNet").value = "";


  clearResults();
  showErrorsIn("errorsSolve", []);
  applySiRangeToFields();

  showErrors([]);

  if (window.clearPayslipEmployee) window.clearPayslipEmployee();
}

function siRangeText() {
  return `${INSURABLE_BASE_MIN.toLocaleString("en-US")} – ${INSURABLE_BASE_MAX.toLocaleString("en-US")}`;
}

/** Show the S.I. wage range from Settings on both S.I. fields. */
function applySiRangeToFields() {
  ["insurableBase", "solveInsurableBase"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.placeholder = `${siRangeText()} (e.g. ${Math.max(INSURABLE_BASE_MIN, Math.min(6000, INSURABLE_BASE_MAX)).toLocaleString("en-US")})`;
    const hint = el.parentElement && el.parentElement.querySelector(".hint");
    if (hint) {
      hint.textContent = `Must be between ${INSURABLE_BASE_MIN.toLocaleString("en-US")} and ${INSURABLE_BASE_MAX.toLocaleString("en-US")} (from Settings).`;
    }
    checkSiField(el);
  });
}

/** Mark an S.I. field red while its value is outside the allowed range. */
function checkSiField(el) {
  const raw = String(el.value ?? "").trim();
  const n = parseNumber(raw);
  const bad = raw !== "" && (!Number.isFinite(n) || n < INSURABLE_BASE_MIN || n > INSURABLE_BASE_MAX);
  el.classList.toggle("invalid", bad);
  el.setAttribute("aria-invalid", bad ? "true" : "false");
}

function setCalcButtonsEnabled(on) {
  ["btnCalc", "btnSolveGross"].forEach((id) => {
    const b = $(id);
    if (b) b.disabled = !on;
  });
}

/**
 * Load the tax table and S.I. wage limits from the Settings page.
 * Called once the user is signed in. Until it finishes the Calculate
 * buttons are disabled, so no result is ever worked out from stale
 * numbers. If it fails, the built-in defaults are used and a note says so.
 */
async function loadSalarySettings() {
  setCalcButtonsEnabled(false);
  const note = $("settingsNote");
  try {
    const supabase = await window.IEnergyAuth.getClient();
    const { data, error } = await supabase
      .from("app_settings")
      .select("key, value")
      .in("key", ["salary_tax_brackets", "si_wage_min", "si_wage_max", "si_employee_share_pct", "si_company_share_pct", "personal_exemption_annual", "late_grace_hours", "payroll_formulas"]);
    if (error) throw error;
    const map = Object.fromEntries((data || []).map((r) => [r.key, r.value]));

    const min = Number(map.si_wage_min);
    const max = Number(map.si_wage_max);
    if (Number.isFinite(min) && min > 0) INSURABLE_BASE_MIN = min;
    if (Number.isFinite(max) && max > INSURABLE_BASE_MIN) INSURABLE_BASE_MAX = max;

    const emp = Number(map.si_employee_share_pct);
    const co = Number(map.si_company_share_pct);
    if (map.si_employee_share_pct != null && Number.isFinite(emp) && emp >= 0 && emp <= 100) DEFAULT_EMPLOYEE_SI_RATE_PCT = emp;
    if (map.si_company_share_pct != null && Number.isFinite(co) && co >= 0 && co <= 100) DEFAULT_COMPANY_SI_RATE_PCT = co;

    const ex = Number(map.personal_exemption_annual);
    if (map.personal_exemption_annual != null && Number.isFinite(ex) && ex >= 0) DEFAULT_PERSONAL_EXEMPTION_ANNUAL = ex;
    const grace = Number(map.late_grace_hours);
    if (map.late_grace_hours != null && Number.isFinite(grace) && grace >= 0) LATE_GRACE_HOURS = grace;
    applyExemptionText();

    const b = map.salary_tax_brackets;
    if (Array.isArray(b) && b.length && b.every((x) => x && Number.isFinite(Number(x.rate)))) {
      TAX_BRACKETS = b.map((x) => ({
        up_to: x.up_to == null ? null : Number(x.up_to),
        rate: Number(x.rate),
        all_from_above: x.all_from_above == null ? null : Number(x.all_from_above)
      }));
    }
    const f = window.PayrollFormulas.compile(map.payroll_formulas);
    if (f.ok) { PAYROLL_FORMULAS = f; payrollFormulasNote = ""; }
    else {
      // A broken saved set must not produce a payslip: the defaults are used
      // and the page says so.
      PAYROLL_FORMULAS = window.PayrollFormulas.compile(null);
      payrollFormulasNote = `The saved payroll formulas have an error (${f.errors[0].key}: ${f.errors[0].message}), so the default formulas are used. Fix them in Settings > Payroll.`;
    }
    applyFormulaHints();
    salarySettingsState = "ready";
    if (note) {
      note.hidden = !payrollFormulasNote;
      note.textContent = payrollFormulasNote;
    }
  } catch (err) {
    salarySettingsState = "fallback";
    if (note) {
      note.hidden = false;
      note.textContent = "Could not load the salary tax settings; using the built-in 2026 table, S.I. range " + siRangeText() + " and a " + DEFAULT_PERSONAL_EXEMPTION_ANNUAL.toLocaleString("en-US") + " personal exemption.";
    }
  } finally {
    applySiRangeToFields();
    setCalcButtonsEnabled(true);
  }
}
window.loadSalarySettings = loadSalarySettings;

/** Put the exemption from Settings into the formula lines that name it. */
function applyExemptionText() {
  const t = DEFAULT_PERSONAL_EXEMPTION_ANNUAL.toLocaleString("en-US");
  document.querySelectorAll("[data-exemption]").forEach((el) => { el.textContent = t; });
  const g = LATE_GRACE_HOURS.toLocaleString("en-US");
  document.querySelectorAll("[data-grace]").forEach((el) => { el.textContent = g; });
}

function initCalculatorBindings() {
  if (calculatorBindingsInitialized) return;
  calculatorBindingsInitialized = true;
  const btnCalc = $("btnCalc");  const btnReset = $("btnReset");
  const btnSolveGross = $("btnSolveGross");
  if (btnCalc) btnCalc.addEventListener("click", calculate);  if (btnReset) btnReset.addEventListener("click", resetForm);
  if (btnSolveGross) btnSolveGross.addEventListener("click", solveBasicGrossSection);

  // Apply thousands separators to all numeric inputs.
  wireThousandsSeparators();

  // Any edit to a calculator field makes the last result stale for the payslip.
  CALC_FIELD_IDS.forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener("input", () => { if (lastCalc) { lastCalc = null; updatePrintButton(); } });
  });
  initPayslip();

  // S.I. fields go red as soon as they hold a wage outside the range.
  ["insurableBase", "solveInsurableBase"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("input", () => checkSiField(el));
    el.addEventListener("blur", () => checkSiField(el));
  });
  applySiRangeToFields();
  setCalcButtonsEnabled(false);

  // Enter-to-calc handlers (includes all inputs)
  [
    "basicGross","allowances","incentive","bonus",
    "overtimeHours","deductionDays","deductionHours","penaltiesDays",
    "adjustmentDays","adjustmentHours","salaryAdjustment",
    "medicalInsurance","unionMembership","advanceLoan",
    "insurableBase",
    "solveTargetNet","solveInsurableBase","solveAllowances"
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if ($("btnCalc") && $("btnCalc").disabled) return;
        calculate();
      }
    });
  });
}

/* ------------------------------------------------------------------ */
/* Optional employee: fill the fields from the database, print payslip */
/* ------------------------------------------------------------------ */

const CALC_FIELD_IDS = [
  "basicGross", "insurableBase", "allowances", "incentive", "bonus",
  "overtimeHours", "deductionDays", "deductionHours", "penaltiesDays",
  "adjustmentDays", "adjustmentHours", "salaryAdjustment",
  "medicalInsurance", "unionMembership", "advanceLoan"
];

// Same cycle as the Attendance Tracker: a period runs from the 21st to the 20th.
const PAYROLL_CYCLE_START_DAY = 21;

const payslip = {
  employees: [],
  employee: null,
  period: null,      // { from, to, label }
  loadToken: 0,
};

const foldText = (s) => String(s ?? "")
  .replace(/[ً-ْـ]/g, "")
  .replace(/[أإآٱ]/g, "ا")
  .replace(/ى/g, "ي")
  .replace(/ة/g, "ه")
  .replace(/\s+/g, " ")
  .trim()
  .toLowerCase();

function isoDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dmy(iso) {
  const [y, m, d] = String(iso).split("-");
  return `${d}-${m}-${y}`;
}

/** The payroll period `delta` cycles from the one containing today. */
function payrollPeriodAt(delta) {
  const now = new Date();
  const month = now.getMonth() + (now.getDate() >= PAYROLL_CYCLE_START_DAY ? 1 : 0) + delta;
  const from = new Date(now.getFullYear(), month - 1, PAYROLL_CYCLE_START_DAY);
  const to = new Date(now.getFullYear(), month, PAYROLL_CYCLE_START_DAY - 1);
  const label = to.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  return { from: isoDate(from), to: isoDate(to), label };
}

function fillPeriodSelect() {
  const sel = $("periodSelect");
  if (!sel) return;
  sel.innerHTML = "";
  for (let delta = 0; delta >= -12; delta--) {
    const per = payrollPeriodAt(delta);
    const o = document.createElement("option");
    o.value = `${per.from}|${per.to}`;
    o.textContent = `${per.label} (${dmy(per.from)} → ${dmy(per.to)})`;
    o.dataset.label = per.label;
    sel.appendChild(o);
  }
  readPeriod();
}

function readPeriod() {
  const sel = $("periodSelect");
  const opt = sel && sel.selectedOptions[0];
  if (!opt) { payslip.period = null; return; }
  const [from, to] = opt.value.split("|");
  payslip.period = { from, to, label: opt.dataset.label };
}

function setEmployeeStatus(text, kind) {
  const box = $("employeeStatus");
  if (!box) return;
  box.hidden = !text;
  box.textContent = text || "";
  box.className = "employee-status" + (kind ? " is-" + kind : "");
}

/** Active employees with their department and sector names. */
async function loadPayslipEmployees() {
  const hint = $("employeeHint");
  try {
    const supabase = await window.IEnergyAuth.getClient();
    const [emps, deps, secs] = await Promise.all([
      supabase.from("employees")
        .select("id, code, name, arabic_name, title, si_no, si_basic_wage, department_id, is_active")
        .eq("is_active", true)
        .order("code"),
      supabase.from("departments").select("id, name, sector_id"),
      supabase.from("sectors").select("id, name"),
    ]);
    if (emps.error) throw emps.error;
    const sectorName = new Map((secs.data || []).map((s) => [s.id, s.name]));
    const dept = new Map((deps.data || []).map((d) => [d.id, d]));
    payslip.employees = (emps.data || []).map((e) => {
      const d = dept.get(e.department_id);
      return {
        ...e,
        department: d ? d.name : "",
        sector: d ? (sectorName.get(d.sector_id) || "") : "",
        _key: foldText(`${e.arabic_name || ""} ${e.name || ""}`),
      };
    });
    if (hint) hint.textContent = `${payslip.employees.length} employees. Fills the fields from the database and the period's attendance; then type the basic salary.`;
  } catch (err) {
    payslip.employees = [];
    if (hint) hint.textContent = "Could not load employees: " + (err && err.message ? err.message : err);
  }
}
window.loadPayslipEmployees = loadPayslipEmployees;

function searchEmployees(term) {
  const q = foldText(term);
  const digits = String(term).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
  if (!q) return payslip.employees;
  return payslip.employees.filter((e) =>
    e._key.includes(q) || (digits && String(e.code ?? "").includes(digits)));
}

function showEmployeeOptions(list) {
  const ul = $("employeeOptions");
  const input = $("employeeSearch");
  ul.innerHTML = "";
  for (const e of list.slice(0, 50)) {
    const li = document.createElement("li");
    li.className = "picker-option";
    li.setAttribute("role", "option");
    li.dataset.id = e.id;
    const code = document.createElement("small");
    code.textContent = e.code ?? "";
    const en = document.createElement("span");
    en.className = "picker-en";
    en.textContent = e.name || "";
    const ar = document.createElement("small");
    ar.dir = "rtl";
    ar.textContent = e.arabic_name || "";
    li.append(code, en, ar);
    li.addEventListener("mousedown", (ev) => { ev.preventDefault(); pickPayslipEmployee(e); });
    ul.appendChild(li);
  }
  if (!list.length) {
    const li = document.createElement("li");
    li.className = "picker-option is-none";
    li.textContent = payslip.employees.length ? "No matches" : "No employees loaded";
    ul.appendChild(li);
  }
  ul.hidden = false;
  input.setAttribute("aria-expanded", "true");
}

function hideEmployeeOptions() {
  $("employeeOptions").hidden = true;
  $("employeeSearch").setAttribute("aria-expanded", "false");
}

function pickPayslipEmployee(emp) {
  $("employeeSearch").value = `${emp.code ?? ""} — ${emp.name || emp.arabic_name || ""}`;
  hideEmployeeOptions();
  payslip.employee = emp;
  $("btnClearEmployee").disabled = false;
  // A new employee starts with an empty basic salary, so a figure typed for
  // the previous employee is never carried over and calculated for this one.
  clearTimeout(basicCalcTimer);
  const basic = $("basicGross");
  if (basic) basic.value = "";
  fillFromEmployee();
}

function clearPayslipEmployee() {
  payslip.employee = null;
  payslip.loadToken++;
  const input = $("employeeSearch");
  if (input) input.value = "";
  const btn = $("btnClearEmployee");
  if (btn) btn.disabled = true;
  setEmployeeStatus("");
  updatePrintButton();
}
window.clearPayslipEmployee = clearPayslipEmployee;

function setField(id, n) {
  const el = $(id);
  if (!el) return;
  el.value = Number.isFinite(n) ? fmtNumber(n, 2) : "";
}

/**
 * Fill the calculator from the employee record (S.I. basic wage) and the
 * Attendance Tracker period report for the chosen period, with the same
 * figures the period report shows. Basic salary and medical insurance are
 * not in the database, so they stay for the user to type.
 */
async function fillFromEmployee() {
  const emp = payslip.employee;
  if (!emp || !payslip.period) return;
  const token = ++payslip.loadToken;
  lastCalc = null;
  updatePrintButton();
  setEmployeeStatus(`Loading ${payslip.period.label} for ${emp.name || emp.arabic_name}…`, "loading");

  let row = null;
  try {
    const supabase = await window.IEnergyAuth.getClient();
    const { data, error } = await supabase.rpc("report_monthly", {
      p_from: payslip.period.from,
      p_to: payslip.period.to,
      p_meal_rate: null,
      p_site_id: null,
    });
    if (error) throw error;
    if (token !== payslip.loadToken) return;
    row = (data || []).find((r) => String(r.employee_id) === String(emp.id)) || null;
  } catch (err) {
    if (token !== payslip.loadToken) return;
    setEmployeeStatus("Could not load the period's attendance: " + (err && err.message ? err.message : err), "error");
    return;
  }

  const n = (v) => Number(v || 0);
  setField("insurableBase", emp.si_basic_wage == null ? NaN : Number(emp.si_basic_wage));
  setField("allowances", n(row && row.total_allowances));
  setField("incentive", n(row && row.incentive));
  setField("bonus", n(row && row.bonus));
  setField("overtimeHours", n(row && row.overtime));
  setField("deductionDays", n(row && row.deducted_days));
  setField("deductionHours", n(row && row.late_hours));
  setField("penaltiesDays", n(row && row.absence_penalties_only) + n(row && row.other_penalties));
  setField("adjustmentDays", n(row && row.adjusted_days));
  setField("adjustmentHours", n(row && row.adjusted_hours));
  setField("salaryAdjustment", n(row && row.adjustments));
  setField("advanceLoan", n(row && row.salary_advance));
  ["insurableBase"].forEach((id) => { const el = $(id); if (el) checkSiField(el); });

  const noWage = emp.si_basic_wage == null;
  const parts = [];
  parts.push(row
    ? `Filled from ${payslip.period.label} attendance and variables.`
    : `No attendance or variables for ${payslip.period.label}; those fields are set to 0.`);
  if (noWage) parts.push("No S.I. basic wage on the employee record; type it.");
  parts.push("Type the basic salary (and medical insurance, if any) to calculate.");
  setEmployeeStatus(parts.join(" "), row && !noWage ? "ok" : "warn");

  // Calculate straight away if a basic salary is already there.
  if (parseNumber($("basicGross").value) >= 5500 && !$("btnCalc").disabled) {
    calculate();
  } else {
    clearResults();
    try { $("basicGross").focus(); } catch (_) {}
  }
}

function updatePrintButton() {
  const btn = $("btnPrintPayslip");
  if (!btn) return;
  const ready = !!(payslip.employee && lastCalc);
  btn.disabled = !ready;
  btn.title = ready ? "Print the payslip for the selected employee"
    : (payslip.employee ? "Fill the basic salary and calculate first" : "Select an employee and calculate first");
}

function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function payslipHtml() {
  const emp = payslip.employee;
  const { p, r } = lastCalc;
  const per = payslip.period;
  const money = (x) => (Math.abs(x) < 0.005 ? 0 : x)
    .toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const line = (label, value, note) =>
    `<tr><td>${escHtml(label)}${note ? `<span class="note">${escHtml(note)}</span>` : ""}</td><td class="num">${money(value)}</td></tr>`;
  const total = (label, value) =>
    `<tr class="total"><td>${escHtml(label)}</td><td class="num">${money(value)}</td></tr>`;

  const earnings = [
    line("Basic salary", p.basic),
    line("Allowances", p.allowances),
    line("Incentive", p.incentive),
    line("Bonus", p.bonus),
    line("Overtime", r.overtimeValue, p.overtimeHours ? `${fmtNumber(p.overtimeHours)} h` : ""),
    line("Total variables", r.totalAdjustments,
      (p.adjustmentDays || p.adjustmentHours) ? `${fmtNumber(p.adjustmentDays)} d, ${fmtNumber(p.adjustmentHours)} h` : ""),
    line("Payroll deductions", -r.payrollDeductions, p.deductionDays ? `${fmtNumber(p.deductionDays)} d` : ""),
    total("Gross salary", r.gross),
  ].join("");

  const deductions = [
    line("Employee S.I. share", r.siEmployee, `${fmtNumber(DEFAULT_EMPLOYEE_SI_RATE_PCT)}% of ${fmtNumber(p.insurableBase)}`),
    line("Taxes", r.taxes),
    line("Other funds (martyrs' fund)", r.funds),
    total("Net salary", r.net),
    line("Penalties and latency", r.penaltiesLatency, r.penaltiesLatencyDays ? `${fmtNumber(r.penaltiesLatencyDays)} d` : ""),
    line("Salary advance", p.advanceLoan),
    line("Medical insurance", p.medicalInsurance),
    line("Union membership", p.unionMembership),
    total("Other deductions", r.otherDeductions),
  ].join("");

  const info = [
    ["Code", emp.code],
    ["Name", emp.name || emp.arabic_name],
    ["Title", emp.title],
    ["Department", emp.department],
    ["Sector", emp.sector],
    ["S.I. number", emp.si_no],
  ].map(([k, v]) => `<div class="info-item${k === "Name" ? " name" : ""}"><span>${escHtml(k)}</span><strong>${escHtml(v ?? "") || "—"}</strong></div>`).join("");

  const logo = new URL("../logo.png", location.href).href;
  const printed = new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<title>Payslip - ${escHtml(emp.code)} - ${escHtml(emp.name || "")} - ${escHtml(per.label)}</title>
<style>
  @page { size: A4 portrait; margin: 5mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 12px/1.45 Arial, Helvetica, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #111; padding-bottom: 10px; }
  header img { height: 46px; }
  header .title { text-align: right; }
  header h1 { margin: 0; font-size: 22px; letter-spacing: .5px; }
  header p { margin: 2px 0 0; color: #444; }
  .info { display: flex; flex-wrap: nowrap; gap: 14px; margin: 14px 0; padding: 8px 10px; border: 1px solid #bbb; border-radius: 6px; }
  .info-item { flex: 1 1 auto; min-width: 0; }
  .info-item.name { flex-grow: 2.5; }
  .info-item span { display: block; color: #555; font-size: 10.5px; text-transform: uppercase; letter-spacing: .3px; }
  .info-item strong { display: block; font-size: 12px; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  h2 { font-size: 13px; margin: 0 0 6px; padding: 5px 8px; background: #eee; border: 1px solid #bbb; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 5px 8px; border-bottom: 1px solid #ddd; vertical-align: top; }
  td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  td .note { display: block; color: #666; font-size: 10.5px; }
  tr.total td { font-weight: 700; border-top: 1px solid #111; border-bottom: 1px solid #111; }
  /* One row under the tables, same top position as before: signatures on the
     left, a compact paid-salary box on the right. */
  .bottom { margin-top: 16px; display: flex; align-items: flex-start; gap: 28px; }
  .sign { flex: 1 1 auto; display: grid; grid-template-columns: 1fr 1fr; gap: 28px; }
  .sign div { margin-top: 37px; border-top: 1px solid #111; padding-top: 4px; text-align: center; color: #333; }
  .paid { flex: 0 0 auto; margin-left: auto; display: flex; gap: 18px; align-items: center; padding: 7px 12px; border: 2px solid #111; border-radius: 6px; font-size: 13px; font-weight: 700; white-space: nowrap; }
  footer { margin-top: 18px; color: #777; font-size: 10px; text-align: right; }
</style></head><body>
<header>
  <img src="${escHtml(logo)}" alt="iEnergy" />
  <div class="title"><h1>PAYSLIP</h1><p>${escHtml(per.label)} &middot; ${escHtml(dmy(per.from))} to ${escHtml(dmy(per.to))}</p></div>
</header>
<section class="info">${info}</section>
<section class="cols">
  <div><h2>Earnings (EGP)</h2><table>${earnings}</table></div>
  <div><h2>Deductions (EGP)</h2><table>${deductions}</table></div>
</section>
<div class="bottom">
  <div class="sign"><div>Prepared by</div><div>Employee signature</div></div>
  <div class="paid"><span>Paid salary</span><span>${money(r.paid)} EGP</span></div>
</div>
<footer>Printed ${escHtml(printed)}</footer>
</body></html>`;
}

function printPayslip() {
  if (!payslip.employee) return;
  // Re-run so the payslip always matches what is in the fields now.
  const res = calculate();
  if (!res) return;
  let frame = $("payslipFrame");
  if (frame) frame.remove();
  frame = document.createElement("iframe");
  frame.id = "payslipFrame";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(payslipHtml());
  doc.close();
  const go = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (_) {}
  };
  const img = doc.querySelector("img");
  if (img && !img.complete) {
    img.addEventListener("load", go, { once: true });
    img.addEventListener("error", go, { once: true });
  } else {
    setTimeout(go, 50);
  }
}

let basicCalcTimer = null;

function initPayslip() {
  fillPeriodSelect();
  const input = $("employeeSearch");
  if (!input) return;

  input.addEventListener("input", () => {
    if (payslip.employee) {
      payslip.employee = null;
      payslip.loadToken++;
      $("btnClearEmployee").disabled = false;
      setEmployeeStatus("");
      updatePrintButton();
    }
    showEmployeeOptions(searchEmployees(input.value));
  });
  input.addEventListener("focus", () => showEmployeeOptions(searchEmployees(payslip.employee ? "" : input.value)));
  input.addEventListener("blur", () => setTimeout(hideEmployeeOptions, 100));
  input.addEventListener("keydown", (e) => {
    const ul = $("employeeOptions");
    const items = Array.from(ul.querySelectorAll(".picker-option:not(.is-none)"));
    if (e.key === "Escape") { hideEmployeeOptions(); return; }
    if (!items.length) return;
    let i = items.findIndex((li) => li.classList.contains("is-active"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (ul.hidden) showEmployeeOptions(searchEmployees(input.value));
      i = e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items.forEach((li, k) => li.classList.toggle("is-active", k === i));
      items[i].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const li = items[Math.max(0, i)];
      const emp = payslip.employees.find((x) => String(x.id) === li.dataset.id);
      if (emp) pickPayslipEmployee(emp);
    }
  });

  $("periodSelect").addEventListener("change", () => {
    readPeriod();
    if (payslip.employee) fillFromEmployee();
  });
  $("btnClearEmployee").addEventListener("click", clearPayslipEmployee);
  $("btnPrintPayslip").addEventListener("click", printPayslip);

  // With an employee selected, calculate as soon as the basic salary is
  // filled: quietly while typing, with any errors once the field is left.
  const basic = $("basicGross");
  basic.addEventListener("input", () => {
    if (!payslip.employee) return;
    clearTimeout(basicCalcTimer);
    basicCalcTimer = setTimeout(() => {
      if ($("btnCalc").disabled) return;
      if (parseNumber(basic.value) >= 5500) calculate({ quiet: true });
    }, 450);
  });
  basic.addEventListener("blur", () => {
    if (!payslip.employee) return;
    clearTimeout(basicCalcTimer);
    if ($("btnCalc").disabled || String(basic.value).trim() === "") return;
    calculate();
  });
  // Other fields edited after the fill (e.g. medical insurance) update
  // the results too, once the basic salary is there.
  CALC_FIELD_IDS.filter((id) => id !== "basicGross").forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("blur", () => {
      if (!payslip.employee || $("btnCalc").disabled) return;
      if (parseNumber(basic.value) >= 5500) calculate({ quiet: true });
    });
  });
  updatePrintButton();
}

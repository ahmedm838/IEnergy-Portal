/* Payroll arithmetic for the Payroll transfer page.

   The same month the portal's Salary Calculator works out (computeMonth in
   salary-calculator/app.js), with the same Settings values: the salary tax
   table, the S.I. shares, the annual personal exemption and the late grace.
   They are read from app_settings when the page opens; the numbers below are
   only the fallback if that read fails.

     day value          = Basic / 30   (hourly = Basic / 240, x 8)
     Total additions    = Allowances + Incentive + Bonus + Overtime hrs x hourly x 1.5
     Total variables    = (Adjusted days + Adjusted hours / 8) x day value + Salary adjustment
     Payroll deductions = Deducted days x day value
     Gross              = Basic + Total additions + Total variables - Payroll deductions
     Taxable            = Gross - Employee S.I. share
     Taxes              = tax table on (Taxable x 12 - personal exemption), / 12
     Other funds        = Gross x 0.05%   (martyrs' fund)
     Net                = Gross - Employee S.I. - Taxes - Other funds, rounded up to the pound
     Other deductions   = (Penalty days + max(0, Late hours - grace) / 8) x day value
     Paid               = Net - Other deductions - Salary advance - Medical insurance
                          - Union membership, rounded up to the pound

   The Salary Calculator stops at piastres; the transfer pays whole pounds,
   rounded up, as the company's payroll sheet always has. */
window.PAYROLL = (function(){

const OVERTIME_MULTIPLIER = 1.5;
const HOURS_PER_DAY = 8;

const settings = {
  empRatePct: 11,
  comRatePct: 18.75,
  exemption: 20000,
  lateGrace: 2,
  siMin: 5500,
  siMax: 16700,
  brackets: [
    { up_to: 40000, rate: 0, all_from_above: null },
    { up_to: 55000, rate: 10, all_from_above: 600000 },
    { up_to: 70000, rate: 15, all_from_above: 700000 },
    { up_to: 200000, rate: 20, all_from_above: 800000 },
    { up_to: 400000, rate: 22.5, all_from_above: 900000 },
    { up_to: 1200000, rate: 25, all_from_above: 1200000 },
    { up_to: null, rate: 27.5, all_from_above: null },
  ],
  loaded: false,
};

/* Up to the next whole pound; the small epsilon stops 1234.0000001 from
   floating-point noise becoming 1235. */
const roundUp = v => Math.ceil(v - 1e-9);

const num = v => {
  if (v == null || v === '' || v === '-') return 0;
  const n = parseFloat(String(v).replace(/,/g, '').trim());
  return isNaN(n) ? 0 : n;
};

/* The portal's Supabase client, from the portal page this one sits in. */
function client(){
  let auth = null;
  try { auth = (parent !== window && parent.IEnergyAuth) || window.IEnergyAuth; } catch(e){ auth = window.IEnergyAuth; }
  if (!auth || !auth.getClient) return Promise.reject(new Error('Open Bank forms from the portal.'));
  return auth.getClient();
}

async function loadSettings(){
  const supabase = await client();
  const { data, error } = await supabase.from('app_settings').select('key, value')
    .in('key', ['salary_tax_brackets','si_wage_min','si_wage_max','si_employee_share_pct',
                'si_company_share_pct','personal_exemption_annual','late_grace_hours']);
  if (error) throw error;
  const map = Object.fromEntries((data || []).map(r => [r.key, r.value]));
  const n = key => map[key] == null ? NaN : Number(map[key]);
  if (n('si_wage_min') > 0) settings.siMin = n('si_wage_min');
  if (n('si_wage_max') > settings.siMin) settings.siMax = n('si_wage_max');
  if (n('si_employee_share_pct') >= 0 && n('si_employee_share_pct') <= 100) settings.empRatePct = n('si_employee_share_pct');
  if (n('si_company_share_pct') >= 0 && n('si_company_share_pct') <= 100) settings.comRatePct = n('si_company_share_pct');
  if (n('personal_exemption_annual') >= 0) settings.exemption = n('personal_exemption_annual');
  if (n('late_grace_hours') >= 0) settings.lateGrace = n('late_grace_hours');
  const b = map.salary_tax_brackets;
  if (Array.isArray(b) && b.length && b.every(x => x && Number.isFinite(Number(x.rate)))){
    settings.brackets = b.map(x => ({
      up_to: x.up_to == null ? null : Number(x.up_to),
      rate: Number(x.rate),
      all_from_above: x.all_from_above == null ? null : Number(x.all_from_above),
    }));
  }
  settings.loaded = true;
  return settings;
}

/* Same as calcAnnualTaxEG in the Salary Calculator. */
function annualTax(income){
  const I = Math.max(0, Number(income) || 0);
  const brackets = settings.brackets;
  let merged = -1;
  brackets.forEach((b, i) => { if (b.all_from_above != null && I > Number(b.all_from_above)) merged = i; });
  let tax = 0, from = 0;
  for (let i = 0; i < brackets.length; i++){
    const b = brackets[i];
    const top = b.up_to == null ? Infinity : Number(b.up_to);
    if (i < merged){ from = top; continue; }
    const lo = i === merged ? 0 : from;
    if (I > lo) tax += (Math.min(I, top) - lo) * (Number(b.rate) / 100);
    from = top;
    if (I <= top) break;
  }
  return tax;
}

/* p: basic, insurableBase, allowances, incentive, bonus, overtimeHours,
   deductionDays, lateHours, penaltiesDays, adjustmentDays, adjustmentHours,
   salaryAdjustment, medicalInsurance, unionMembership, advanceLoan */
function computeMonth(p){
  const hourlyRate = p.basic / 240;
  const dayRate = hourlyRate * HOURS_PER_DAY;
  const overtimeValue = p.overtimeHours * hourlyRate * OVERTIME_MULTIPLIER;
  const totalAdditions = p.allowances + p.incentive + p.bonus + overtimeValue;
  const totalVariables = (p.adjustmentDays + p.adjustmentHours / HOURS_PER_DAY) * dayRate + p.salaryAdjustment;
  const payrollDeductions = p.deductionDays * dayRate;
  const gross = p.basic + totalAdditions + totalVariables - payrollDeductions;
  const siEmployee = p.insurableBase * settings.empRatePct / 100;
  const siCompany = p.insurableBase * settings.comRatePct / 100;
  const taxable = gross - siEmployee;
  const taxableAnnual = Math.max(0, taxable * 12 - settings.exemption);
  const taxes = annualTax(taxableAnnual) / 12;
  const funds = Math.max(0, gross) * 0.0005;
  const net = roundUp(gross - siEmployee - taxes - funds);
  const lateDeductedHours = Math.max(0, p.lateHours - settings.lateGrace);
  const otherDeductionDays = p.penaltiesDays + lateDeductedHours / HOURS_PER_DAY;
  const otherDeductions = otherDeductionDays * dayRate;
  const paid = roundUp(net - otherDeductions - p.advanceLoan - p.medicalInsurance - (p.unionMembership || 0));
  return { hourlyRate, dayRate, overtimeValue, totalAdditions, totalVariables, payrollDeductions,
    gross, siEmployee, siCompany, taxable, taxes, funds, net, lateDeductedHours,
    otherDeductionDays, otherDeductions, paid };
}

return { settings, num, client, loadSettings, annualTax, computeMonth };
})();

/* Payroll arithmetic for the Payroll transfer page.

   The formulas are not written here any more. They come from Settings >
   Payroll > Payroll formulas (app_settings payroll_formulas), worked out by
   the shared ../payroll-formulas.js, the same engine the Salary Calculator
   and its payslip use. Each formula row there has a Payroll transfer
   column; where it is blank this page uses the Salary Calculator's formula.

   The defaults, used until somebody saves their own, are what this page
   always did. Nothing is rounded here; the transfer sheet rounds what it
   pays up to the whole pound:
     Penalties and latency = (Penalty days + max(0, Late hours - grace) / 8) x day value
     Other deductions      = Medical insurance
     Paid                  = Net - Penalties and latency - Salary advance - Other deductions

   The Settings values (tax table, S.I. shares, personal exemption, late
   grace) are read from app_settings when the page opens; the numbers
   below are only the fallback if that read fails. */
window.PAYROLL = (function(){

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
                'si_company_share_pct','personal_exemption_annual','late_grace_hours','payroll_formulas']);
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
  const f = window.PayrollFormulas.compile(map.payroll_formulas);
  if (f.ok) formulas = f;
  else {
    // A broken saved set must not pay anybody from it: the defaults are
    // used and the page says so.
    formulas = window.PayrollFormulas.compile(null);
    settings.formulasNote = 'The saved payroll formulas have an error (' + f.errors[0].key + ': ' + f.errors[0].message + '), so the default formulas were used. Fix them in Settings > Payroll.';
  }
  settings.loaded = true;
  return settings;
}

let formulas = window.PayrollFormulas.compile(null);

function annualTax(income){
  return window.PayrollFormulas.annualTax(income, settings.brackets);
}

/* p: basic, insurableBase, siGross, allowances, incentive, bonus, overtimeHours,
   deductionDays, lateHours, penaltiesDays, adjustmentDays, adjustmentHours,
   salaryAdjustment, medicalInsurance, advanceLoan
   overrides: optional, see PayrollFormulas.run (the year-to-date tax) */
function computeMonth(p, overrides){
  const PF = window.PayrollFormulas;
  const scope = PF.run(formulas, PF.fromPageInputs(p), {
    employee_si_pct: settings.empRatePct,
    company_si_pct: settings.comRatePct,
    personal_exemption: settings.exemption,
    late_grace: settings.lateGrace,
    brackets: settings.brackets,
  }, 'transfer', overrides);
  return PF.toResult(scope);
}

/* The formula rows that feed the payroll taxes draft: [{ key, col }], from
   each row's "Taxes draft column" in Settings > Payroll > Payroll formulas. */
function taxColumns(){
  return (formulas.rows || []).filter(r => r.tax_col).map(r => ({ key: r.key, col: r.tax_col }));
}

return { settings, num, client, loadSettings, annualTax, computeMonth, taxColumns };
})();

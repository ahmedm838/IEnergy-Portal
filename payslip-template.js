/* The salary payslip template, shared by the pages that print payslips.

   Bank forms > Payroll transfer prints the payslips of the employees the
   user ticks, four to an A4 page, cut lines between them. Each slip is the
   Salary Calculator's payslip layout: logo and PAYSLIP title, the employee
   strip, Earnings and Deductions side by side, then the signatures.

   PayslipTemplate.pageHtml(slips, { title, logo })
     slips: [{ period: { label, from, to },            // from/to: yyyy-mm-dd
               emp: { code, name, title, department, sector, si },
               p: { basic, allowances, incentive, bonus, advanceLoan },
               r: PayrollFormulas.toResult(...) }]
   returns a whole HTML document, ready to print. */
window.PayslipTemplate = (function () {
  const PER_PAGE = 4;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (x) => (Math.abs(Number(x) || 0) < 0.005 ? 0 : Number(x))
    .toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dmy = (iso) => /^\d{4}-\d{2}-\d{2}/.test(String(iso || "")) ? String(iso).slice(0, 10).split("-").reverse().join("-") : (iso || "");

  // Every row is one line high, so the two columns line up row for row and
  // Paid salary sits level with Gross salary.
  const line = (label, value) => `<tr><td>${esc(label)}</td><td class="num">${money(value)}</td></tr>`;
  // styled like the Earnings / Deductions headings
  const bar = (label, value) => `<tr class="bar"><td>${esc(label)}</td><td class="num">${money(value)}</td></tr>`;
  const total = (label, value) => `<tr class="total"><td>${esc(label)}</td><td class="num">${money(value)}</td></tr>`;

  function slipHtml(s, logo) {
    const { p, r, emp, period } = s;
    const earnTotal = [p.basic, p.allowances, p.incentive, p.bonus, r.overtimeValue, r.totalVariables].reduce((t, v) => t + (Number(v) || 0), 0);
    const dedTotal = [r.siEmployee, r.taxes, r.funds, r.payrollDeductions, r.penaltiesLatency, r.otherDeductions, p.advanceLoan].reduce((t, v) => t + (Number(v) || 0), 0);
    const earnings = [
      line("Basic salary", p.basic),
      line("Allowances", p.allowances),
      line("Incentive", p.incentive),
      line("Bonus", p.bonus),
      line("Overtime", r.overtimeValue),
      line("Other variables", r.totalVariables),
    ].join("");
    const deductions = [
      line("Employee S.I. share", r.siEmployee),
      line("Taxes and martyrs' fund", (Number(r.taxes) || 0) + (Number(r.funds) || 0)),
      line("Payroll deductions", r.payrollDeductions),
      line("Penalties and latency", r.penaltiesLatency),
      line("Other deductions", r.otherDeductions),
      line("Salary advance", p.advanceLoan),
      bar("Paid salary", r.paid),
    ].join("");
    const info = [
      ["Code", emp.code],
      ["Name", emp.name],
      ["Title", emp.title],
      ["Department", emp.department],
      ["Sector", emp.sector],
      ["S.I. number", emp.si],
    ].map(([k, v]) => `<div class="info-item${k === "Name" ? " name" : ""}"><span>${esc(k)}</span><strong>${esc(v ?? "") || "—"}</strong></div>`).join("");
    return `<article class="slip">
<header>
  <img src="${esc(logo)}" alt="iEnergy" />
  <div class="title"><h1>PAYSLIP</h1><p>${esc(period.label)} &middot; ${esc(dmy(period.from))} to ${esc(dmy(period.to))}</p></div>
</header>
<section class="info">${info}</section>
<section class="cols">
  <div><h2><span>Earnings (EGP)</span><span class="num">${money(earnTotal)}</span></h2><table>${earnings}</table></div>
  <div><h2><span>Deductions (EGP)</span><span class="num">${money(dedTotal)}</span></h2><table>${deductions}</table></div>
</section>
<div class="sign"><div>Prepared by ..................................................</div><div>Employee signature ..................................................</div></div>
</article>`;
  }

  const CSS = `
  @page { size: A4 portrait; margin: 5mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font: 8.6px/1.3 Arial, Helvetica, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* One A4 page (287mm inside the margins) holds four slips. */
  .page { height: 286mm; display: grid; grid-template-rows: repeat(${PER_PAGE}, 1fr); break-after: page; page-break-after: always; overflow: hidden; }
  .page:last-child { break-after: auto; page-break-after: auto; }
  .slip { padding: 3mm 4mm 2.5mm; border-bottom: 1px dashed #888; overflow: hidden; display: flex; flex-direction: column; }
  .page .slip:last-child { border-bottom: 0; }
  header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1.5px solid #111; padding-bottom: 4px; }
  header img { height: 24px; }
  header .title { text-align: right; }
  header h1 { margin: 0; font-size: 14px; letter-spacing: .5px; }
  header p { margin: 1px 0 0; color: #444; }
  .info { display: flex; flex-wrap: nowrap; gap: 8px; margin: 5px 0; padding: 3px 6px; border: 1px solid #bbb; border-radius: 4px; }
  .info-item { flex: 1 1 auto; min-width: 0; }
  .info-item.name { flex-grow: 2.5; }
  .info-item span { display: block; color: #555; font-size: 7px; text-transform: uppercase; letter-spacing: .3px; }
  .info-item strong { display: block; font-size: 8.6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  /* The Earnings and Deductions headings and Paid salary are
     one bar style, exactly the same height. */
  h2 { display: flex; justify-content: space-between; align-items: center; box-sizing: border-box; height: 17px; font-size: 8.8px; line-height: 11px; font-weight: 700; margin: 0 0 2px; padding: 0 6px; background: #eee; border: 1px solid #bbb; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 1.1px 6px; border-bottom: 1px solid #ddd; vertical-align: top; }
  td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  tr.bar td { box-sizing: border-box; height: 17px; font-size: 8.8px; line-height: 11px; font-weight: 700; background: #eee; border: 1px solid #bbb; padding: 0 6px; vertical-align: middle; }
  tr.bar td:first-child { border-right: 0; } tr.bar td:last-child { border-left: 0; }
  tr.total td { font-weight: 700; border-top: 1px solid #111; border-bottom: 1px solid #111; }
  .sign { margin-top: auto; display: grid; grid-template-columns: 1fr 1fr; gap: 28px; }
  .sign div { margin-top: 12px; padding-top: 2px; text-align: left; color: #333; }
  @media screen { body { background: #888; } .page { width: 200mm; margin: 6mm auto; background: #fff; } }
`;

  function pageHtml(slips, opts) {
    const o = opts || {};
    const logo = o.logo || "";
    const pages = [];
    for (let i = 0; i < slips.length; i += PER_PAGE) {
      pages.push(`<div class="page">${slips.slice(i, i + PER_PAGE).map((s) => slipHtml(s, logo)).join("")}</div>`);
    }
    return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<title>${esc(o.title || "Payslips")}</title>
<style>${CSS}</style></head><body>
${pages.join("\n")}
</body></html>`;
  }

  return { PER_PAGE, pageHtml, slipHtml };
})();

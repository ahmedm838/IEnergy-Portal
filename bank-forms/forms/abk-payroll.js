/* ABK — Payroll Transfer.

   The payroll sheet, the transfer sheet the debit order refers to as
   "كما بالكشف المرفق", and the debit order letter itself, built on one page
   from the portal and the month's basic salaries.

   The letter's wording is in forms/abk-payroll-transfer.js. */
window.FORM_DEFS = window.FORM_DEFS || {};

window.FORM_DEFS['payroll-sheet'] = {
  title: 'Payroll Transfer',
  bank:  'Al Ahli Bank of Kuwait – Egypt',
  ready: true,
  pageUrl: 'payroll-sheet.html',   // its own page, not a stamped PDF
};

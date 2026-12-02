# Bank Forms

Moved here from the `ahmedm838/bank-forms` repository on 30 Nov 2026. It is now
a portal page at `/bank-forms/`.

## Who can open it

- The **finance** role (a user role with Bank forms added) and super admins.
- Settings > Page access decides it, like every other portal page. The
  database applies the same rule to the data (`can_open_page('bank-forms')`),
  so a page that is not allowed cannot read the lists either.

## How it is put together

- `index.html` is the portal page: sign-in, the page bar (name, role, theme,
  Main page, Sign out) and an iframe that shows the Bank forms pages.
- `forms.html` is the Forms page (it was `index.html` in the old repo). The
  other pages (`form.html`, `other-forms.html`, `banks.html`, `suppliers.html`,
  `transactions.html`, `defaults.html`, `payroll-sheet.html`) are unchanged in
  what they do. Opened on their own they send you to `index.html`.
- `workspace.js` keeps the working memory in the portal page's RAM, copies
  the portal's theme (system, dark or light) into each page, and passes
  activity up so the portal's idle sign-out does not end a session while
  someone is filling a form.

## Where the data lives

Banks, suppliers, transactions and form defaults are in the portal database,
table `bank_forms_data` (one row per list). They used to be Excel files in a
public GitHub repository saved with a personal access token; neither the
files nor the token are used any more. Each save carries the version it was
loaded at, so a save made over somebody else's newer change is refused.

The old password gate is gone: the portal sign-in replaces it.

After a change to these pages, run `node bump-version.mjs` so browsers fetch
the new files.

## Payroll Transfer

`payroll-sheet.html` builds the payroll sheet, the transfer sheet and the
payroll debit order on one page. The upload has eight columns: Code, English
Name, ID No., S.I. No., Bank Acc. No., Basic Salary, Medical Insurance and
Union Membership (a form to fill in can be downloaded from the page). Code,
English name, ID No. and S.I. No. are checked against the employee record,
and bank account, ID and S.I. numbers for repeats inside the list; each
difference is listed as a mismatch. Bank accounts come only from this
list; the portal does not keep them. Everything else comes from the portal
for the chosen period (21st to 20th): the employee record (Arabic name, title,
S.I. number and basic wage) through the database function
`payroll_transfer_data`, and the Salary Calculator's formulas with the
Settings page's tax table, S.I. shares, exemption and late grace
(`payroll-calc.js`). Net and paid salary round up to the pound. Anything that
does not line up is listed as a mismatch and left out until it is ticked in.

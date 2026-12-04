import { useEffect, useMemo, useState } from 'react'
import { supabase, run } from '../lib/supabase'
import SaveBar from './SaveBar'
import { Alert, Button, Card, CardHeader, Input, Select, Td, Th } from './ui'
// The same engine the Salary Calculator and the Payroll transfer load, so
// what is checked and worked out here is exactly what they will do.
import '../../../../payroll-formulas.js'
import { DEFAULT_TAX_BRACKETS, DEFAULT_SI_EMPLOYEE_PCT, DEFAULT_SI_COMPANY_PCT, DEFAULT_PERSONAL_EXEMPTION } from './SalaryTaxCard'

const PF = globalThis.PayrollFormulas

/**
 * Payroll formulas, editable by a super admin.
 *
 * Saved in app_settings under "payroll_formulas" as { rows: [...] }. The
 * Salary Calculator (and its payslip) uses each row's first formula; Bank
 * forms > Payroll transfer uses the second where it is filled in and the
 * first where it is blank. Until something is saved, both use the
 * defaults in payroll-formulas.js, which are the formulas they always had.
 *
 * Rows run top to bottom: a formula can use the inputs, the Settings
 * values and any row above it. Built-in rows can be edited and moved, not
 * removed or renamed, because the pages read them by name; extra helper
 * rows can be added and removed.
 *
 * Each row's "Taxes draft column" picks the column of the payroll taxes
 * draft (Bank forms > Payroll transfer) its Payroll transfer value goes to;
 * blank keeps it out of the draft, and rows sharing a column are added up.
 */

const SAMPLE = {
  basic: '10000', si_basic_wage: '8000', si_gross_wage: '9000', allowances: '1500', incentive: '0', bonus: '0',
  overtime_hours: '4', deducted_days: '1', late_hours: '3', penalty_days: '0',
  adjusted_days: '0', adjusted_hours: '0', salary_adjustment: '0',
  medical_insurance: '200', salary_advance: '0',
}

const toDraft = (rows) => rows.map((r) => ({ key: r.key, label: r.label, calc: r.calc, transfer: r.transfer || '', tax_col: r.tax_col || '', custom: !!r.custom }))
const strip = (rows) => rows.map(({ key, label, calc, transfer, tax_col }) => ({ key, label, calc, transfer, tax_col: tax_col || '' }))
const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—')

export default function PayrollFormulasCard({ readOnly }) {
  const [saved, setSaved] = useState(null)
  const [rows, setRows] = useState([])
  const [settings, setSettings] = useState(null)
  const [sample, setSample] = useState(SAMPLE)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [showRef, setShowRef] = useState(false)

  async function load() {
    try {
      const data = await run(
        supabase
          .from('app_settings')
          .select('key, value')
          .in('key', ['payroll_formulas', 'salary_tax_brackets', 'si_employee_share_pct', 'si_company_share_pct', 'personal_exemption_annual', 'late_grace_hours']),
      )
      const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]))
      const draft = toDraft(PF.normalize(map.payroll_formulas))
      setSaved(draft)
      setRows(draft)
      setSettings({
        employee_si_pct: Number(map.si_employee_share_pct ?? DEFAULT_SI_EMPLOYEE_PCT),
        company_si_pct: Number(map.si_company_share_pct ?? DEFAULT_SI_COMPANY_PCT),
        personal_exemption: Number(map.personal_exemption_annual ?? DEFAULT_PERSONAL_EXEMPTION),
        late_grace: Number(map.late_grace_hours ?? 2),
        brackets: Array.isArray(map.salary_tax_brackets) && map.salary_tax_brackets.length ? map.salary_tax_brackets : DEFAULT_TAX_BRACKETS,
      })
    } catch (err) {
      setError(err.message)
    }
  }
  useEffect(() => { load() }, [])

  const checked = useMemo(() => PF.compile(rows), [rows])
  const errorsFor = (i, which) => checked.errors.filter((e) => e.row === i && e.which === which)

  const example = useMemo(() => {
    if (!checked.ok || !settings) return null
    const inputs = Object.fromEntries(Object.entries(sample).map(([k, v]) => [k, Number(String(v).replace(/,/g, '')) || 0]))
    return {
      calc: PF.run(checked, inputs, settings, 'calc'),
      transfer: PF.run(checked, inputs, settings, 'transfer'),
    }
  }, [checked, settings, sample])

  const changed = saved
    ? rows.length !== saved.length
      ? Math.max(1, rows.filter((r, i) => JSON.stringify(r) !== JSON.stringify(saved[i])).length)
      : rows.filter((r, i) => JSON.stringify(r) !== JSON.stringify(saved[i])).length
    : 0

  const setCell = (i, key, value) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [key]: value } : r)))
  const move = (i, d) => setRows((rs) => {
    const j = i + d
    if (j < 0 || j >= rs.length) return rs
    const copy = [...rs]
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
    return copy
  })
  const remove = (i) => setRows((rs) => rs.filter((_, j) => j !== i))
  function addRow() {
    let n = 1
    while (rows.some((r) => r.key === `custom_${n}`)) n++
    // Just above Gross, where a new addition or deduction usually belongs.
    const at = Math.max(0, rows.findIndex((r) => r.key === 'gross'))
    setRows((rs) => {
      const copy = [...rs]
      copy.splice(at, 0, { key: `custom_${n}`, label: `Custom ${n}`, calc: '0', transfer: '', tax_col: '', custom: true })
      return copy
    })
  }

  async function save() {
    if (!checked.ok) {
      setError(`Fix the formulas first: row ${checked.errors[0].row + 1} (${checked.errors[0].key}): ${checked.errors[0].message}`)
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await run(
        supabase.from('app_settings').upsert(
          [{
            key: PF.SETTINGS_KEY,
            value: { rows: strip(rows) },
            description: 'Payroll formulas: Salary Calculator, payslip and Bank forms Payroll transfer',
          }],
          { onConflict: 'key' },
        ),
      )
      setNotice('Saved. The Salary Calculator, its payslip and the Payroll transfer use these formulas the next time they open.')
      await load()
    } catch (err) {
      setError(err.message.includes('row-level security') ? 'Only a super admin can change the payroll formulas.' : err.message)
    } finally {
      setBusy(false)
    }
  }

  const disabled = readOnly || busy || !saved
  const inputCls = 'py-1 font-mono text-xs'

  return (
    <Card>
      <CardHeader
        title="Payroll formulas"
        subtitle="How the Salary Calculator, its payslip and Bank forms > Payroll transfer work out a salary. Rows run top to bottom: a formula can use the inputs, the Settings values above and any row above it. The Payroll transfer column, where blank, uses the Salary Calculator's formula. The Taxes draft column picks where each row's Payroll transfer value goes in the exported payroll taxes draft; rows sharing a column are added up."
        actions={<Button variant="ghost" size="sm" onClick={() => setShowRef((v) => !v)}>{showRef ? 'Hide' : 'Show'} names and functions</Button>}
      />
      <div className="px-5">
        {readOnly && (
          <Alert tone="info" title="Read-only">Only a super admin can change the payroll formulas.</Alert>
        )}
        {error && <Alert tone="error" onDismiss={() => setError(null)}>{error}</Alert>}
        {notice && <Alert tone="success" onDismiss={() => setNotice(null)}>{notice}</Alert>}
        {!checked.ok && saved && (
          <Alert tone="warning" title={`${checked.errors.length} formula problem${checked.errors.length === 1 ? '' : 's'}`}>
            Marked in red below. Nothing can be saved until they are fixed.
          </Alert>
        )}
      </div>

      {showRef && (
        <div className="grid gap-4 px-5 pt-4 text-xs sm:grid-cols-3">
          <div>
            <div className="mb-1 font-semibold text-ink-2">Inputs</div>
            <ul className="space-y-0.5">
              {PF.INPUTS.map((x) => (
                <li key={x.key}><code className="text-ink">{x.key}</code> <span className="text-ink-4">— {x.label}{x.note ? ` (${x.note})` : ''}</span></li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mb-1 font-semibold text-ink-2">Settings values (this tab)</div>
            <ul className="space-y-0.5">
              {PF.SETTINGS.map((x) => (
                <li key={x.key}><code className="text-ink">{x.key}</code> <span className="text-ink-4">— {x.label}{settings ? `: ${settings[x.key]}` : ''}</span></li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mb-1 font-semibold text-ink-2">Signs and functions</div>
            <ul className="space-y-0.5 text-ink-3">
              <li><code className="text-ink">+ - * / ( )</code> and <code className="text-ink">&lt; &lt;= &gt; &gt;= == !=</code></li>
              <li><code className="text-ink">max(a, b, …)</code>, <code className="text-ink">min(a, b, …)</code>, <code className="text-ink">abs(x)</code></li>
              <li><code className="text-ink">round(x)</code>, <code className="text-ink">round(x, 2)</code></li>
              <li><code className="text-ink">roundup(x)</code> — up to the whole pound</li>
              <li><code className="text-ink">rounddown(x)</code> — down to the whole pound</li>
              <li><code className="text-ink">if(test, then, else)</code></li>
              <li><code className="text-ink">tax(annual)</code> — the salary tax table above</li>
            </ul>
          </div>
        </div>
      )}

      <div className="p-5">
        <div className="overflow-auto rounded-lg border border-line">
          <table className="w-full">
            <thead>
              <tr>
                <Th className="w-10">#</Th>
                <Th className="min-w-[9rem]">Name</Th>
                <Th className="min-w-[10rem]">Result</Th>
                <Th className="min-w-[18rem]">Salary Calculator &amp; payslip</Th>
                <Th className="min-w-[18rem]">Payroll transfer <span className="font-normal text-ink-4">(blank = same)</span></Th>
                <Th className="min-w-[8rem]">Taxes draft column</Th>
                {example && <Th className="text-right">Example</Th>}
                {example && <Th className="text-right">Example transfer</Th>}
                <Th />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r, i) => {
                const keyErr = errorsFor(i, 'key')
                const calcErr = errorsFor(i, 'calc')
                const trErr = errorsFor(i, 'transfer')
                const bad = (list) => (list.length ? ' border-edge-danger ring-1 ring-on-danger' : '')
                return (
                  <tr key={i} className="align-top">
                    <Td className="tabular">{i + 1}</Td>
                    <Td>
                      {r.custom ? (
                        <Input className={inputCls + bad(keyErr)} value={r.key} disabled={disabled}
                          onChange={(e) => setCell(i, 'key', e.target.value.toLowerCase())} aria-label="Name" />
                      ) : (
                        <code className="text-xs text-ink-2">{r.key}</code>
                      )}
                      {keyErr.map((e, k) => <div key={k} className="mt-1 text-xs text-on-danger">{e.message}</div>)}
                    </Td>
                    <Td>
                      <Input className="py-1 text-sm" value={r.label} disabled={disabled}
                        onChange={(e) => setCell(i, 'label', e.target.value)} aria-label="Result" />
                    </Td>
                    <Td>
                      <Input className={inputCls + bad(calcErr)} value={r.calc} disabled={disabled} dir="ltr" spellCheck={false}
                        onChange={(e) => setCell(i, 'calc', e.target.value)} aria-label="Salary Calculator formula" />
                      {calcErr.map((e, k) => <div key={k} className="mt-1 text-xs text-on-danger">{e.message}</div>)}
                    </Td>
                    <Td>
                      <Input className={inputCls + bad(trErr)} value={r.transfer} disabled={disabled} dir="ltr" spellCheck={false}
                        placeholder="Same as Salary Calculator"
                        onChange={(e) => setCell(i, 'transfer', e.target.value)} aria-label="Payroll transfer formula" />
                      {trErr.map((e, k) => <div key={k} className="mt-1 text-xs text-on-danger">{e.message}</div>)}
                    </Td>
                    <Td>
                      <Select
                        className="py-1 font-mono text-xs"
                        value={r.tax_col || ''} disabled={disabled} dir="ltr"
                        onChange={(e) => setCell(i, 'tax_col', e.target.value)} aria-label="Taxes draft column">
                        <option value="">—</option>
                        {PF.TAX_DRAFT_COLUMNS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </Select>
                      {r.tax_col && rows.some((o, j) => j !== i && o.tax_col === r.tax_col) && (
                        <div className="mt-1 text-xs text-ink-4">Added to the other {r.tax_col} row{rows.filter((o, j) => j !== i && o.tax_col === r.tax_col).length > 1 ? 's' : ''}</div>
                      )}
                    </Td>
                    {example && <Td className="tabular whitespace-nowrap text-right text-sm">{fmt(example.calc[r.key])}</Td>}
                    {example && (
                      <Td className={'tabular whitespace-nowrap text-right text-sm' + (Math.abs(example.calc[r.key] - example.transfer[r.key]) > 1e-9 ? ' font-semibold' : ' text-ink-4')}>
                        {fmt(example.transfer[r.key])}
                      </Td>
                    )}
                    <Td className="whitespace-nowrap text-right">
                      {!readOnly && (
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="sm" disabled={disabled || i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</Button>
                          <Button variant="ghost" size="sm" disabled={disabled || i === rows.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</Button>
                          {r.custom && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => remove(i)}>Remove</Button>}
                        </div>
                      )}
                    </Td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {!readOnly && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" disabled={disabled} onClick={addRow}>Add helper row</Button>
            <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setRows(toDraft(PF.normalize(null)))}>
              Restore the default formulas
            </Button>
          </div>
        )}

        <div className="mt-5">
          <div className="mb-2 text-sm font-semibold text-ink-2">Example month</div>
          <p className="mb-3 text-xs text-ink-4">
            Try the formulas on these numbers; the Example columns above update as you type, using the Settings values on this tab as last saved.
          </p>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {PF.INPUTS.map((x) => (
              <label key={x.key} className="block text-xs text-ink-3">
                {x.label}
                <Input className="mt-1 py-1 text-right text-sm tabular" inputMode="decimal" value={sample[x.key]}
                  onChange={(e) => setSample((s) => ({ ...s, [x.key]: e.target.value }))} />
              </label>
            ))}
          </div>
        </div>
      </div>

      {!readOnly && (
        <SaveBar
          count={changed}
          busy={busy}
          onSave={save}
          onDiscard={() => setRows(saved)}
          hint="The formulas are saved together."
        />
      )}
    </Card>
  )
}

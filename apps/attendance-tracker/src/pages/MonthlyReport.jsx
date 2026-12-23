import { usePrintLog } from '../lib/activity'
import { useCallback, useEffect, useMemo, useState } from 'react'
import PeriodLabel from '../components/PeriodLabel'
import MultiSelectFilter from '../components/MultiSelectFilter'
import { supabase, run } from '../lib/supabase'
import { useLookups } from '../lib/useLookups'
import { exportSheet, prefetchExcel } from '../lib/exportXlsx'
import { payrollPeriod, payrollPeriodLabel, shiftPayrollPeriod, num } from '../lib/format'
import {
  Alert,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Select,
  Spinner,
  Td,
  Th,
} from '../components/ui'

/** Report 2 — the "monthly report" sheet (payroll input). */
/**
 * A number Excel will treat as one, or the original text.
 *
 * si_no is a text column in the database, so it arrives as a string
 * and ExcelJS writes a text cell -- a number format on the column
 * does nothing to a value that is not a number, which is why the
 * column looked unchanged however it was formatted. The value itself
 * has to be converted.
 *
 * Only all-digit values are converted, and only when no leading zero
 * would be lost: "0123" as a number is 123, which is a different
 * insurance number, and silently changing one in a payroll sheet is
 * worse than leaving it as text. Anything else -- blank, a hyphen, a
 * letter -- is left exactly as it came.
 */
function digitsOrText(value) {
  const text = String(value ?? '').trim()
  if (!/^[0-9]+$/.test(text)) return value ?? ''
  if (text.length > 1 && text.startsWith('0')) return text
  // Beyond this, a number loses precision rather than being stored.
  if (!Number.isSafeInteger(Number(text))) return text
  return Number(text)
}

export default function MonthlyReport() {
  const lookups = useLookups()

  const [range, setRange] = useState(() => payrollPeriod())
  usePrintLog('Attendance Tracker > Period report', `Period report, ${range.from} to ${range.to}`)
  const mealRate = Number(lookups.mealRate ?? 0)
  const [siteId, setSiteId] = useState('')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [exporting, setExporting] = useState(false)
  /* The detailed view is off by default. These are the workings
     behind Total Allowances and Total Deductions -- useful when a
     figure is being queried, noise when it is not. */
  const [detailed, setDetailed] = useState(false)
  /* Which departments to show. Empty means all of them, which is what
     an untouched filter should do -- the alternative, an empty table
     until you tick something, makes the button compulsory. */
  const [departments, setDepartments] = useState(() => new Set())

  // Warm the Excel library so the click-to-download gap stays inside the
  // browser's user-activation window.
  useEffect(() => {
    prefetchExcel()
  }, [])

  const load = useCallback(async () => {
    if (lookups.loading || range.from > range.to) return
    setLoading(true)
    setError(null)
    try {
      const data = await run(
        supabase.rpc('report_monthly', {
          p_from: range.from,
          p_to: range.to,
          p_meal_rate: mealRate,
          p_site_id: siteId === '' ? null : Number(siteId),
        }),
      )
      setRows(data ?? [])
    } catch (err) {
      setError(err.message)
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [range.from, range.to, mealRate, siteId, lookups.loading])

  useEffect(() => {
    load()
  }, [load])

  const currency = lookups.currency
  const hpd = Number(lookups.requiredHoursPerDay) || 8

  /* The four payroll variables, worked out from figures the report
     already returns:
       Total additions (EGP)     = allowances + incentive + bonus
       Payroll deductions (days) = absence days + deducted leaves
       Penalties and latency (days) = absence penalties + other penalties
                                   + late hours beyond the grace / hpd
       Total adjustments (days)  = adjusted days + adjusted hours / hpd
     Overtime stays in hours beside them. */
  const payrollRows = useMemo(
    () =>
      rows.map((r) => ({
        ...r,
        total_additions:
          Number(r.total_allowances || 0) + Number(r.incentive || 0) + Number(r.bonus || 0),
        payroll_deductions: Number(r.deducted_days || 0),
        other_deductions:
          Number(r.absence_penalties_only || 0) +
          Number(r.other_penalties || 0) +
          Number(r.late_deducted_hours || 0) / hpd,
        total_adjustments_days: Number(r.adjusted_total_hours || 0) / hpd,
      })),
    [rows, hpd],
  )

  const totals = useMemo(() => {
    const sum = (key) => payrollRows.reduce((acc, r) => acc + Number(r[key] || 0), 0)
    return {
      employees: payrollRows.length,
      total_additions: sum('total_additions'),
      overtime: sum('overtime'),
      payroll_deductions: sum('payroll_deductions'),
      other_deductions: sum('other_deductions'),
      total_adjustments_days: sum('total_adjustments_days'),
      adjustments: sum('adjustments'),
      salary_advance: sum('salary_advance'),
      records: sum('records'),
    }
  }, [payrollRows])

  /* The payroll variables on the main view, defined once so the header,
     the cells and the export cannot disagree about order. */
  const payrollColumns = useMemo(
    () => [
      // Same order as the Salary Calculator: additions, variables,
      // payroll deductions, penalties and latency.
      { header: `Total Additions (${currency})`, key: 'total_additions', numFmt: '#,##0.00', digits: 2,
        tip: (r) => `${num(r.total_allowances)} allowances + ${num(r.incentive)} incentive + ${num(r.bonus)} bonus` },
      { header: 'Overtime (hrs)', key: 'overtime', numFmt: '#,##0.00', digits: 2 },
      { header: 'Total Variables (days)', key: 'total_adjustments_days', numFmt: '#,##0.00', digits: 2,
        tip: (r) => `${num(r.adjusted_days)} adjusted day(s) + ${num(r.adjusted_hours)} adjusted hour(s) ÷ ${hpd}` },
      { header: `Salary adj. (${currency})`, key: 'adjustments', numFmt: '#,##0.00', digits: 2 },
      { header: 'Total Payroll Deductions (days)', key: 'payroll_deductions', numFmt: '#,##0.00', digits: 2,
        tip: (r) => `${num(r.absence_days, 0)} absence day(s) + ${num(r.deducted_leaves, 0)} deducted leave(s)` },
      { header: 'Penalties and Latency (days)', key: 'other_deductions', numFmt: '#,##0.00', digits: 2,
        tip: (r) => `${num(r.absence_penalties_only)} absence penalty + ${num(r.other_penalties)} other penalty day(s) + ${num(r.late_deducted_hours)} h late beyond the grace ÷ ${hpd}` },
      { header: `Salary Advance (${currency})`, key: 'salary_advance', numFmt: '#,##0.00', digits: 2 },
    ],
    [currency, hpd],
  )

  /* Defined once and used twice: the header reads from here, and so
     does the body. The base columns are written out as a header list
     and a separate hand-written row of cells, which only stay in step
     because somebody counts them. More pairs kept that way would
     drift the first time one was added in one place and not the other,
     and a shifted column on a payroll report is a wrong number rather
     than an untidy one.

     digits is for the screen: a count of days is a whole number, hours
     and money are not. */
  const detailColumns = useMemo(
    () => [
      { header: `Total Allowances (${currency})`, key: 'total_allowances', numFmt: '#,##0.00', digits: 2 },
      { header: `Incentive (${currency})`, key: 'incentive', numFmt: '#,##0.00', digits: 2 },
      { header: `Bonus (${currency})`, key: 'bonus', numFmt: '#,##0.00', digits: 2 },
      { header: 'Absence penalties (days)', key: 'absence_penalties_only', numFmt: '#,##0.00', digits: 2 },
      { header: 'Other penalties (days)', key: 'other_penalties', numFmt: '#,##0.00', digits: 2 },
      { header: 'Late deducted (hrs)', key: 'late_deducted_hours', numFmt: '#,##0.00', digits: 2 },
      { header: 'Total Deductions (hrs)', key: 'total_deductions', numFmt: '#,##0.00', digits: 2 },
      { header: 'Late hours', key: 'late_hours', numFmt: '#,##0.00', digits: 2 },
      // Days actually worked, which is not the Records column beside it:
      // that counts every row saved, weekends and leave included, to show
      // recording gaps. is_working_day, the same flag the Employee Report
      // filters on.
      { header: 'Attended days', key: 'attended_days', numFmt: '0', digits: 0 },
      { header: 'Meals', key: 'meals', numFmt: '#,##0.00', digits: 2 },
      { header: `Transport (${currency})`, key: 'transport', numFmt: '#,##0.00', digits: 2 },
      { header: 'Adj. days', key: 'adjusted_days', numFmt: '#,##0.00', digits: 2 },
      { header: 'Adj. hours', key: 'adjusted_hours', numFmt: '#,##0.00', digits: 2 },
      // The two parts of Deducted days, for when that figure is queried.
      { header: 'Deducted leaves', key: 'deducted_leaves', numFmt: '#,##0.00', digits: 2 },
      { header: 'Absence days', key: 'absence_days', numFmt: '0', digits: 0 },
      { header: 'Sick leaves', key: 'sick_leaves', numFmt: '0', digits: 0 },
    ],
    [currency],
  )

  const columns = useMemo(
    () => [
      // Code first: it is what payroll matches a row on, and it is the
      // pair's anchor on screen -- the two are frozen against the left
      // edge, and the narrow fixed-width one belongs on the outside.
      { header: 'Code', key: 'code', numFmt: '0' },
      { header: 'Name', key: 'name' },
      // Stored as text, exported as a number -- see digitsOrText below
      // for what happens to one that is not all digits.
      { header: 'S.I. No.', key: 'si_no', numFmt: '0' },
      { header: 'Title', key: 'title' },
      { header: 'Site', key: 'site' },
      { header: 'Department', key: 'department' },
      // How many days this row was built from. A low count beside full
      // allowances is a recording gap, not a payroll figure.
      { header: 'Records', key: 'records', numFmt: '0' },
      ...payrollColumns,
      ...(detailed ? detailColumns : []),
    ],
    [detailed, detailColumns, payrollColumns],
  )

  async function handleExport() {
    const site = lookups.sites?.find((s) => String(s.id) === siteId)
    setExporting(true)
    setError(null)
    try {
    await exportSheet(
      {
        title: 'Period report',
        subtitle: `${range.from} to ${range.to}`,
        sheetName: 'Period report',
        meta: [
          ['Meal allowance rate', Number(mealRate || 0)],
          ['Site', site ? site.name : 'All sites'],
          // Say which departments the sheet covers, so a filtered export
          // cannot be mistaken for the whole payroll run.
          ['Departments', departments.size ? [...departments].map((d) => d || 'none').join(', ') : 'All'],
          ['Employees', visibleRows.length],
          ['Generated', new Date().toLocaleString()],
        ],
        columns,
        rows: visibleRows.map((r) => ({
          ...r,
          code: Number(r.code),
          si_no: digitsOrText(r.si_no),
          records: Number(r.records),
          // PostgREST hands numeric back as a string. The sheet needs
          // numbers or every one of these lands as text Excel will not
          // add up.
          ...Object.fromEntries(
            [...payrollColumns, ...detailColumns].map((c) => [c.key, Number(r[c.key] ?? 0)]),
          ),
        })),
      },
      `period-report-${range.from}_${range.to}.xlsx`,
    )
    } catch (err) {
      setError(`Could not build the Excel file: ${err.message}`)
    } finally {
      setExporting(false)
    }
  }

  /* Built from the rows on screen rather than the departments table: a
     department with nobody in it this period is not worth offering, and
     the count beside each name says how many rows it would leave. */
  const departmentOptions = useMemo(() => {
    const counts = new Map()
    for (const r of payrollRows) {
      const name = r.department ?? ''
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({
        value: name,
        // Somebody with no department still has to be selectable, or
        // they could never be filtered to.
        label: name || '— no department —',
        count,
      }))
  }, [payrollRows])

  /* One list, used by the table, the Excel export and the empty state.
     If the export read `rows` instead, the sheet would quietly hold
     people the screen was filtering out -- and a payroll sheet that
     does not match what was checked is worse than no filter at all. */
  const visibleRows = useMemo(() => {
    if (departments.size === 0) return payrollRows
    return payrollRows.filter((r) => departments.has(r.department ?? ''))
  }, [payrollRows, departments])

  /* A department can vanish between periods. Ticked names that are no
     longer on offer would filter everything away with nothing on screen
     to explain it, so they are dropped when the rows change. */
  useEffect(() => {
    if (departments.size === 0) return
    const available = new Set(departmentOptions.map((o) => o.value))
    const kept = [...departments].filter((d) => available.has(d))
    if (kept.length !== departments.size) setDepartments(new Set(kept))
  }, [departmentOptions, departments])

  function shiftPeriod(delta) {
    setRange(shiftPayrollPeriod(range.to, delta))
  }

  if (lookups.loading) return <Spinner />

  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="no-print flex flex-wrap items-center gap-x-4 gap-y-1">
        <h1 className="text-xl font-semibold text-ink">Period report</h1>
        <p className="text-sm text-ink-3">
          Payroll input for every employee whose status is marked payable.
        </p>
        <PeriodLabel from={range.from} to={range.to} />
      </div>

      <Card className="no-print">
        <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="From date">
            <Input
              type="date"
              value={range.from}
              onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
            />
          </Field>
          <Field label="To date">
            <Input
              type="date"
              value={range.to}
              onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
            />
          </Field>
          <Field label="Site">
            <Select value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              <option value="">All sites</option>
              {lookups.sites?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex items-end gap-2">
            <Button variant="secondary" onClick={() => shiftPeriod(-1)}>
              ‹
            </Button>
            <Button variant="secondary" onClick={() => setRange(payrollPeriod())}>
              This period
            </Button>
            <Button variant="secondary" onClick={() => shiftPeriod(1)}>
              ›
            </Button>
          </div>
        </div>
      </Card>

      {error && <Alert tone="error">{error}</Alert>}

      <section aria-label="Period report totals" aria-busy={loading}
        className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {[
          ['employees', 'Employees', `${num(totals.records, 0)} records in range`],
          ['total_additions', 'Total additions', currency],
          ['overtime', 'Overtime', 'hours'],
          ['total_adjustments_days', 'Total variables', 'days'],
          ['payroll_deductions', 'Total payroll deductions', 'days'],
          ['other_deductions', 'Penalties and latency', 'days'],
          ['salary_advance', 'Salary advances', currency],
        ].map(([key, label, unit]) => (
          <div key={key} className="min-w-0 rounded-lg border border-line bg-panel px-2 py-2 shadow-sm">
            <p className="text-[10px] font-medium leading-tight text-ink-3">{label}</p>
            <p className={`tabular mt-1 break-words text-sm font-semibold leading-snug ${
              (key === 'payroll_deductions' || key === 'other_deductions') && totals[key] > 0 ? 'text-on-danger' : 'text-ink'
            }`}>
              {loading || error ? '—' : num(totals[key], key === 'employees' ? 0 : 2)}
            </p>
            <p className="mt-0.5 text-[10px] leading-tight text-ink-4">
              {key === 'employees' && (loading || error) ? 'records in range' : unit}
            </p>
          </div>
        ))}
      </section>

      <Card>
        <CardHeader
          title="Payroll input"
          subtitle={`${range.from} to ${range.to}`}
          actions={
            <>
              <MultiSelectFilter
                label="Department"
                options={departmentOptions}
                selected={departments}
                onChange={setDepartments}
              />
              <Button
                variant={detailed ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setDetailed((on) => !on)}
                title="Late hours, meals, transport, adjustments, leaves and absences"
              >
                {detailed ? 'Hide detail' : 'Detailed view'}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => window.print()}>
                Print
              </Button>
              <Button size="sm" onClick={handleExport} disabled={visibleRows.length === 0 || exporting}>
                {exporting ? 'Preparing…' : 'Export Excel'}
              </Button>
            </>
          }
        />
        {loading ? (
          <Spinner />
        ) : visibleRows.length === 0 ? (
          <EmptyState title="Nobody has activity in this period">
            Only employees with attendance or adjustments in the selected dates appear here. Check
            the date range, and that attendance has been recorded on the Attendance page.
          </EmptyState>
        ) : (
          <div className="max-h-[70vh] overflow-auto">
            <table className="sticky-head frozen-id-cols w-full border-collapse">
              <thead>
                <tr>
                  {columns.map((c) => (
                    <Th
                      key={c.key}
                      className={c.numFmt || c.key === 'code' ? 'text-right' : undefined}
                    >
                      {c.header}
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visibleRows.map((r) => (
                  <tr key={r.employee_id} className="hover:bg-hover">
                    <Td className="tabular text-right">{r.code}</Td>
                    <Td className="font-medium text-ink">{r.name}</Td>
                    <Td>{r.si_no}</Td>
                    <Td>{r.title}</Td>
                    <Td>{r.site}</Td>
                    <Td>{r.department}</Td>
                    <Td className="tabular text-right">{num(r.records, 0)}</Td>
                    {payrollColumns.map((c) => (
                      <Td
                        key={c.key}
                        className={`tabular text-right ${
                          c.key === 'total_additions' ? 'font-semibold' : ''
                        } ${
                          (c.key === 'payroll_deductions' || c.key === 'other_deductions') &&
                          Number(r[c.key]) > 0
                            ? 'text-on-danger'
                            : ''
                        }`}
                        title={c.tip ? c.tip(r) : undefined}
                      >
                        {num(r[c.key], c.digits)}
                      </Td>
                    ))}
                    {detailed &&
                      detailColumns.map((c) => (
                        <Td key={c.key} className="tabular text-right">
                          {num(r[c.key], c.digits)}
                        </Td>
                      ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="no-print text-xs text-ink-4">
        Records is the number of attendance days recorded for that employee in the period; every
        other figure on the row is built from them, so a low count beside full allowances means
        days are missing rather than money is owed. Total Additions = Allowances + Incentive + Bonus
        (overtime is in hours beside it). Total Variables = Adjusted Days + Adjusted Hours ÷ {hpd}{' '}
        (Salary adj. is the money part, beside it). Total Payroll Deductions = Absence Days +
        Deducted Leaves. Penalties and Latency = Absence Penalties + Other Penalties + Late Hours beyond{' '}
        {lookups.lateGraceHours} h ÷ {hpd}. Variables and penalties are entered on the Variables
        page. Hover a figure for its parts; Detailed view shows them as columns.
      </p>
    </div>
  )
}

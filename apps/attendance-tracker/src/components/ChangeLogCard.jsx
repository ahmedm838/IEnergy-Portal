import { useState } from 'react'
import { supabase, run } from '../lib/supabase'
import { exportSheet } from '../lib/exportXlsx'
import { toISODate, longDateLabel } from '../lib/format'
import { buildDatabaseScript, downloadText } from '../lib/exportDatabase'
import { useAuth } from '../lib/auth'
import { Alert, Button, Card, CardHeader, Field, Input } from './ui'

/** The first day of the month n months before today, and today. */
function defaultRange() {
  const today = new Date()
  const from = new Date(today.getFullYear(), today.getMonth() - 1, today.getDate())
  return { from: toISODate(from), to: toISODate(today) }
}

/**
 * Every change in the period, in pages.
 *
 * PostgREST caps how many rows one request may return, and the cap is
 * the server's setting rather than anything this asks for -- so a
 * request with no range gets the first page and no indication that
 * there was a second. A log is the one report where a silent cut is
 * worst: it would read as "that is everything that happened", and the
 * changes it left out are exactly the ones somebody came looking for.
 *
 * One upload of a month's attendance writes up to 31 lines per
 * employee, so a company-wide month passes a thousand easily.
 *
 * Paged until a short page comes back, which is the only reliable
 * signal that the end has been reached: a full page might be the last
 * one or might not, and asking again costs one request to find out.
 */
async function fetchAllChanges(range) {
  const pageSize = 1000
  const all = []
  for (let from = 0; ; from += pageSize) {
    const page = await run(
      supabase
        .rpc('report_audit_log', { p_from: range.from, p_to: range.to })
        .range(from, from + pageSize - 1),
    )
    all.push(...(page ?? []))
    if (!page || page.length < pageSize) return all
  }
}

/**
 * Export the change log.
 *
 * The log records who changed what, when, and what it was before --
 * written by a database trigger on every table (new tables get it the
 * moment they are made), plus structure changes, accounts and sign-ins,
 * so it cannot be edited from here or anywhere else in the app. This card only reads it out.
 *
 * It is deliberately an export rather than a table on screen. The
 * question people bring to a change log is "what happened to this
 * person in this period", which is a filter-and-sort job, and a
 * spreadsheet does that better than a page of rows nobody can pivot.
 */
export default function ChangeLogCard() {
  const [range, setRange] = useState(defaultRange)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const { isSuperAdmin } = useAuth()
  const [dbBusy, setDbBusy] = useState(null)

  /**
   * Everything -- structure, rows, policies, grants, sign-ins -- as one
   * .sql file that rebuilds the database in a new Supabase project.
   * Super admins only: the file holds every salary, national ID and
   * password hash, and the database functions refuse anyone else anyway.
   */
  async function exportDatabase() {
    setError(null)
    setNotice(null)
    setDbBusy('Starting…')
    try {
      const rpc = (name, args) => run(supabase.rpc(name, args ?? {}))
      const { sql, tables, rows } = await buildDatabaseScript(rpc, setDbBusy)
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
      downloadText(sql, `ienergy-database-${stamp}.sql`)
      setNotice(
        `Backed up the whole database: ${tables} tables, ${rows.toLocaleString()} rows, with ` +
          'functions, policies, sign-ins and the change log. Restore steps are at the top of the file; ' +
          'its last step checks every table came back complete. ' +
          'It holds salaries, national IDs and password hashes, so keep it private.',
      )
    } catch (e) {
      setError(`Database backup failed: ${e.message ?? String(e)}`)
    } finally {
      setDbBusy(null)
    }
  }

  async function exportLog() {
    setError(null)
    setNotice(null)
    if (range.from > range.to) {
      setError('The first date must be on or before the second.')
      return
    }
    setBusy(true)
    try {
      const rows = await fetchAllChanges(range)
      if (!rows?.length) {
        // Not an error: an empty period is a real answer, and the log
        // only holds changes made since it was switched on.
        setNotice(
          `No changes recorded between ${longDateLabel(range.from)} and ${longDateLabel(range.to)}.`,
        )
        return
      }
      await exportSheet(
        {
          title: 'Change log',
          subtitle: `${longDateLabel(range.from)} to ${longDateLabel(range.to)}`,
          sheetName: 'Change log',
          meta: [['Changes', rows.length]],
          columns: [
            { header: 'Date', key: 'changed_on' },
            { header: 'Time', key: 'changed_at' },
            { header: 'Signed-in user', key: 'actor' },
            { header: 'Role', key: 'actor_role' },
            { header: 'Action', key: 'action' },
            { header: 'Record', key: 'record' },
            { header: 'Employee code', key: 'employee_code', numFmt: '0' },
            { header: 'Employee', key: 'employee_name' },
            { header: 'Change made', key: 'change' },
          ],
          rows,
        },
        `change-log-${range.from}_${range.to}.xlsx`,
      )
      setNotice(`Exported ${rows.length} change${rows.length === 1 ? '' : 's'}.`)
    } catch (e) {
      setError(e.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader
        title="Change log"
        subtitle="Who changed what, when, and what it was before. Recorded by the database on every table: attendance, adjustments, employee records, holidays, every Settings list (sites, departments, statuses, roles, page access, payroll and bank forms lists…), plus changes to the database structure, accounts created or deleted, sign-ins, password changes, personnel files replaced, full database backups, and every Print, Save PDF and WhatsApp button pressed (whether the print was then cancelled, or the message sent, the portal cannot see)."
      />
      <div className="grid gap-4 p-5 sm:grid-cols-[repeat(2,minmax(0,160px))_auto] sm:items-end">
        <Field label="From">
          <Input
            type="date"
            value={range.from}
            onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
          />
        </Field>
        <Field label="To">
          <Input
            type="date"
            value={range.to}
            onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={exportLog} disabled={busy || Boolean(dbBusy)}>
            {busy ? 'Exporting…' : 'Export log (Excel)'}
          </Button>
          {/* Beside the log export, and only for super admins: a copy of
              the entire database that can rebuild it somewhere else. */}
          {isSuperAdmin && (
            <Button
              variant="secondary"
              onClick={exportDatabase}
              disabled={busy || Boolean(dbBusy)}
              title="Every table with its records, plus functions, views, triggers, RLS policies, grants, sign-ins and the change log, as one .sql file that rebuilds the database in a new Supabase project."
            >
              {dbBusy ? 'Backing up database…' : 'Back up full database (SQL)'}
            </Button>
          )}
        </div>
      </div>

      {dbBusy && (
        <p className="px-5 pb-4 text-sm text-ink-3" role="status">{dbBusy}</p>
      )}

      {error && (
        <div className="px-5 pb-4">
          <Alert tone="error" onDismiss={() => setError(null)}>{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="px-5 pb-4">
          <Alert tone="info" onDismiss={() => setNotice(null)}>{notice}</Alert>
        </div>
      )}

      <p className="px-5 pb-5 pt-1 text-xs text-ink-4">
        The log starts from the day it was switched on. Changes made before that were never
        recorded anywhere — the tables only ever kept who touched a row last, overwritten by the
        next edit — so they cannot be shown here or recovered.
      </p>
    </Card>
  )
}

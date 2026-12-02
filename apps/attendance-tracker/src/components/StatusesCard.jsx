import { useState } from 'react'
import { supabase, run } from '../lib/supabase'
import { usePendingEdits } from '../lib/usePendingEdits'
import SaveBar from './SaveBar'
import { Alert, Button, Card, CardHeader, Checkbox, Field, Input, Td, Th } from './ui'

/* The eight sections of the Employee Database record, in the page's order. */
export const STATUS_SECTIONS = [
  ['identity', 'Identity'],
  ['employment', 'Employment'],
  ['social_insurance', 'Social insurance'],
  ['contact', 'Contact'],
  ['personal', 'Personal'],
  ['leaving', 'Leaving'],
  ['payroll', 'Payroll'],
  ['personnel_file', 'Personnel file'],
]
const DEFAULT_SECTIONS = ['identity', 'employment', 'contact', 'personal']
const savedSections = (status) =>
  Array.isArray(status.mandatory_sections) ? status.mandatory_sections : DEFAULT_SECTIONS
const ordered = (list) => STATUS_SECTIONS.map(([k]) => k).filter((k) => list.includes(k))
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

const FLAGS = [
  ['in_payroll', (on) => (on ? 'In payroll' : 'Excluded')],
  ['allows_records', () => 'Can be recorded'],
  ['counts_as_active', () => 'Counts as active'],
]

/**
 * Settings > Employees Database > Employee statuses.
 *
 * Every tick here -- in payroll, can be recorded, counts as active, and
 * the mandatory sections of the Employee Database record -- and every new
 * status is held on the card until Save changes, and Discard drops it.
 */
export default function StatusesCard({ lookups, readOnly }) {
  const edits = usePendingEdits()
  const [added, setAdded] = useState([])
  const [form, setForm] = useState(blank)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const statuses = lookups.statuses ?? []
  const sectionsReady = statuses.some((s) => Array.isArray(s.mandatory_sections))

  const sectionsOf = (s) => {
    const staged = edits.valueOf(s, 'mandatory_sections')
    return Array.isArray(staged) ? staged : DEFAULT_SECTIONS
  }
  function toggleSection(s, key) {
    const now = sectionsOf(s)
    const next = ordered(now.includes(key) ? now.filter((k) => k !== key) : [...now, key])
    // back to what is saved: hand over the saved array itself, so it is not an edit
    const saved = savedSections(s)
    edits.stage(s, { mandatory_sections: sameList(next, ordered(saved)) ? s.mandatory_sections : next })
  }
  const setNew = (key, patch) => setAdded((list) => list.map((x) => (x.key === key ? { ...x, ...patch } : x)))

  function addStatus(event) {
    event.preventDefault()
    setError(null)
    const name = form.name.trim().replace(/\s+/g, ' ')
    if (!name) return
    const taken = [...statuses.map((s) => s.name), ...added.map((a) => a.name)]
    if (taken.some((n) => n.toLowerCase() === name.toLowerCase())) {
      setError(`There is already an employee status called "${name}".`)
      return
    }
    setAdded((list) => [...list, { ...form, name, key: `new-${Date.now()}`, mandatory_sections: DEFAULT_SECTIONS }])
    setForm(blank())
  }

  function discard() {
    edits.discard()
    setAdded([])
    setError(null)
  }

  async function save() {
    setError(null)
    setNotice(null)
    setBusy(true)
    try {
      const changes = edits.pending(statuses)
      for (const { row, patch } of changes) {
        if (!sectionsReady) delete patch.mandatory_sections
        if (Object.keys(patch).length) await run(supabase.from('employee_statuses').update(patch).eq('id', row.id))
      }
      let order = Math.max(0, ...statuses.map((s) => s.sort_order ?? 0))
      for (const a of added) {
        order += 1
        const row = {
          name: a.name, in_payroll: a.in_payroll, allows_records: a.allows_records,
          counts_as_active: a.counts_as_active, sort_order: order,
        }
        if (sectionsReady) row.mandatory_sections = ordered(a.mandatory_sections)
        await run(supabase.from('employee_statuses').insert(row))
      }
      const total = changes.length + added.length
      edits.discard()
      setAdded([])
      setNotice(`Saved changes to ${total} employee status${total === 1 ? '' : 'es'}.`)
      await lookups.reload()
    } catch (err) {
      setError(err.message)
      await lookups.reload()
    } finally {
      setBusy(false)
    }
  }

  const rows = [
    ...statuses.map((s) => ({
      key: s.id, name: s.name, isNew: false,
      flag: (f) => edits.valueOf(s, f),
      changed: edits.pending([s]).length > 0,
      toggleFlag: (f) => edits.stage(s, { [f]: !edits.valueOf(s, f) }),
      sections: sectionsOf(s),
      toggleSection: (k) => toggleSection(s, k),
    })),
    ...added.map((a) => ({
      key: a.key, name: a.name, isNew: true,
      flag: (f) => a[f],
      changed: true,
      toggleFlag: (f) => setNew(a.key, { [f]: !a[f] }),
      sections: a.mandatory_sections,
      toggleSection: (k) => setNew(a.key, {
        mandatory_sections: ordered(a.mandatory_sections.includes(k)
          ? a.mandatory_sections.filter((x) => x !== k) : [...a.mandatory_sections, k]),
      }),
    })),
  ]
  const off = readOnly || busy

  return (
    <Card>
      <CardHeader
        title="Employee statuses"
        subtitle="Payable statuses appear in the monthly report, recordable ones can have attendance saved, and active ones mean the employee is still with the company."
      />
      {(error || notice) && (
        <div className="px-5 pt-3">
          {error && <Alert tone="error" onDismiss={() => setError(null)}>{error}</Alert>}
          {notice && <Alert tone="success" onDismiss={() => setNotice(null)}>{notice}</Alert>}
        </div>
      )}
      <table className="w-full">
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key} className={r.changed ? 'bg-tint-warning/40' : ''}>
              <Td className="font-medium text-ink">
                {r.name}
                {r.isNew && (
                  <>
                    <span className="ml-2 text-xs text-ink-4">(new)</span>
                    <Button variant="ghost" size="sm" className="ml-2" disabled={busy}
                      onClick={() => setAdded((list) => list.filter((x) => x.key !== r.key))}>
                      Remove
                    </Button>
                  </>
                )}
              </Td>
              {FLAGS.map(([f, label]) => (
                <Td key={f} className="text-right">
                  <Checkbox label={label(r.flag(f))} checked={!!r.flag(f)} disabled={off} onChange={() => r.toggleFlag(f)} />
                </Td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {/* Which sections of the Employee Database record have to be filled
          in for an employee holding each status. The Employee Database
          page reads these ticks when it saves. */}
      <div className="border-t border-line px-5 pb-2 pt-4">
        <h3 className="text-sm font-semibold text-ink">Mandatory sections in the Employee Database</h3>
        <p className="mt-1 text-xs text-ink-4">
          Tick the sections that must be filled in for each status. Every field in a ticked
          section becomes required, except email, office number and company mobile. Payroll
          needs at least one switch on; Personnel file needs every document uploaded.
        </p>
        {!sectionsReady && (
          <p className="mt-2 text-xs text-ink-3">
            The database update for these ticks is not installed yet; until it is, the defaults
            shown are used and changes to them are not saved.
          </p>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr>
              <Th>Status</Th>
              {STATUS_SECTIONS.map(([key, label]) => <Th key={key} className="text-center">{label}</Th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.key} className={r.changed ? 'bg-tint-warning/40' : ''}>
                <Td className="font-medium text-ink">{r.name}{r.isNew ? ' (new)' : ''}</Td>
                {STATUS_SECTIONS.map(([key, label]) => (
                  <Td key={key} className="text-center">
                    <Checkbox
                      label=""
                      aria-label={`${label} mandatory for ${r.name}`}
                      checked={r.sections.includes(key)}
                      disabled={off || !sectionsReady}
                      onChange={() => r.toggleSection(key)}
                    />
                  </Td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!readOnly && (
        <form className="flex flex-wrap items-end gap-x-5 gap-y-3 border-t border-line p-5" onSubmit={addStatus}>
          <Field label="New status name" className="min-w-0 flex-1">
            <Input
              value={form.name}
              disabled={busy}
              placeholder="e.g. Probation"
              onChange={(e) => setForm((st) => ({ ...st, name: e.target.value }))}
            />
          </Field>
          {FLAGS.map(([f, label]) => (
            <Checkbox key={f} label={f === 'in_payroll' ? 'In payroll' : label()} checked={form[f]}
              onChange={() => setForm((st) => ({ ...st, [f]: !st[f] }))} />
          ))}
          <Button type="submit" size="sm" variant="secondary" disabled={busy || !form.name.trim()}>
            New status
          </Button>
        </form>
      )}
      {!readOnly && (
        <SaveBar
          count={edits.count + added.length}
          busy={busy}
          onSave={save}
          onDiscard={discard}
          hint="Ticks and new statuses are saved only when you press Save changes."
        />
      )}
      <p className="px-5 pb-5 pt-1 text-xs text-ink-4">
        An employee can only have attendance or adjustments saved when they are active
        <em> and</em> hold a status ticked here. Note that leave days are themselves attendance
        records, so if you move people to a status such as “On Leave” while they are away, that
        status needs ticking or their leave cannot be entered.
      </p>
    </Card>
  )
}

function blank() {
  return { name: '', in_payroll: true, allows_records: false, counts_as_active: false }
}

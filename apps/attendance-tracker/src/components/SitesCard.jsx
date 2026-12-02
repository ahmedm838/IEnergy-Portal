import { useState } from 'react'
import { supabase, run } from '../lib/supabase'
import { usePendingEdits } from '../lib/usePendingEdits'
import SaveBar from './SaveBar'
import { Alert, Button, Card, CardHeader, Checkbox, Field, Input, Td } from './ui'

/**
 * Settings > Employees Database > Sites.
 *
 * Nothing is written until Save changes: renames, the Available tick and
 * new sites are all held on the card, and Discard drops them. A rename
 * changes only the label; employees keep the same site id.
 */
export default function SitesCard({ lookups, readOnly }) {
  const edits = usePendingEdits()
  const [added, setAdded] = useState([])          // new sites, not saved yet
  const [newName, setNewName] = useState('')
  const [editing, setEditing] = useState(null)    // { id, name } being renamed
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const sites = lookups.sites ?? []
  const clean = (v) => String(v ?? '').trim().replace(/\s+/g, ' ')

  function addSite(event) {
    event.preventDefault()
    const name = clean(newName)
    if (!name) return
    setAdded((list) => [...list, { key: `new-${Date.now()}`, name, available: true }])
    setNewName('')
  }

  function stageRename(event) {
    event.preventDefault()
    const site = sites.find((s) => s.id === editing.id)
    const name = clean(editing.name)
    if (site && name) edits.stage(site, { name })
    setEditing(null)
  }

  function discard() {
    edits.discard()
    setAdded([])
    setEditing(null)
    setError(null)
  }

  async function save() {
    setError(null)
    setNotice(null)
    const finalNames = [
      ...sites.map((s) => clean(edits.valueOf(s, 'name'))),
      ...added.map((a) => a.name),
    ].map((n) => n.toLowerCase())
    const dup = finalNames.find((n, i) => finalNames.indexOf(n) !== i)
    if (dup) {
      setError(`Two sites would be called "${dup}". Site names must be different.`)
      return
    }
    setBusy(true)
    try {
      const changes = edits.pending(sites)
      for (const { row, patch } of changes) {
        await run(supabase.from('sites').update(patch).eq('id', row.id).select('id').single())
      }
      let order = Math.max(0, ...sites.map((s) => s.sort_order ?? 0))
      for (const a of added) {
        order += 1
        await run(supabase.from('sites').insert({ name: a.name, available: a.available, sort_order: order }).select('id').single())
      }
      const total = changes.length + added.length
      edits.discard()
      setAdded([])
      setNotice(`Saved ${total} site change${total === 1 ? '' : 's'}.`)
      await lookups.reload()
    } catch (err) {
      setError(err.message.includes('duplicate key') ? 'A site with that name already exists.' : err.message)
      await lookups.reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader title="Sites" subtitle="Unavailable sites cannot be assigned to new employees." />
      {(error || notice) && (
        <div className="px-5 pt-3">
          {error && <Alert tone="error" onDismiss={() => setError(null)}>{error}</Alert>}
          {notice && <Alert tone="success" onDismiss={() => setNotice(null)}>{notice}</Alert>}
        </div>
      )}
      <table className="w-full">
        <tbody className="divide-y divide-line">
          {sites.map((s) => {
            const available = edits.valueOf(s, 'available')
            const renamed = edits.isEdited(s, 'name')
            return (
              <tr key={s.id} className={renamed || edits.isEdited(s, 'available') ? 'bg-tint-warning/40' : ''}>
                <Td className="font-medium text-ink">
                  {editing?.id === s.id && !readOnly ? (
                    <form className="flex flex-wrap gap-2" onSubmit={stageRename}>
                      <Input
                        aria-label="Site name"
                        value={editing.name}
                        autoFocus
                        onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                      />
                      <Button type="submit" size="sm" disabled={!clean(editing.name)}>OK</Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <span>{edits.valueOf(s, 'name')}</span>
                      {renamed && <span className="text-xs text-ink-4">(was {s.name})</span>}
                      {!readOnly && (
                        <Button variant="ghost" size="sm" disabled={busy}
                          onClick={() => setEditing({ id: s.id, name: edits.valueOf(s, 'name') })}>
                          Rename
                        </Button>
                      )}
                    </div>
                  )}
                </Td>
                <Td className="text-right">
                  <Checkbox
                    label={available ? 'Available' : 'Unavailable'}
                    checked={available}
                    disabled={readOnly || busy}
                    onChange={() => edits.stage(s, { available: !available })}
                  />
                </Td>
              </tr>
            )
          })}
          {added.map((a) => (
            <tr key={a.key} className="bg-tint-warning/40">
              <Td className="font-medium text-ink">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{a.name}</span>
                  <span className="text-xs text-ink-4">(new)</span>
                  <Button variant="ghost" size="sm" disabled={busy}
                    onClick={() => setAdded((list) => list.filter((x) => x.key !== a.key))}>
                    Remove
                  </Button>
                </div>
              </Td>
              <Td className="text-right">
                <Checkbox
                  label={a.available ? 'Available' : 'Unavailable'}
                  checked={a.available}
                  disabled={busy}
                  onChange={() => setAdded((list) => list.map((x) => (x.key === a.key ? { ...x, available: !x.available } : x)))}
                />
              </Td>
            </tr>
          ))}
        </tbody>
      </table>
      {!readOnly && (
        <>
          <form className="flex flex-wrap items-end gap-2 p-5" onSubmit={addSite}>
            <Field label="New site name" className="min-w-0 flex-1">
              <Input value={newName} disabled={busy} onChange={(e) => setNewName(e.target.value)} />
            </Field>
            <Button type="submit" size="sm" variant="secondary" disabled={busy || !clean(newName)}>Add site</Button>
          </form>
          <SaveBar
            count={edits.count + added.length}
            busy={busy}
            onSave={save}
            onDiscard={discard}
            hint="Renames, ticks and new sites are saved only when you press Save changes."
          />
        </>
      )}
    </Card>
  )
}

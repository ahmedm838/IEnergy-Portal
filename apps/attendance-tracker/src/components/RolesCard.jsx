import { useMemo, useState } from 'react'
import { supabase, run } from '../lib/supabase'
import { SCOPES, roleKeyFrom } from '../lib/roles'
import { forgetPageAccess } from '../lib/pageAccess'
import SaveBar from './SaveBar'
import { Alert, Badge, Button, Card, CardHeader, Input, Select, Td, Th } from './ui'

const SCOPE_LABEL = Object.fromEntries(SCOPES)

/**
 * Roles: their names, and which employees each one sees.
 *
 * A super admin renames any role and adds new ones. Which employees a role
 * sees -- and so can pick in Employee Documents, the reports and every
 * other list -- is either everyone, or themselves and the people below them
 * in their sector. Admin always sees everyone.
 *
 * A new role is read-only, like User, and opens every page until it is
 * unticked in Page access above. Accounts are given a role in the Access
 * card below.
 */
export default function RolesCard({ readOnly, roles, onChanged }) {
  const [drafts, setDrafts] = useState({})   // key -> { name?, scope? }
  const [editing, setEditing] = useState(null)
  const [newName, setNewName] = useState('')
  const [newScope, setNewScope] = useState('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)

  const value = (r, field) => (drafts[r.key] && field in drafts[r.key] ? drafts[r.key][field] : r[field])
  const stage = (r, field, v) => {
    setNotice(null)
    setDrafts((d) => {
      const next = { ...d, [r.key]: { ...(d[r.key] || {}), [field]: v } }
      if (next[r.key][field] === r[field]) delete next[r.key][field]
      if (!Object.keys(next[r.key]).length) delete next[r.key]
      return next
    })
  }
  const changed = useMemo(() => Object.keys(drafts).length, [drafts])

  async function save() {
    for (const [key, patch] of Object.entries(drafts)) {
      if ('name' in patch && !String(patch.name).trim()) {
        setError(`The ${roles.find((r) => r.key === key)?.name} role needs a name.`); return
      }
    }
    setBusy(true); setError(null); setNotice(null)
    try {
      for (const [key, patch] of Object.entries(drafts)) {
        const clean = { ...patch }
        if ('name' in clean) clean.name = String(clean.name).trim()
        await run(supabase.from('roles').update(clean).eq('key', key))
      }
      setDrafts({}); setEditing(null)
      forgetPageAccess()
      setNotice('Saved. Lists already open pick up a new employee scope when they are reloaded.')
      await onChanged()
    } catch (err) {
      setError(`Not saved: ${err.message || err}`)
    } finally {
      setBusy(false)
    }
  }

  async function add(e) {
    e.preventDefault()
    const name = newName.trim()
    if (!name) return
    if (roles.some((r) => r.name.trim().toLowerCase() === name.toLowerCase())) {
      setError(`There is already a role called ${name}.`); return
    }
    setBusy(true); setError(null); setNotice(null)
    try {
      const key = roleKeyFrom(name, roles.map((r) => r.key))
      const position = Math.max(3, ...roles.map((r) => r.position || 0)) + 1
      await run(supabase.from('roles').insert({ key, name, scope: newScope, position }))
      setNewName(''); setNewScope('all')
      forgetPageAccess()
      setNotice(`Added ${name}. It opens every page until you untick some in Page access, and it can be given to an account in the Access card.`)
      await onChanged()
    } catch (err) {
      setError(`Not added: ${err.message || err}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader
        title="Roles"
        subtitle="Name each role and choose which employees it sees and can pick. New roles are read-only, like User."
      />
      <div className="grid gap-4 p-5">
        {error && <Alert tone="error" onDismiss={() => setError(null)}>{error}</Alert>}
        {notice && <Alert tone="success" onDismiss={() => setNotice(null)}>{notice}</Alert>}
        {!roles ? (
          <p className="text-sm text-ink-3">Loading…</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-line">
                  <Th>Role</Th>
                  <Th className="w-80">Employees it sees and can pick</Th>
                  <Th className="w-24 text-right"> </Th>
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => {
                  const nameEdited = drafts[r.key] && 'name' in drafts[r.key]
                  const scopeEdited = drafts[r.key] && 'scope' in drafts[r.key]
                  return (
                    <tr key={r.key} className="border-b border-line align-top last:border-0">
                      <Td>
                        {editing === r.key ? (
                          <Input
                            autoFocus
                            value={value(r, 'name')}
                            maxLength={40}
                            className={`max-w-xs py-1 text-sm ${nameEdited ? 'border-edge-warning' : ''}`}
                            onChange={(e) => stage(r, 'name', e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') setEditing(null) }}
                            aria-label={`Name of the ${r.name} role`}
                          />
                        ) : (
                          <div className="font-medium text-ink">
                            {value(r, 'name')} {nameEdited && <span className="text-xs text-ink-4">•</span>}{' '}
                            {r.built_in && <Badge>built in</Badge>}
                          </div>
                        )}
                        <div className="font-mono text-xs text-ink-4">{r.key}</div>
                      </Td>
                      <Td>
                        {r.key === 'admin' ? (
                          <span className="text-sm text-ink-3">{SCOPE_LABEL.all} (always)</span>
                        ) : (
                          <Select
                            value={value(r, 'scope')}
                            disabled={readOnly || busy}
                            className={`py-1 text-sm ${scopeEdited ? 'border-edge-warning' : ''}`}
                            onChange={(e) => stage(r, 'scope', e.target.value)}
                            aria-label={`Employees the ${r.name} role sees`}
                          >
                            {SCOPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                          </Select>
                        )}
                      </Td>
                      <Td className="text-right">
                        <Button variant="ghost" size="sm" disabled={readOnly || busy}
                          onClick={() => setEditing(editing === r.key ? null : r.key)}>
                          {editing === r.key ? 'Done' : 'Edit'}
                        </Button>
                      </Td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {!readOnly && roles && (
          <form onSubmit={add} className="flex flex-wrap items-end gap-2 border-t border-line pt-4">
            <label className="grid gap-1 text-xs text-ink-3">
              New role
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={40}
                placeholder="e.g. HR" className="w-56 py-1.5 text-sm" disabled={busy} />
            </label>
            <label className="grid gap-1 text-xs text-ink-3">
              Employees it sees
              <Select value={newScope} onChange={(e) => setNewScope(e.target.value)} className="py-1.5 text-sm" disabled={busy}>
                {SCOPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </Select>
            </label>
            <Button type="submit" disabled={busy || !newName.trim()}>Add role</Button>
          </form>
        )}
        <p className="text-xs text-ink-4">
          Super admin (everything) and No access (nothing) are not listed: there is nothing to set
          for them. Admins can edit records; every other role only reads them.
        </p>
      </div>
      {!readOnly && roles && (
        <SaveBar
          count={changed}
          busy={busy}
          onSave={save}
          onDiscard={() => { setDrafts({}); setEditing(null) }}
          hint="Rename roles or change which employees they see, then save."
        />
      )}
    </Card>
  )
}

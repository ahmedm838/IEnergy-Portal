import { useEffect, useState } from 'react'
import { supabase, run } from '../lib/supabase'
import { Alert, Badge, Button, Card, CardHeader, Field, Input } from './ui'

/**
 * ETA payroll portal login, set by a super admin.
 *
 * The user name and password that Bank forms > Payroll transfer's "Get
 * past payroll drafts" button signs in to uptp.eta.gov.eg with, to read
 * the year's submitted monthly salary tax forms instead of uploading them.
 *
 * The password is kept encrypted in Supabase Vault and can never be read
 * back here, not even by a super admin: the card only says one is saved.
 * Leaving the password blank on Save keeps the saved one, so the user
 * name can be corrected alone. Only the edge function reads it.
 */
export default function EtaLoginCard({ readOnly }) {
  const [saved, setSaved] = useState(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    try {
      const rows = await run(supabase.from('eta_logins').select('username, has_password, saved_at').eq('id', 1))
      const row = rows?.[0] ?? { username: null, has_password: false, saved_at: null }
      setSaved(row)
      setUsername(row.username ?? '')
    } catch (err) {
      setError(explain(err))
    }
  }
  useEffect(() => { if (!readOnly) load() }, [readOnly])

  const changed = saved && (username.trim() !== (saved.username ?? '') || password !== '')

  async function save() {
    if (!username.trim()) return setError('Enter the ETA user name.')
    if (!saved?.has_password && !password) return setError('Enter the ETA password.')
    setBusy(true); setError(null); setNotice(null)
    try {
      await run(supabase.rpc('set_eta_uptp_login', { p_username: username.trim(), p_password: password || null }))
      setPassword('')
      setNotice('Saved the ETA payroll portal login.')
      await load()
    } catch (err) {
      setError(explain(err))
    } finally {
      setBusy(false)
    }
  }

  async function clear() {
    if (!window.confirm('Remove the saved ETA payroll portal login? "Get past payroll drafts" stops working until a login is saved again.')) return
    setBusy(true); setError(null); setNotice(null)
    try {
      await run(supabase.rpc('clear_eta_uptp_login'))
      setPassword('')
      setNotice('Removed the ETA payroll portal login.')
      await load()
    } catch (err) {
      setError(explain(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader
        title="ETA payroll portal"
        subtitle="The login Bank forms › Payroll transfer uses to get the year's submitted payroll tax forms from uptp.eta.gov.eg (the same user name and password you sign in to the ETA portal with)."
        actions={saved?.has_password ? <Badge tone="green">Login saved</Badge> : saved ? <Badge tone="slate">No login saved</Badge> : null}
      />
      <div className="px-5">
        {readOnly && (
          <Alert tone="info" title="Super admins only">
            Only a super admin can see or change the ETA payroll portal login.
          </Alert>
        )}
        {error && <Alert tone="error" onDismiss={() => setError(null)}>{error}</Alert>}
        {notice && <Alert tone="success" onDismiss={() => setNotice(null)}>{notice}</Alert>}
      </div>
      {!readOnly && (
        <>
          <form
            className="grid grid-cols-1 items-start gap-4 p-5 md:grid-cols-2"
            autoComplete="off"
            onSubmit={(e) => { e.preventDefault(); if (changed) save() }}
          >
            <Field label="User name" hint="As typed on the ETA sign-in page.">
              <Input
                value={username}
                dir="ltr"
                autoComplete="off"
                disabled={busy || !saved}
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>
            <Field
              label="Password"
              hint={saved?.has_password
                ? 'A password is saved and stays hidden. Type a new one only to replace it.'
                : 'Kept encrypted; it cannot be shown again once saved.'}
            >
              <Input
                type="password"
                value={password}
                dir="ltr"
                autoComplete="new-password"
                placeholder={saved?.has_password ? '••••••••  (saved)' : ''}
                disabled={busy || !saved}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          </form>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-sm">
            <span className="opacity-70">
              {saved?.saved_at ? `Last changed ${new Date(saved.saved_at).toLocaleString('en-GB')}.` : 'Not set yet.'}
            </span>
            <div className="flex gap-2">
              {saved?.has_password && (
                <Button variant="secondary" size="sm" disabled={busy} onClick={clear}>Remove login</Button>
              )}
              <Button size="sm" disabled={busy || !changed} onClick={save}>{busy ? 'Saving…' : 'Save login'}</Button>
            </div>
          </div>
        </>
      )}
    </Card>
  )
}

function explain(err) {
  const message = err?.message ?? String(err)
  if (/eta_logins|set_eta_uptp_login/.test(message) && /does not exist|schema cache/.test(message)) {
    return 'The ETA login database update is not installed yet.'
  }
  return message
}

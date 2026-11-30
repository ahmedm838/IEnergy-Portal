import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'

/* Settings > Roles: the roles a super admin chooses for (the roles table).

   User, Finance and Admin are built in; a super admin renames them and adds
   new ones. scope says which employees a role sees and can pick:
     'all'           every employee
     'sector_below'  themselves and people below them in their sector
   Admin always sees everyone. A new role is read-only, like User.

   Super admin and No access are not in the table: a super admin opens
   everything and No access nothing, so there is nothing to set for them. */

export const SCOPES = [
  ['all', 'Everyone'],
  ['sector_below', 'Own sector, below their level'],
]

// Until the table answers (or if it cannot be read).
export const BUILT_IN_ROLES = [
  { key: 'user', name: 'User', scope: 'sector_below', built_in: true, position: 1 },
  { key: 'finance', name: 'Finance', scope: 'sector_below', built_in: true, position: 2 },
  { key: 'admin', name: 'Admin', scope: 'all', built_in: true, position: 3 },
]

export async function readRoles() {
  const { data, error } = await supabase
    .from('roles')
    .select('key, name, scope, built_in, position')
    .order('position')
    .order('name')
  if (error) throw error
  return data?.length ? data : BUILT_IN_ROLES
}

/* The roles, read once per mount; reload() after a change. */
export function useRoles() {
  const [roles, setRoles] = useState(null)
  const [error, setError] = useState(null)
  const reload = useCallback(() => {
    return readRoles()
      .then((r) => { setRoles(r); setError(null); return r })
      .catch((err) => { setRoles(BUILT_IN_ROLES); setError(err); return BUILT_IN_ROLES })
  }, [])
  useEffect(() => { reload() }, [reload])
  return { roles, error, reload }
}

/* An ID for a new role from its name: latin letters and digits, else a
   short random one (an Arabic name has no latin letters to use). */
export function roleKeyFrom(name, taken) {
  let base = String(name || '').toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24)
  if (!/^[a-z]/.test(base)) base = 'role_' + (base || Math.random().toString(36).slice(2, 7))
  if (base.length < 2) base += '_role'
  let key = base, n = 2
  const reserved = new Set(['user', 'finance', 'admin', 'super_admin', 'no_access', ...taken])
  while (reserved.has(key)) key = `${base}_${n++}`
  return key
}

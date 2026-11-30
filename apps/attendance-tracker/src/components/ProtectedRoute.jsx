import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { canOpenPage, usePageAccess } from '../lib/pageAccess'
import { ONLY } from '../lib/only'
import { Alert, Button, Card, Spinner } from './ui'

/**
 * Gate for every authenticated route.
 *
 * This is a usability layer, not the security boundary — RLS in Postgres
 * is what actually stops a 'no_access' account reading data. Blocking here
 * just means they get a clear message instead of a page full of empty tables.
 */
export default function ProtectedRoute({ children, requireAdmin = false, requireSuperAdmin = false }) {
  const { session, sessionResolved, profile, profileError, loading, role, signOut, mustSetPassword, profileLoading } =
    useAuth()
  const location = useLocation()
  // Settings > Page access: whether this role may open the tracker at all.
  const access = usePageAccess(!!session)

  // Only blank the page when there is nothing to show yet. Returning a
  // spinner once a profile exists UNMOUNTS the page behind it, and Chrome
  // refreshes the token every time the tab regains focus -- which would
  // throw away the open employee, the date range, and any unsaved edits in
  // the attendance grid.
  if ((loading || profileLoading) && !profile) {
    return <Spinner label="Checking your session…" />
  }

  // One way to arrive here owing a password now that the links are gone:
  // a super admin set a temporary one, and the account stays flagged
  // until the person chooses their own. Checked before the session test,
  // and here rather than on a catch-all route, because "/" matches the
  // dashboard and a catch-all would never see it.
  if (mustSetPassword) {
    return <Navigate to="/reset-password" replace />
  }

  /* No session YET is not the same as no session.

     Reading the stored token can need a network refresh, and until that
     comes back there is nothing to show -- but there may well be a
     session arriving. Leaving for the portal at this point is what sent
     people home when they refreshed the page, and what made opening the
     tracker take two goes.

     So wait for the question to be answered before answering it. */
  if (!session && !sessionResolved) {
    return <Spinner label="Checking your session…" />
  }

  if (!session) {
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  if (profileError) {
    return (
      <Shell>
        <Alert tone="error" title="Could not load your profile">
          {profileError}
        </Alert>
      </Shell>
    )
  }

  // Signed in to Supabase but with no matching employees row.
  if (!profile) {
    return (
      <Shell>
        <Alert tone="warning" title="Your account is not linked to an employee record">
          You signed in successfully, but no employee in the system carries this email address.
          Ask an administrator to add you under <strong>Employees</strong> using the same address,
          then sign in again.
        </Alert>
        <div className="mt-4">
          <Button variant="secondary" onClick={signOut}>
            Sign out
          </Button>
        </div>
      </Shell>
    )
  }

  if (role === 'no_access' || profile.is_active === false) {
    return (
      <Shell>
        <Alert tone="error" title="Access denied">
          Your account does not have permission to use this application. Contact HR if you believe
          this is a mistake.
        </Alert>
        <div className="mt-4">
          <Button variant="secondary" onClick={signOut}>
            Sign out
          </Button>
        </div>
      </Shell>
    )
  }

  /* The tracker is a page in Settings > Page access. Settings itself
     (requireSuperAdmin) is not: it stays open to super admins, so the
     page that sets this can never be closed to the people who set it.
     Waited for only the first time in a tab; after that the copy kept
     in the tab answers at once. */
  if (!requireSuperAdmin && role !== 'super_admin') {
    if (access === undefined) return <Spinner label="Checking your access…" />
    /* Opened from the Employee Report tile (?only=report), the tile's
       own row in Page access decides; otherwise the tracker's. */
    const pageKey = ONLY === 'report' ? 'employee-report' : 'attendance-tracker'
    const pageName = ONLY === 'report' ? 'The Monthly Report' : 'The Attendance Tracker'
    // Page access is kept per named role: a role made in Settings, else the base.
    if (canOpenPage(access, pageKey, profile?.custom_role || role) === false) {
      return (
        <Shell>
          <Alert tone="error" title="Not open to your role">
            {pageName} is not open to your role. A super admin can change this in
            Settings, under Page access.
          </Alert>
          <div className="mt-4">
            <Button variant="secondary" href="../">
              Back to the portal
            </Button>
          </div>
        </Shell>
      )
    }
  }

  if (requireSuperAdmin && role !== 'super_admin') {
    return (
      <Shell>
        <Alert tone="warning" title="Super administrators only">
          This page changes company-wide reference data that every report depends on.
        </Alert>
      </Shell>
    )
  }

  if (requireAdmin && role !== 'admin' && role !== 'super_admin') {
    return (
      <Shell>
        <Alert tone="warning" title="Administrators only">
          This page edits company-wide data. Your role is read-only.
        </Alert>
      </Shell>
    )
  }

  return children
}

function Shell({ children }) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-16">
      <Card className="p-6">{children}</Card>
    </div>
  )
}

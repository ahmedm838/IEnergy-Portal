import { useEffect, useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { ONLY } from '../lib/only'
import { Badge, Button, cx } from './ui'
import { pageName, usePageAccess } from '../lib/pageAccess'
import { useRoles } from '../lib/roles'
import ThemeToggle from './ThemeToggle'
import Logo from './Logo'
import IdleTimeout from './IdleTimeout'
import UpdateBanner from './UpdateBanner'

/* The portal is the document above this one. Relative, for the same
   reason the Vite base is: so it holds wherever this is published. */
const PORTAL = '../'

const NAV = [
  { to: '/attendance', label: 'Attendance', adminOnly: true },
  { to: '/employee-report', label: 'Employee report' },
  /* The path stays /monthly-report though the page is called Period
     report now. It is in people's bookmarks and in links that have
     already been sent; renaming it would break those to no end, and
     the address is not what anybody reads. */
  { to: '/monthly-report', label: 'Period report', adminOnly: true },
  { to: '/hours-report', label: 'Hours report', adminOnly: true },
  { to: '/adjustments', label: 'Variables', adminOnly: true },
  /* Called Days, not Holidays: the type is chosen per day, so this
     declares a Paid Day or an Overtime Day for everybody just as
     readily as a public holiday. The path stays /holidays. */
  { to: '/holidays', label: 'Days', adminOnly: true },
  { to: '/employees', label: 'Employees', adminOnly: true },
]

/* Settings is deliberately absent from the list above. It is a super
   admin's job, not a daily one, so it has its own tile on the portal
   and opens here on its own: the tracker's shell with a single button
   in the nav. */
const SETTINGS_NAV = [{ to: '/settings', label: 'Settings' }]

export default function Layout() {
  const { profile, isAdmin, isSuperAdmin, signOut } = useAuth()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)

  const items =
    ONLY === 'report'
      ? [{ to: '/employee-report', label: 'Monthly report' }]
      : ONLY === 'settings'
        ? SETTINGS_NAV
        : NAV.filter((item) => !item.adminOnly || isAdmin)

  /* Opened as Settings, it says Settings. The tile that got you here
     said so, and these settings are the site's rather than this app's,
     so carrying the tracker's name over would misdescribe the page. */
  // The page's name as set in Settings > Page access, else its own.
  const access = usePageAccess(!!profile)
  const { roles } = useRoles()
  const wordmark = ONLY === 'settings' ? pageName(access, 'settings', 'Settings')
    : ONLY === 'report' ? pageName(access, 'employee-report', 'Monthly Report')
    : pageName(access, 'attendance-tracker', 'Attendance Tracker')
  useEffect(() => { document.title = wordmark }, [wordmark])
  const roleKey = profile?.custom_role || profile?.role
  const roleLabel = isSuperAdmin ? 'Super admin'
    : (roles || []).find((r) => r.key === roleKey)?.name
      || (isAdmin ? 'Admin' : profile?.role === 'finance' ? 'Finance' : 'User')

  /* There is one session for the whole site, so signing out here signs
     you out of the portal and the Employee Database too. The landing
     place is the portal's sign-in, which is the only one there is. */
  async function handleSignOut() {
    await signOut()
    window.location.replace(PORTAL)
  }

  return (
    <div className="flex min-h-full flex-col">
      <IdleTimeout />
      <header className="no-print sticky top-0 z-30 border-b border-line bg-panel/90 backdrop-blur">
        {/* On a phone the bar has to fit across the screen: one row wider
            than the phone makes the whole page that wide, and iPhone users
            had to pinch out to see it. Below sm the wordmark goes (the logo
            stays), the gaps shrink and nothing wraps. */}
        <div className="flex w-full items-center gap-2 px-3 py-3 sm:gap-4 sm:px-5">
          <div className="flex shrink-0 items-center gap-2.5">
            <Logo className="h-7 sm:h-8" />
            <span className="hidden whitespace-nowrap text-sm font-semibold text-ink sm:inline">{wordmark}</span>
          </div>

          {/* Tighter than it was: seven tabs now, and on a laptop the
              last of them was dropping off the end. The gap is gone and
              the padding halved, which buys about 90px across the row
              without the tabs touching each other. From xl (1280px) only:
              between 1024 and 1280 the tabs pushed Sign out off the edge,
              so tablets use the menu button instead. */}
          <nav className="hidden flex-1 items-center xl:flex">
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cx(
                    'whitespace-nowrap rounded-lg px-2 py-1.5 text-sm font-medium transition',
                    isActive
                      ? 'bg-brand-50 text-brand-700'
                      : 'text-ink-2 hover:bg-hover hover:text-ink',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium text-ink">{profile?.name}</p>
            </div>
            <span className="hidden min-[400px]:inline-flex">
              <Badge tone={isSuperAdmin ? 'green' : isAdmin ? 'blue' : 'slate'}>
                {roleLabel}
              </Badge>
            </span>
            <ThemeToggle />
            {/* Back to the portal with the session intact -- the other
                button is the one that ends it.

                A real link, so it opens in a new tab like anything else
                that goes somewhere. It called location.assign() before:
                the same destination, with none of that on offer. */}
            <Button variant="secondary" size="sm" href={PORTAL}>
              Main page
            </Button>
            <Button variant="secondary" size="sm" onClick={handleSignOut}>
              Sign out
            </Button>
            <button
              hidden={items.length === 0}
              className="rounded-lg p-2 text-ink-2 hover:bg-hover xl:hidden"
              onClick={() => setMenuOpen((open) => !open)}
              aria-label="Toggle navigation"
              aria-expanded={menuOpen}
            >
              <span className="block h-0.5 w-5 bg-current" />
              <span className="mt-1 block h-0.5 w-5 bg-current" />
              <span className="mt-1 block h-0.5 w-5 bg-current" />
            </button>
          </div>
        </div>

        {menuOpen && (
          <nav className="grid gap-1 border-t border-line px-4 py-3 xl:hidden">
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setMenuOpen(false)}
                className={({ isActive }) =>
                  cx(
                    'rounded-lg px-3 py-2 text-sm font-medium',
                    isActive ? 'bg-brand-50 text-brand-700' : 'text-ink-2 hover:bg-hover',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        )}
      </header>

      <main className="print-full w-full min-w-0 flex-1 px-3 py-6 sm:px-5">
        <UpdateBanner />
        <Outlet />
      </main>

      <footer className="no-print border-t border-line px-4 py-4 text-center text-xs text-ink-4">
        © 2027 IEnergy Meters Manufacturing. Internal use only.
      </footer>
    </div>
  )
}

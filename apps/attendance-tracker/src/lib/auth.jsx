import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { supabase, isConfigured } from './supabase'
import { clearLookupsCache } from './useLookups'

const AuthContext = createContext(null)

/**
 * Turn the credentials from an email link into a session.
 *
 * Any session already in this browser is discarded first. An admin who
 * sends a colleague a reset link and then opens it is otherwise left
 * signed in as themselves, on a screen offering to change "their"
 * password -- which would change the admin's own. Starting from no
 * session means a link that fails to redeem lands on sign-in rather than
 * inside the wrong account.
 */
/**
 * Remove any stored Supabase session.
 *
 * signOut() alone is not enough: it does its own work through the stored
 * session, so when that session is stale or malformed it can fail and leave
 * the entry behind. Deleting the key directly is unconditional, and the
 * whole point here is that the previous user's session must not survive
 * into someone else's password link.
 */
function purgeStoredSession() {
  try {
    const keys = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key && /^sb-.*-auth-token$/.test(key)) keys.push(key)
    }
    keys.forEach((key) => localStorage.removeItem(key))
    // The page access read for this person goes with their session.
    sessionStorage.removeItem('ienergy_page_access_v1')
    localStorage.removeItem('ienergy_page_access_v1:shared')
    localStorage.removeItem('ienergy_portal_profile_v1:shared')
  } catch {
    // Storage can be unavailable in private mode; signOut below still runs.
  }
}

/* There is no link to redeem any more.

   Recovery and invite links are gone: a password is set by a super
   admin in Settings, handed over in person, and the account is flagged
   to make the person choose their own on first sign-in. Nothing arrives
   by email, so nothing needs catching out of the URL.

   What that removes is a standing risk. A recovery link is a password
   reset for whoever holds it, it travels by email, and it works in any
   browser -- which is why the code that read one had to be so careful
   about reading it before the router could destroy it. None of that
   has to be got right if the links do not exist. */

/**
 * Usernames are the part of an email before the "@", so someone can sign in
 * as either "ahmed.moustafa" or "ahmed.moustafa@ienergyegypt.com".
 *
 * The domain is read from the database through a function the anon role may
 * call, because this has to work before anyone is authenticated. It is
 * cached for the page's lifetime and falls back to passing the input
 * through untouched, so a misconfigured domain degrades to email-only
 * sign-in rather than locking everyone out.
 */
let domainPromise = null

// Shared with the portal's sign-in (auth.js), which keeps it on the device.
const EMAIL_DOMAIN_KEY = 'ienergy_email_domain_v1'

function defaultEmailDomain() {
  if (!domainPromise) {
    let stored = ''
    try { stored = localStorage.getItem(EMAIL_DOMAIN_KEY) || '' } catch { /* no storage */ }
    domainPromise = stored
      ? Promise.resolve(stored)
      : supabase
        .rpc('default_email_domain')
        .then(({ data, error }) => {
          const domain = error ? '' : (data ?? '')
          if (domain) { try { localStorage.setItem(EMAIL_DOMAIN_KEY, domain) } catch { /* ignore */ } }
          return domain
        })
        .catch(() => '')
  }
  return domainPromise
}

export async function resolveEmail(identifier) {
  const input = (identifier ?? '').trim()
  if (!input || input.includes('@')) return input
  const domain = await defaultEmailDomain()
  return domain ? `${input}@${domain}` : input
}

/**
 * Holds the Supabase session plus the matching `employees` row, which is
 * where role, department and the Y/N payroll switches live.
 *
 * The profile is advisory: it drives what the UI offers. Authorisation is
 * enforced by RLS in Postgres, so a user who tampers with client state
 * still cannot read or write anything their policies forbid.
 */
/* The profile, remembered for the tab.

   Arriving from the portal, the session is already established and this
   app would still blank the screen behind "Checking your session…" while
   it asked the database who you are -- a question it answered a moment
   ago on the page you came from.

   So the answer is kept for the tab and used to draw the first frame,
   while the real check runs behind it. The cache is a rendering
   shortcut, never a permission: row level security decides what the
   database returns, so a tampered cache buys a page whose queries fail.
   If the confirmed role differs from the cached one the app reloads,
   because it was built for the wrong person. */
const PROFILE_CACHE_KEY = 'ienergy_tracker_profile_v1'
// A copy shared by every tab, so a second tab is not a second sign-in
// check. Only believed for the account whose token is stored now.
const SHARED_PROFILE_KEY = 'ienergy_tracker_profile_shared_v1'
// How long a confirmed profile is trusted without asking again. The
// same window as the portal's (auth.js), and the session check below.
const PROFILE_FRESH_MS = 9 * 60 * 1000

/* The signed-in auth user's id, read from the stored token. */
function storedUserId() {
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (!key || !/^sb-.*-auth-token$/.test(key)) continue
      return JSON.parse(localStorage.getItem(key))?.user?.id ?? null
    }
  } catch { /* unreadable */ }
  return null
}

function readCachedProfile() {
  try {
    let raw = sessionStorage.getItem(PROFILE_CACHE_KEY)
    if (!raw) {
      const shared = JSON.parse(localStorage.getItem(SHARED_PROFILE_KEY))
      const uid = storedUserId()
      if (shared && shared._uid && shared._uid === uid) raw = JSON.stringify(shared)
    }
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && parsed.id ? parsed : null
  } catch {
    return null
  }
}

function writeCachedProfile(value, uid) {
  try {
    if (value) {
      const stamped = { ...value, _uid: uid ?? value._uid ?? null, _at: Date.now() }
      sessionStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(stamped))
      localStorage.setItem(SHARED_PROFILE_KEY, JSON.stringify(stamped))
    } else {
      sessionStorage.removeItem(PROFILE_CACHE_KEY)
      localStorage.removeItem(SHARED_PROFILE_KEY)
    }
  } catch {
    // Private mode: the app still works, it just asks every time.
  }
}

/* A profile this tab, or another, confirmed with the server a few
   minutes ago for this same account: used instead of asking again. */
function freshCachedProfile(uid) {
  const cached = readCachedProfile()
  if (!cached || !uid || cached._uid !== uid) return null
  return Date.now() - Number(cached._at || 0) < PROFILE_FRESH_MS ? cached : null
}

/* Is there a stored token that has not expired? Read straight out of
   localStorage, with no client and no await, so the first render can use
   it. supabase-js keeps it under sb-<project ref>-auth-token. */
function storedSessionLooksValid() {
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (!key || !/^sb-.*-auth-token$/.test(key)) continue
      const parsed = JSON.parse(localStorage.getItem(key))
      const expiresAt = Number(parsed?.expires_at)
      if (!Number.isFinite(expiresAt)) return true
      return expiresAt * 1000 > Date.now()
    }
  } catch {
    // Unreadable storage: fall back to asking the server.
  }
  return false
}


export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)

  /* Whether the question "is anyone signed in?" has been answered.

     It used to be loading that held the page while we found out. Then
     loading began starting false whenever a cached profile existed, to
     skip the spinner -- which also removed the only thing stopping a
     page whose session had not arrived yet from deciding nobody was
     signed in and leaving for the portal. On a refresh, every time.

     This says only that, and nothing else turns it off. */
  const [sessionResolved, setSessionResolved] = useState(false)
  // Seeded from the tab cache, so arriving from the portal draws the
  // page immediately instead of blanking it to ask who you are again.
  const [profile, setProfile] = useState(readCachedProfile)
  // Not loading when a cached profile and an unexpired token are both
  // present: there is something true enough to draw while the real
  // check runs behind it.
  const [loading, setLoading] = useState(() => !(readCachedProfile() && storedSessionLooksValid()))
  const [profileError, setProfileError] = useState(null)
  // Distinguishes "the profile has not arrived yet" from "this account has
  // no employee record". Without it the gap between setting the session and
  // the deferred fetch returning renders the not-linked warning for a frame.
  const [profileLoading, setProfileLoading] = useState(false)
  // Which user the loaded profile belongs to, so a token refresh for the
  // same person does not re-query and churn the context for no reason.
  const loadedForUser = useRef(null)
  // Starts true when this load came from a recovery or invite link, and is
  // cleared once the password is set. A module constant cannot be used
  // directly: it would still be true after saving and bounce the user
  // straight back to the password screen.

  // The profile request in flight, so the session read and the auth
  // event that both fire on arrival make one request between them.
  const inFlight = useRef(null)

  const loadProfile = useCallback(async (activeSession, { force = false } = {}) => {
    if (!activeSession?.user) {
      setProfile(null)
      writeCachedProfile(null)
      setProfileLoading(false)
      loadedForUser.current = null
      return
    }
    const uid = activeSession.user.id
    /* Confirmed a few minutes ago, here or in another tab: no request.
       The session check below still asks the server every few minutes,
       and row level security guards every query regardless. */
    const fresh = !force && freshCachedProfile(uid)
    if (fresh) {
      setProfileError(null)
      setProfile(fresh)
      loadedForUser.current = uid
      setProfileLoading(false)
      return
    }
    if (!force && inFlight.current?.uid === uid) return inFlight.current.promise
    const promise = fetchProfile(activeSession)
    inFlight.current = { uid, promise }
    try { return await promise } finally { if (inFlight.current?.promise === promise) inFlight.current = null }
  }, [])

  const fetchProfile = async (activeSession) => {
    setProfileLoading(true)
    try {
      const { data, error } = await supabase
      .from('employees')
      .select(
        `id, code, name, title, email, username, role, custom_role, is_active,
         site_id, department_id,
         has_meal, has_allowance, has_overtime, has_incentive, has_deductions,
         annual_leave_balance, unplanned_leave_balance,
         sites ( id, name ),
         departments ( id, name, sectors ( id, name ) )`,
      )
      .eq('auth_user_id', activeSession.user.id)
      .maybeSingle()

      if (error) {
        setProfileError(error.message)
        setProfile(null)
        writeCachedProfile(null)
        return
      }
      const drawnWith = readCachedProfile()
      setProfileError(null)
      setProfile(data)
      writeCachedProfile(data, activeSession.user.id)
      
      /* The page may already have been drawn from the cache. If the
         confirmed role is not the cached one -- somebody changed it, or
         this is a different person now -- what is on screen was built
         for the wrong role. Start again rather than patch it. */
      if (drawnWith && drawnWith.id === data.id && drawnWith.role !== data.role) {
        window.location.reload()
        return
      }
      loadedForUser.current = activeSession.user.id
    } catch (err) {
      // A rejected fetch (offline, DNS, blocked request) would otherwise
      // propagate and skip the code that clears the loading flag.
      setProfileError(err?.message ?? 'Could not load your profile.')
      setProfile(null)
      writeCachedProfile(null)
    } finally {
      setProfileLoading(false)
    }
  }

  useEffect(() => {
    if (!isConfigured) {
      setLoading(false)
      return
    }

    let cancelled = false

    const finish = () => {
      if (!cancelled) setLoading(false)
      if (!cancelled) setSessionResolved(true)
    }

      /* Just getSession, and deliberately nothing more.

         This used to call refreshSession() explicitly whenever storage
         held a token that getSession had not returned yet. It worked,
         and it signed people out: refresh tokens are single use and
         rotate, so asking for a new one invalidates the one still held
         by the portal's client and by any other tab. The next client to
         use the old one is told "Invalid Refresh Token: Already Used",
         and supabase-js responds by clearing the session -- for every
         page, because there is only one token. The symptom was an admin
         being thrown to the sign-in page on arriving at the main page,
         most often for whoever spent the longest in this app and so
         crossed a token rotation most often.

         getSession already refreshes internally when the access token
         has expired, and it does it behind supabase-js's cross-tab
         lock, which is the thing that stops two clients racing for the
         same token. Calling refreshSession ourselves stepped around
         that lock.

         What actually fixed the "two clicks to open" bounce was not the
         refresh but sessionResolved below: the gate now waits for this
         to finish instead of reading a not-yet-populated session as
         signed out. So the refresh is gone and the fix stays. */
      supabase.auth.getSession()
        .then((res) => res.data.session)
        .then((activeSession) => {
          if (cancelled) return undefined
          setSession(activeSession)
          return loadProfile(activeSession)
        })
        .catch((err) => {
          if (!cancelled) setProfileError(err?.message ?? 'Could not read your session.')
        })
        .finally(finish)

    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (cancelled) return
      setSession(nextSession)

      // A token refresh for the same signed-in user needs no new profile.
      // Chrome fires one every time the tab regains focus, and refetching
      // churns the context on each one for no gain.
      if (nextSession?.user && nextSession.user.id === loadedForUser.current) {
        return
      }

      // Set before deferring, not inside the timeout: otherwise there is
      // still a frame with a session and no profile, which is the whole bug.
      if (nextSession?.user) setProfileLoading(true)

      // Deliberately not awaited. supabase-js holds an internal auth lock for
      // the duration of this callback, and any Supabase query made inside it
      // waits on that same lock -- a deadlock that leaves the app stuck on
      // "Checking your session…" forever on any visit that already has a
      // stored session. Deferring to a macrotask runs the fetch after the
      // lock is released.
      setTimeout(() => {
        if (cancelled) return
        loadProfile(nextSession).finally(finish)
      }, 0)
    })

    // Last resort: never strand someone on a spinner. If auth has not settled
    // by now, render the UI and let the normal error paths explain themselves.
    const watchdog = setTimeout(finish, 8000)

    /* Being signed out from somewhere else.

       Signing in on another device revokes this session on the server,
       which stops it refreshing -- but an access token stays valid until
       it expires, so without asking, this app would carry on working for
       up to an hour after someone else took the account over. The portal
       asks on its own pages; a device with only the tracker open has
       nothing else to ask for it.

       Only 401 and 403 count. Those are the server saying the session is
       gone. A dropped request or a 5xx says nothing about whether anybody
       is signed in, and acting on one would throw an admin out of a
       half-entered month over a flaky minute of wifi.

       The time of the last check is shared with the portal through the
       same key it uses, so the whole browser makes one request a minute
       however many tabs are open. */
    /* Nine minutes, the same as the portal's auth.js. The two share the
       key below, so the shorter of them set the pace for the whole
       browser: while this app was open anywhere, every portal tab was
       asking once a minute too. Nine stays under the ten-minute idle
       sign-out, which is the bound that matters (see auth.js). */
    const SESSION_CHECK_MS = 9 * 60 * 1000
    const CHECK_KEY = "ienergy-session-checked"

    const claimCheck = () => {
      try {
        const last = Number(localStorage.getItem(CHECK_KEY)) || 0
        if (Date.now() - last < SESSION_CHECK_MS) return false
        localStorage.setItem(CHECK_KEY, String(Date.now()))
        return true
      } catch {
        return true
      }
    }

    const checkSessionStillValid = async () => {
      if (cancelled || document.hidden) return
      if (!storedSessionLooksValid()) return
      if (!claimCheck()) return
      try {
        const { error } = await supabase.auth.getUser()
        if (!error) return
        if (error.status !== 401 && error.status !== 403) return
      } catch {
        return
      }
      if (cancelled) return
      // Local only: the server has already dropped this session, and a
      // global sign-out here would be a second revocation aimed at
      // whoever legitimately holds the account now.
      await supabase.auth.signOut({ scope: "local" }).catch(() => {})
    }

    const heartbeat = setInterval(checkSessionStillValid, SESSION_CHECK_MS)
    const onVisible = () => { if (!document.hidden) checkSessionStillValid() }
    document.addEventListener("visibilitychange", onVisible)

    return () => {
      cancelled = true
      clearTimeout(watchdog)
      clearInterval(heartbeat)
      document.removeEventListener("visibilitychange", onVisible)
      sub.subscription.unsubscribe()
    }
  }, [loadProfile])

  const value = useMemo(() => {
    const role = profile?.role ?? (session ? 'no_access' : null)
    return {
      session,
      user: session?.user ?? null,
      profile,
      profileError,
      loading,
      role,
      // Super admins are admins with extra rights, so every existing
      // admin-gated screen keeps working for them unchanged.
      // Set when an account was invited and has not chosen a password yet.
      sessionResolved,
      mustSetPassword: session?.user?.user_metadata?.must_set_password === true,
      profileLoading,
      isSuperAdmin: role === 'super_admin',
      isAdmin: role === 'admin' || role === 'super_admin',
      canRead: role === 'admin' || role === 'super_admin' || role === 'user' || role === 'finance',
      refreshProfile: () => loadProfile(session, { force: true }),
      signIn: async (identifier, password) =>
        supabase.auth.signInWithPassword({
          email: await resolveEmail(identifier),
          password,
        }),
      /**
       * Sign out, and mean it.
       *
       * The old version returned supabase.auth.signOut() and trusted it.
       * That call revokes the session on the server, and when the server
       * refuses -- an expired or already-rotated refresh token answers
       * 403 session_not_found, which is exactly the state someone is in
       * after sitting idle -- it reports the error and leaves the stored
       * token where it is. No SIGNED_OUT event follows, so the context
       * keeps its session and the next page load restores it from
       * storage. The button appeared to do nothing.
       *
       * So: ask the server to revoke, but never depend on the answer.
       * What actually keeps someone signed in is the entry in
       * localStorage, and that is removed either way.
       */
      signOut: async () => {
        // Reference data is cached at module scope for the session. Two
        // people signing in from the same browser must not inherit each
        // other's, even though RLS would have filtered it the same way.
        clearLookupsCache()

        try {
          const { error } = await supabase.auth.signOut()
          if (error) throw error
        } catch {
          // Server unreachable, or it does not recognise the session any
          // more. Either way this browser is done with it.
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
        }
        purgeStoredSession()

        // onAuthStateChange is what normally clears these, and it does not
        // fire when the call above failed. Clearing them here means the UI
        // leaves immediately instead of waiting for an event that may
        // never come.
        loadedForUser.current = null
        setSession(null)
        setProfile(null)
        writeCachedProfile(null)
        setProfileError(null)
        setProfileLoading(false)
      },
    }
  }, [session, sessionResolved, profile, profileError, profileLoading, loading, loadProfile])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}

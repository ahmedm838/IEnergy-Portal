/* IEnergy Portal sign-in.
   - One account, the same one as the Attendance Tracker, and one session
     for everything on this site. Signing in here signs you into the
     tracker and the Employee Database too: same origin, same stored
     token, so no page asks a second time.
   - What you may see comes from your role on your own employee record,
     which only a super admin can change, in the tracker's Settings page.
   - Fifteen minutes without activity ends the session, everywhere. One
     session, one rule, and signing out of any page signs you out of all
     of them because there is only one session to end.

   What this replaced: two usernames and two passwords written in this
   file, which anybody could read by opening it. Everything below still
   runs in the browser and can still be read -- the difference is that it
   no longer holds the secret. The database decides what each account can
   do, and refuses the rest whatever this page believes. */
(function () {
  'use strict';

  const SUPABASE_URL = 'https://ednaedkurjsgvjrvayys.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVkbmFlZGt1cmpzZ3ZqcnZheXlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE5ODIzNzYsImV4cCI6MjEwNzU1ODM3Nn0.VvBg4YtwZsjmgmTxbf3vin3Oq_WyNTeioz6m-FRQLzA';

  // Applied here and in the tracker, so one session cannot outlive the
  // other half of itself.
  const IDLE_MS = 10 * 60 * 1000;

  /* Four roles in the database, two answers here. A super admin and an
     admin see the same portal; the difference between them is what the
     tracker's Settings page lets them do. no_access means no portal. */
  const PORTAL_ROLE = {
    super_admin: 'admin',
    admin: 'admin',
    user: 'user',
    // Finance is a user with Bank forms on top: the same portal, and
    // Settings > Page access decides the extra page.
    finance: 'user',
    no_access: null,
  };

  const LEGACY_KEYS_TO_CLEAR = [
    'ienergy_portal_session_expiry_v2',
    'ienergy_portal_role_v2',
    'ienergy_portal_user_v2',
    'ienergy_portal_session_expiry_v1',
    'ienergy_home_authed_v1',
    'salary_query_authed_v1',
    'employee_db_authed_v1',
  ];

  function $(id) { return document.getElementById(id); }

  /* The old gate's leftovers. Harmless, but they are what "signed in"
     used to mean, and leaving them invites something to believe them. */
  function clearLegacy() {
    for (const k of LEGACY_KEYS_TO_CLEAR) {
      try { sessionStorage.removeItem(k); } catch (_) {}
      try { localStorage.removeItem(k); } catch (_) {}
    }
  }

  /* The client is fetched once, on first use. A page that never asks
     about the session never pays for it. */
  /* Deciding instantly, then confirming.

     The old order showed the sign-in panel first and asked the server
     afterwards, so every page load flashed a login screen at somebody
     who was already signed in -- for as long as it took to fetch the
     Supabase client from a CDN and make two API calls.

     Two things fix it. The token is in localStorage, so whether a
     session exists can be answered synchronously, before any network.
     And the profile behind it barely changes, so it is cached for the
     tab: a second page can draw itself immediately and check afterwards.

     The cache is a rendering shortcut, never a permission. Row level
     security decides what the database returns, so a tampered cache
     buys a tile that does not work. */
  const SESSION_KEY = 'sb-ednaedkurjsgvjrvayys-auth-token';
  const PROFILE_KEY = 'ienergy_portal_profile_v1';

  /* Is there a stored token that has not expired? No network, no client,
     no await -- it has to answer before the first paint to be useful. */
  function storedSessionLooksValid() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      const expiresAt = Number(parsed && parsed.expires_at);
      // No expiry recorded: let the server be the judge rather than
      // throwing away a session that may well be good.
      if (!Number.isFinite(expiresAt)) return true;
      return expiresAt * 1000 > Date.now();
    } catch (_) {
      return false;
    }
  }

  /* Shared between tabs.

     Both copies used to live in sessionStorage, which is one tab's
     alone: every tile opened in a new tab -- and the Form Designer
     always opens one -- started cold and asked the server again who was
     signed in, which employee that was, and the three Page access
     tables. Five requests, each with its CORS preflight, for answers the
     tab beside it had a minute ago.

     So a copy is also kept in localStorage, stamped with the auth user
     it belongs to, and a tab with nothing of its own adopts it -- but
     only while the stored token is that same user's. Signing out removes
     the token, so a copy can never outlive the session it came from or
     be read by the next person to sign in. */
  function storedUserId() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SESSION_KEY));
      return (parsed && parsed.user && parsed.user.id) || null;
    } catch (_) { return null; }
  }

  function readShared(key) {
    try {
      const own = sessionStorage.getItem(key);
      if (own) return JSON.parse(own);
      const shared = JSON.parse(localStorage.getItem(key + ':shared'));
      const uid = storedUserId();
      if (!shared || !uid || shared.uid !== uid) return null;
      sessionStorage.setItem(key, JSON.stringify(shared.value));
      return shared.value;
    } catch (_) { return null; }
  }

  function writeShared(key, value) {
    try {
      if (value == null) {
        sessionStorage.removeItem(key);
        localStorage.removeItem(key + ':shared');
        return;
      }
      sessionStorage.setItem(key, JSON.stringify(value));
      const uid = storedUserId();
      if (uid) localStorage.setItem(key + ':shared', JSON.stringify({ uid, value }));
    } catch (_) { /* private mode; the page still works, just slower */ }
  }

  function cachedProfile() {
    return readShared(PROFILE_KEY);
  }

  function rememberProfile(who) {
    writeShared(PROFILE_KEY, who ? { ...who, confirmedAt: Date.now() } : null);
  }

  /* Where this file lives, read while it is being executed, which is
     the only moment document.currentScript is set. Everything this
     script loads for itself hangs off here rather than off the page's
     own URL, which differs on every subfolder. */
  const SCRIPT_BASE = (function () {
    const self = document.currentScript && document.currentScript.src;
    return self ? self.replace(/[^/]*$/, '') : './';
  })();

  let clientPromise = null;
  function getClient() {
    if (!clientPromise) {
      /* Bundled and served from this origin rather than fetched from
         jsdelivr. The CDN copy arrived as seven requests in two
         waterfall stages -- an entry module that then named six more --
         and none of it could start until this file had loaded, so it
         landed around 2.6s into the page and finished near 3.5s. One
         same-origin file is 27 KB gzipped against roughly 41 KB over
         those seven, and costs no second DNS lookup or TLS handshake.

         The version is in the filename, so a new one is a new URL and
         the old can be cached forever. Rebuild it with:
           esbuild entry.js --bundle --format=esm --minify \
             --target=es2020 --outfile=vendor/supabase-js-<version>.js
         where entry.js is: export { createClient } from '@supabase/supabase-js'
      */
      clientPromise = import(SCRIPT_BASE + 'vendor/supabase-js-2.45.4.js')
        .then(({ createClient }) =>
          createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
          }));
    }
    return clientPromise;
  }

  /* Which pages each role may open: Settings > Page access, kept in the
     page_access table. A super admin opens every page and no_access
     none; for the others the table decides, and where it says nothing --
     not read yet, not reachable, a page it does not list -- the page's
     own rule (allowedRoles) still holds, so a failed read can neither
     lock anybody out nor let anybody in that the page would refuse.

     Read once and shared by every tab for ten minutes: a change in
     Settings reaches every page within that time, at once in the tab
     where it was made, or on the next sign-in. It was two minutes, which
     made these three small tables the most repeated reads on the site
     for something a super admin changes a few times a year. What a page
     can read is still row level security's call. */
  const PAGE_ACCESS_KEY = 'ienergy_page_access_v1';
  const PAGE_ACCESS_FRESH_MS = 10 * 60 * 1000;
  let pageAccess = null; // { map: { page: { user: bool, admin: bool } }, at }

  (function readPageAccessCache() {
    const raw = readShared(PAGE_ACCESS_KEY);
    if (raw && raw.map && raw.at) pageAccess = raw;
  })();

  /* Fresh, and carrying the main page's tile order (page_order) -- a
     copy saved by a page that reads only the access table is read again
     when the order is wanted. */
  function pageAccessFresh() {
    return !!pageAccess && !!pageAccess.order && Date.now() - pageAccess.at < PAGE_ACCESS_FRESH_MS;
  }

  async function loadPageAccess(force) {
    if (!force && pageAccessFresh()) return pageAccess;
    try {
      const supabase = await getClient();
      /* One request (portal_page_access) instead of three table reads,
         each of which also cost the browser a CORS pre-check. Same rows,
         same row level security. */
      const res = await supabase.rpc('portal_page_access');
      if (res.error) throw res.error;
      const all = res.data || {};
      const access = { data: all.access || [] };
      const ordered = { data: all.order || [] };
      const roleRows = { data: all.roles || [] };
      const map = {};
      for (const row of access.data || []) {
        if (!map[row.page]) map[row.page] = {};
        map[row.page][row.role] = !!row.allowed;
      }
      // The tile order: page -> position. Empty when it cannot be read,
      // and the main page keeps its own order.
      const order = {};
      // Names a super admin gave pages in Settings > Page access.
      const names = {};
      for (const row of (ordered.error ? [] : ordered.data) || []) {
        order[row.page] = row.position;
        if (row.name && String(row.name).trim()) names[row.page] = String(row.name).trim();
      }
      // Role names from Settings > Roles: key -> name.
      const roleNames = {};
      for (const row of (roleRows.error ? [] : roleRows.data) || []) roleNames[row.key] = row.name;
      pageAccess = { map, order, names, roleNames, at: Date.now() };
      writeShared(PAGE_ACCESS_KEY, pageAccess);
    } catch (_) {
      /* Kept as it was, stale or not there: the pages' own rules stand in. */
    }
    return pageAccess;
  }

  /* The main page's tile order, page -> position, or null when unknown. */
  function pageOrder() {
    return (pageAccess && pageAccess.order) || null;
  }

  function forgetPageAccess() {
    pageAccess = null;
    writeShared(PAGE_ACCESS_KEY, null);
  }

  /* true or false when the table answers; null when it does not, and the
     page's own rule applies. trackerRole is the database role. */
  function canOpenPage(page, trackerRole) {
    if (!page) return null;
    if (trackerRole === 'super_admin') return true;
    if (!trackerRole || trackerRole === 'no_access') return false;
    /* Page access is kept per named role: a role made in Settings > Roles
       answers for the signed-in account, else its base role. */
    const key = (profile && profile.trackerRole === trackerRole && profile.roleKey) || trackerRole;
    const row = pageAccess && pageAccess.map && pageAccess.map[page];
    if (!row || typeof row[key] !== 'boolean') return null;
    return row[key];
  }

  /* A page's name as set in Settings > Page access, or null for its own. */
  function pageName(page) {
    return (page && pageAccess && pageAccess.names && pageAccess.names[page]) || null;
  }

  /* The signed-in account's role name, as Settings > Roles names it. */
  function roleName(who) {
    const p = who || profile;
    if (!p) return '';
    if (p.trackerRole === 'super_admin') return 'Super admin';
    if (p.trackerRole === 'no_access') return 'No access';
    const key = p.roleKey || p.trackerRole;
    return (pageAccess && pageAccess.roleNames && pageAccess.roleNames[key]) || null;
  }

  /* Put the page's set name where its own name shows: the browser tab and
     every heading that reads the same as the page's first heading. */
  function applyPageName(page) {
    const name = pageName(page);
    if (!name) return;
    const heads = Array.from(document.querySelectorAll('h1'));
    const first = heads.find((h) => h.dataset.ownName || h.textContent.trim());
    if (!first) return;
    const own = first.dataset.ownName || first.textContent.trim();
    heads.forEach((h) => {
      const text = h.dataset.ownName || h.textContent.trim();
      if (text === own) { h.dataset.ownName = own; h.textContent = name; }
    });
    if (!document.documentElement.dataset.ownTitle) document.documentElement.dataset.ownTitle = document.title;
    const t = document.documentElement.dataset.ownTitle;
    document.title = t.includes(own) ? t.replace(own, name) : name;
  }

  /* Small reference lists -- sectors, departments, levels -- kept for a
     quarter of an hour in this tab, the way HR Documents already kept
     them. They change when a super admin edits Settings, and the
     tracker's Settings page drops every copy (keys ienergy-lookups:) when
     it does. Only lists like these: never employee records, never
     payroll settings, which have to be the current ones. */
  const LOOKUP_MS = 15 * 60 * 1000;
  async function cachedLookup(key, load, ttl) {
    const full = 'ienergy-lookups:' + key;
    try {
      const hit = JSON.parse(sessionStorage.getItem(full));
      if (hit && Date.now() - hit.at < (ttl || LOOKUP_MS)) return hit.rows;
    } catch (_) { /* no storage: ask every time */ }
    const rows = await load();
    if (rows) {
      try { sessionStorage.setItem(full, JSON.stringify({ at: Date.now(), rows })); } catch (_) {}
    }
    return rows;
  }

  function forgetLookups() {
    try {
      Object.keys(sessionStorage).forEach((k) => {
        if (k.startsWith('ienergy-lookups:') || k.startsWith('ienergy-dash')) sessionStorage.removeItem(k);
      });
    } catch (_) {}
    try {
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith('ienergy-dash')) localStorage.removeItem(k);
      });
    } catch (_) {}
  }

  // Who is signed in, once we know. Null until then, and null is not the
  // same as "nobody" -- it also means "not asked yet".
  let profile = null;

  /* Three answers, not two.

     "The server says nobody is signed in" and "I could not ask the
     server" are different facts, and collapsing both into null is how a
     dropped request turned into a forced sign-out for somebody who was
     signed in the whole time. getUser() is a live GET /auth/v1/user on
     every page load, so every flaky second on a phone tether, every 5xx,
     every token rotating underneath us used to end the session.

     UNKNOWN means: ask again, and until then believe what we already
     knew. */
  const UNKNOWN = Symbol('profile unknown');

  async function loadProfile() {
    let supabase;
    try { supabase = await getClient(); } catch (_) { return UNKNOWN; }

    /* The stored session, not a live GET /auth/v1/user. The employee
       query below is sent with the same token, and the database checks
       it, so a dead token still fails there; the nine-minute check
       (checkSessionStillValid) still asks the auth server whether the
       session was ended elsewhere. That was one request on every
       profile check for an answer the next request gives anyway.
       getSession() refreshes an expired token by itself. */
    let user = null;
    try {
      const res = await supabase.auth.getSession();
      user = (res && res.data && res.data.session && res.data.session.user) || null;
      /* An error, or no user, while the token is still sitting in
         storage. supabase-js clears that token itself the moment it
         decides a session is dead, so a token that is still there means
         it has not decided that -- the request failed, not the session. */
      if (!user) {
        if (storedSessionLooksValid()) return UNKNOWN;
        profile = null;
        return null;
      }
    } catch (_) {
      return UNKNOWN;
    }

    const { data, error } = await supabase
      .from('employees')
      .select('id, code, name, title, role, custom_role')
      .eq('auth_user_id', user.id)
      .maybeSingle();

    // A failed query is not an answer about who she is; a successful one
    // that finds nobody is.
    if (error) return UNKNOWN;
    if (!data) { profile = null; return null; }

    profile = {
      id: data.id,
      code: data.code,
      name: data.name,
      title: data.title,
      email: user.email,
      trackerRole: data.role,
      // the role as Settings > Roles and Page access name it
      roleKey: data.custom_role || data.role,
      role: PORTAL_ROLE[data.role] ?? null,
    };
    rememberProfile(profile);
    return profile;
  }

  /* A username is the part before the @ on the company domain. Asking the
     database for that domain rather than assuming one means a wrong
     answer says so, instead of failing as "invalid credentials" and
     blaming the password. */
  const EMAIL_DOMAIN_KEY = 'ienergy_email_domain_v1';
  async function resolveEmail(identifier) {
    const value = String(identifier ?? '').trim();
    if (!value || value.includes('@')) return value;
    /* Remembered on this device: it is the company's mail domain and
       changes about never. A sign-in that fails with it is asked again
       (see login), in case it was changed in Settings. */
    let domain = '';
    try { domain = localStorage.getItem(EMAIL_DOMAIN_KEY) || ''; } catch (_) {}
    if (!domain) {
      const supabase = await getClient();
      const { data, error } = await supabase.rpc('default_email_domain');
      if (error || !data) throw new Error('Enter your full email address.');
      domain = String(data);
      try { localStorage.setItem(EMAIL_DOMAIN_KEY, domain); } catch (_) {}
    }
    return `${value}@${domain}`;
  }

  async function login(identifier, password) {
    clearLegacy();
    try {
      const supabase = await getClient();
      const email = await resolveEmail(identifier);
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password: String(password ?? ''),
      });
      if (error) {
        if (!String(identifier ?? '').includes('@')) {
          try { localStorage.removeItem(EMAIL_DOMAIN_KEY); } catch (_) {}
        }
        return {
          ok: false,
          message: error.message === 'Invalid login credentials'
            ? 'That username and password do not match an account.'
            : error.message,
        };
      }
      const who = await loadProfile();
      if (who === UNKNOWN) {
        // The password was right; we just could not read the record back.
        // Signing out here would blame the credentials for a bad network.
        return { ok: false, message: 'Signed in, but could not reach the server to check your access. Try again.' };
      }
      if (!who) {
        await logout();
        return {
          ok: false,
          message: 'That account signed in but is not linked to an employee record.',
        };
      }
      if (!who.role) {
        await logout();
        return {
          ok: false,
          message: 'Your account has no access. Ask a super admin to give you a role.',
        };
      }

      /* One account, one place at a time. Signing in here ends every
         session this account has open elsewhere -- another computer, a
         phone, a machine somebody walked away from.

         scope: 'others' leaves the session just created alone and
         revokes the rest, so this cannot sign you out of the sign-in you
         are in the middle of.

         Deliberately not fatal. The sign-in has already succeeded by
         this point, and refusing to let somebody in because the clean-up
         call failed would trade a small risk for a certain one. */
      try {
        await supabase.auth.signOut({ scope: 'others' });
      } catch (_) { /* they stay signed in; the heartbeat below still catches it */ }

      return { ok: true, role: who.role, user: who.name };
    } catch (err) {
      return { ok: false, message: err.message ?? String(err) };
    }
  }

  /* Ask the server to revoke, but never depend on it: what keeps somebody
     signed in is the stored token, so that goes whatever the server says. */
  async function logout() {
    profile = null;
    rememberProfile(null);
    forgetPageAccess();
    clearLegacy();
    forgetLookups();
    // The tracker's copy of the same profile (apps/attendance-tracker).
    try { localStorage.removeItem('ienergy_tracker_profile_shared_v1'); } catch (_) {}
    try {
      const supabase = await getClient();
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } catch (_) {
      try {
        const supabase = await getClient();
        await supabase.auth.signOut({ scope: 'local' });
      } catch (_) {}
    }
  }

  /* Being signed out from somewhere else.

     login() revokes the other sessions, which stops them refreshing.
     But an access token stays cryptographically valid until it expires,
     so without this the other device would carry on working for up to
     an hour. This asks the server, every seven minutes, whether the
     session is still there.

     Only 401 and 403 count. Those are the server saying this session is
     gone. A dropped request, a 5xx, a tunnel going down -- none of those
     say anything about whether somebody is signed in, and treating them
     as if they did is how an admin ends up thrown out mid-form. The same
     distinction loadProfile draws, for the same reason.

     One check per interval for the whole browser, not per tab: the time
     of the last check is shared, so ten open tabs still make one
     request. Hidden tabs skip it, since nobody is looking at them.

     WHY NINE MINUTES, not the one it started at. This timer is the only
     thing in the whole site that makes a request when nobody is doing
     anything, so at a minute it was the largest single source of
     requests against the Supabase quota: about 480 per person per day
     for an answer that is almost always "still signed in". At nine it is
     about 53 -- the same answer, a ninth of the asking.

     NINE IS THE CEILING, not a round number picked for looks. IDLE_MS at
     the top of this file is ten minutes, and this has to stay under it:
     a tab somebody is using must be checked at least once before the
     idle timer can sign it out, or nothing ever notices a revoked
     session on a live tab except the timer that was going to end it
     anyway. Raising this further means raising IDLE_MS first, and that
     is a different decision -- it is about unattended screens, not
     about requests.

     What it costs is how long a revoked session keeps working on the
     device it was revoked from: up to nine minutes rather than up to
     one. Three things bound that. The same check runs the moment a
     hidden tab is looked at again, so anybody actually using the other
     device is caught at once. The ten-minute idle timeout is untouched
     and still signs out an unattended tab. And the database decides
     what that session may read or write regardless, so what is being
     bounded here is a stale page, not an open door. */
  const SESSION_CHECK_MS = 9 * 60 * 1000;
  const CHECK_KEY = 'ienergy-session-checked';

  function claimCheck() {
    try {
      const last = Number(localStorage.getItem(CHECK_KEY)) || 0;
      if (Date.now() - last < SESSION_CHECK_MS) return false;
      localStorage.setItem(CHECK_KEY, String(Date.now()));
      return true;
    } catch (_) {
      return true;   // no shared storage: check per tab rather than never
    }
  }

  async function checkSessionStillValid() {
    if (document.hidden) return;
    if (!storedSessionLooksValid()) return;   // nothing to check
    if (!claimCheck()) return;
    try {
      const supabase = await getClient();
      const { error } = await supabase.auth.getUser();
      if (!error) return;
      if (error.status !== 401 && error.status !== 403) return;
    } catch (_) {
      return;
    }
    /* The server says this session is gone -- someone signed in as this
       account somewhere else. Clear what is left and go to the sign-in
       page, which is what the idle timer and the button both do. */
    profile = null;
    rememberProfile(null);
    try {
      const supabase = await getClient();
      await supabase.auth.signOut({ scope: 'local' });
    } catch (_) {}
    window.location.reload();
  }

  setInterval(checkSessionStillValid, SESSION_CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkSessionStillValid();
  });

  /* Signing out in one tab signs out the others.

     There is one session, so ending it anywhere ends it everywhere --
     but a tab already open does not find out on its own. It carries on
     showing a page the viewer is no longer entitled to until they click
     something, which on a shared machine is exactly the gap that
     matters.

     The browser fires a storage event in every OTHER tab of this origin
     when the token is written or removed, so each one reloads and meets
     the gate. The tab that did the signing out is not told, which is
     fine: it is already on its way to the sign-in page. */
  window.addEventListener('storage', function (event) {
    if (!event.key || !/^sb-.*-auth-token$/.test(event.key)) return;
    if (event.newValue) return;   // signed IN elsewhere; nothing to undo
    profile = null;
    window.location.reload();
  });

  /* Every page gets a way out.

     Seven of these pages had no sign-out on them at all, so signing out
     was only possible from the home page and the two apps. Injecting it
     here rather than editing each page is the reasoning theme.js already
     uses for its toggle: one copy to keep in step, and the sign-in gate
     replaces the body on some of these pages anyway.

     A page that already has one -- the home page, which puts it in its
     page bar -- is left alone. */

  /* The temporary password.

     A super admin creating an account gives it one and sets the flag
     must_set_password on it. Until now only the tracker acted on that
     flag, and the tracker is no longer where anybody signs in: the
     sign-in moved to the portal, so somebody with a temporary password
     reached the main page, used it, and was asked to choose a real one
     at some unrelated later moment -- whenever they first happened to
     open the tracker.

     Asking here puts the question where the sign-in is, on every page
     that uses this gate, the moment there is a session. The panel is
     built in script rather than written into each page for the same
     reason the sign-out button is: one copy to keep in step. */
  async function needsPasswordChange() {
    try {
      const supabase = await getClient();
      const { data: { session } } = await supabase.auth.getSession();
      const meta = session && session.user && session.user.user_metadata;
      return !!(meta && meta.must_set_password === true);
    } catch (_) {
      /* Unreadable is not the same as "needs one". Erring the other way
         would put every page behind a panel nobody can dismiss. */
      return false;
    }
  }

  /* The password rule for every password an employee chooses: at least
     8 characters, with a letter, a number and a special character
     (anything that is not a letter, number or space, e.g. ! @ # $ % . -).
     Checked here, in setPassword itself, so no screen can skip it. */
  const PASSWORD_RULE = "at least 8 characters, including a letter, a number and a special character (e.g. ! @ # $ %)";
  function passwordProblem(pw) {
    const value = String(pw || "");
    const missing = [];
    if (value.length < 8) missing.push("at least 8 characters");
    if (!/\p{L}/u.test(value)) missing.push("a letter");
    if (!/\p{Nd}/u.test(value)) missing.push("a number");
    if (!/[^\p{L}\p{Nd}\s]/u.test(value)) missing.push("a special character (e.g. ! @ # $ %)");
    if (!missing.length) return null;
    return "The password needs " + missing.join(", ").replace(/, ([^,]*)$/, " and $1") + ".";
  }

  async function setPassword(newPassword) {
    const problem = passwordProblem(newPassword);
    if (problem) throw new Error(problem);
    const supabase = await getClient();
    /* Clearing the flag in the same call that sets the password means
       the two cannot disagree: no account is left able to sign in and
       still be sent back here. */
    const { error } = await supabase.auth.updateUser({
      password: newPassword,
      data: { must_set_password: false },
    });
    if (error) throw error;
  }

  /* The same eye the sign-in field has, built rather than copied. */
  function eyeButton(input) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pw-toggle";
    btn.tabIndex = -1;
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "Show password");
    btn.title = "Show password";
    btn.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />' +
      '<circle cx="12" cy="12" r="2.8" />' +
      '<path class="pw-slash" d="M4 20 20 4" /></svg>';
    btn.addEventListener("click", function () {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      const slash = btn.querySelector(".pw-slash");
      if (slash) slash.style.display = showing ? "" : "none";
      btn.setAttribute("aria-pressed", String(!showing));
      const label = showing ? "Show password" : "Hide password";
      btn.setAttribute("aria-label", label);
      btn.title = label;
    });
    return btn;
  }

  function passwordField(labelText, id) {
    const label = document.createElement("label");
    label.className = "field";
    const span = document.createElement("span");
    span.textContent = labelText;
    const wrap = document.createElement("span");
    wrap.className = "pw-wrap";
    const input = document.createElement("input");
    input.type = "password";
    input.id = id;
    input.autocomplete = "new-password";
    wrap.appendChild(input);
    wrap.appendChild(eyeButton(input));
    label.appendChild(span);
    label.appendChild(wrap);
    return { label: label, input: input };
  }

  let passwordGateShown = false;
  async function mountPasswordGate() {
    if (passwordGateShown) return false;
    if (!(await needsPasswordChange())) return false;
    passwordGateShown = true;

    const overlay = document.createElement("div");
    overlay.className = "pw-gate";
    overlay.id = "pwGate";

    const card = document.createElement("div");
    card.className = "pw-gate-card";

    const heading = document.createElement("h2");
    heading.textContent = "Choose your password";
    const lead = document.createElement("p");
    lead.textContent =
      "You signed in with a temporary password. Set one of your own to carry on: " +
      PASSWORD_RULE + ".";

    const first = passwordField("New password", "pwGateNew");
    const again = passwordField("Repeat password", "pwGateAgain");

    const err = document.createElement("div");
    err.className = "auth-error";
    err.hidden = true;

    const actions = document.createElement("div");
    actions.className = "auth-actions";
    const save = document.createElement("button");
    save.className = "btn primary";
    save.type = "button";
    save.textContent = "Save password";
    actions.appendChild(save);

    card.appendChild(heading);
    card.appendChild(lead);
    card.appendChild(first.label);
    card.appendChild(again.label);
    card.appendChild(err);
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    setTimeout(function () { first.input.focus(); }, 50);

    const fail = function (text) { err.textContent = text; err.hidden = false; };

    let busy = false;
    async function submit() {
      if (busy) return;
      err.hidden = true;
      { const problem = passwordProblem(first.input.value); if (problem) { fail(problem); return; } }
      if (first.input.value !== again.input.value) {
        fail("The two passwords do not match.");
        return;
      }
      busy = true;
      save.disabled = true;
      save.textContent = "Saving...";
      try {
        await setPassword(first.input.value);
        overlay.remove();
      } catch (e) {
        fail((e && e.message) || "Could not set the password. Try again.");
        busy = false;
        save.disabled = false;
        save.textContent = "Save password";
      }
    }
    save.addEventListener("click", submit);
    [first.input, again.input].forEach(function (input) {
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); submit(); }
      });
    });
    return true;
  }
  /* Change password, for any signed-in user, from the main page.
     The current password is checked first (verify_my_password, in the
     database, so no second sign-in is logged), then replaced. The
     change log records the change itself from auth.users. */
  let changePasswordOpen = false;
  function openChangePassword() {
    if (changePasswordOpen) return;
    changePasswordOpen = true;
    const opener = document.activeElement;

    const overlay = document.createElement("div");
    overlay.className = "pw-gate";
    const card = document.createElement("div");
    card.className = "pw-gate-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "pwChangeTitle");

    const heading = document.createElement("h2");
    heading.id = "pwChangeTitle";
    heading.textContent = "Change Password";
    const lead = document.createElement("p");
    lead.textContent = "Enter your current password, then the new one: " + PASSWORD_RULE + ".";

    const current = passwordField("Current password", "pwChangeCurrent");
    current.input.autocomplete = "current-password";
    const first = passwordField("New password", "pwChangeNew");
    const again = passwordField("Repeat new password", "pwChangeAgain");

    const err = document.createElement("div");
    err.className = "auth-error";
    err.hidden = true;
    const ok = document.createElement("div");
    ok.className = "pw-change-ok";
    ok.hidden = true;

    const actions = document.createElement("div");
    actions.className = "auth-actions pw-change-actions";
    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const save = document.createElement("button");
    save.className = "btn primary";
    save.type = "button";
    save.textContent = "Save";
    actions.appendChild(cancel);
    actions.appendChild(save);

    [heading, lead, current.label, first.label, again.label, err, ok, actions]
      .forEach(function (el) { card.appendChild(el); });
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    setTimeout(function () { current.input.focus(); }, 50);

    let busy = false;
    function close() {
      if (busy) return;
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      changePasswordOpen = false;
      if (opener && opener.focus) opener.focus();
    }
    function onKey(e) { if (e.key === "Escape") close(); }
    document.addEventListener("keydown", onKey);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
    cancel.addEventListener("click", close);

    const fail = function (text) { err.textContent = text; err.hidden = false; };

    async function submit() {
      if (busy) return;
      err.hidden = true;
      if (!current.input.value) { fail("Enter your current password."); return; }
      { const problem = passwordProblem(first.input.value); if (problem) { fail(problem); return; } }
      if (first.input.value !== again.input.value) { fail("The two new passwords do not match."); return; }
      if (first.input.value === current.input.value) { fail("The new password must be different from the current one."); return; }
      busy = true;
      save.disabled = true;
      cancel.disabled = true;
      save.textContent = "Saving...";
      try {
        const supabase = await getClient();
        const check = await supabase.rpc("verify_my_password", { p_password: current.input.value });
        if (check.error) throw check.error;
        if (check.data !== true) throw new Error("The current password is not correct.");
        await setPassword(first.input.value);
        busy = false;
        [current, first, again].forEach(function (f) { f.label.hidden = true; });
        lead.hidden = true;
        ok.textContent = "Your password has been changed. Use the new one next time you sign in.";
        ok.hidden = false;
        save.hidden = true;
        cancel.disabled = false;
        cancel.textContent = "Close";
        cancel.focus();
      } catch (e) {
        busy = false;
        fail((e && e.message) || "Could not change the password. Try again.");
        save.disabled = false;
        cancel.disabled = false;
        save.textContent = "Save";
      }
    }
    save.addEventListener("click", submit);
    [current.input, first.input, again.input].forEach(function (input) {
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); submit(); }
      });
    });
  }

  function mountSignOut(homeHref) {
    if (document.getElementById('logoutBtn')) return null;

    var bar = document.querySelector('.top-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'top-bar';
      document.body.appendChild(bar);
      // Loose on the page the toggle anchors itself; inside a bar it
      // should sit in the flow, like the button beside it.
      var toggle = document.querySelector('.theme-toggle');
      if (toggle) bar.appendChild(toggle);
    }

    var btn = document.createElement('button');
    btn.id = 'logoutBtn';
    btn.type = 'button';
    btn.className = 'btn logout-btn';
    btn.textContent = 'Sign out';
    btn.hidden = true;            // until we know somebody is signed in
    btn.addEventListener('click', function () {
      btn.disabled = true;
      btn.textContent = 'Signing out…';
      signOutAndLeave(homeHref);
    });
    bar.appendChild(btn);
    return btn;
  }


  /* Sign out, then leave -- in that order.
   *
   * logout() is asynchronous: it revokes the token with the server and,
   * whatever the server says, clears the stored one. Navigating without
   * waiting for it lets the page reload while the token is still in
   * storage, so the gate finds a session and signs the person straight
   * back in. That is precisely what the home page's own handler did.
   *
   * It lives here so there is one copy of the order of operations rather
   * than one per button.
   */
  async function signOutAndLeave(href) {
    await logout();
    window.location.replace(href || 'index.html');
  }

  function isSessionValid() { return !!(profile && profile.role); }
  function getRole() { return profile ? profile.role || '' : ''; }
  function getUser() { return profile ? profile.name || '' : ''; }
  function getProfile() { return profile; }

  /* Fifteen minutes of nothing ends it. The listeners are passive and on
     the window, so they cost nothing on a page nobody is touching.

     Activity is shared with the attendance tracker through the key the
     tracker already writes. There is one session across these pages, so
     there has to be one clock: otherwise a portal tab left open while
     somebody works in the tracker reaches fifteen minutes on its own,
     signs out, and takes the tracker with it. The tracker counts
     mousemove and wheel as activity, so this does too -- reading a
     dashboard is using it. */
  const ACTIVITY_KEY = 'attendance-last-activity';
  const SHARE_THROTTLE_MS = 5000;

  function lastActivity() {
    try {
      const value = Number(localStorage.getItem(ACTIVITY_KEY));
      return Number.isFinite(value) && value > 0 ? value : 0;
    } catch (_) { return 0; }
  }

  let idleTimer = null;
  function startIdleTimer(onIdle) {
    /* What counts as activity: a person doing something.

       'focus' was on this list and had to come off. Closing a laptop and
       opening it hours later fires focus, which reset the clock and wrote
       the current time to the shared key -- so waking the machine renewed
       the session, and told the tracker somebody had just been active
       too. The session never expired, which is the opposite of what this
       timer is for.

       Nothing is lost by dropping it: somebody actually using the window
       moves the mouse or presses a key within moments of it gaining
       focus, and those still count. */
    const events = ['mousedown', 'mousemove', 'keydown', 'touchstart', 'wheel', 'scroll'];
    let mine = Date.now();
    let sharedAt = 0;

    const check = () => {
      // The newest action anywhere, not just in this tab.
      const newest = Math.max(mine, lastActivity());
      const left = IDLE_MS - (Date.now() - newest);
      if (left <= 0) { onIdle(); return; }
      // check can now be called from the wake handlers as well as from
      // its own timer, so clear before rescheduling or they accumulate.
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(check, left);
    };

    const reset = () => {
      const now = Date.now();
      mine = now;
      if (now - sharedAt > SHARE_THROTTLE_MS) {
        sharedAt = now;
        try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch (_) {}
      }
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(check, IDLE_MS);
    };

    for (const name of events) window.addEventListener(name, reset, { passive: true });

    /* Coming back is when to read the clock, not when to restart it.

       check, never reset. A machine that slept through the timeout has a
       setTimeout hours overdue, and browsers do not all fire those the
       instant they resume: a page may be frozen, or restored from the
       back-forward cache with its timers rescheduled rather than run.
       Asking directly on the way back makes the answer the same
       whichever happened. */
    const lookAgain = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', lookAgain);
    window.addEventListener('pageshow', lookAgain);

    reset();
  }

  /**
   * The page gate.
   *
   * Same shape as the one it replaces, so the pages calling it did not
   * have to change: it expects #auth and #app, and optionally
   * #accessDenied, #usernameInput, #passwordInput, #btnLogin, #authError.
   *
   * It is asynchronous now -- it has to ask the server who you are -- so
   * the login panel is what you see while it finds out, and onAuthed
   * fires once it knows. Callers already read the role inside onAuthed.
   */
  function ensureAuth(opts) {
    clearLegacy();

    const allowedRoles = (opts && Array.isArray(opts.allowedRoles) && opts.allowedRoles.length)
      ? opts.allowedRoles
      : ['admin', 'user'];
    const homeHref = (opts && typeof opts.homeHref === 'string' && opts.homeHref)
      ? opts.homeHref
      : '../index.html';
    const onAuthed = (opts && typeof opts.onAuthed === 'function') ? opts.onAuthed : null;
    // The page's name in Settings > Page access, if it is one listed there.
    const page = (opts && typeof opts.page === 'string') ? opts.page : '';

    /* May this person open this page: the Page access table's answer
       where it has one, the page's own allowedRoles where it has not. */
    function mayOpen(who) {
      if (!who || !who.role) return false;
      const byTable = canOpenPage(page, who.trackerRole);
      if (byTable !== null) return byTable;
      // A page can name a database role (finance) as well as a portal one.
      return allowedRoles.includes(who.role) || allowedRoles.includes(who.trackerRole);
    }

    const authEl = $('auth');
    const appEl = $('app');
    const deniedEl = $('accessDenied');
    const userInput = $('usernameInput');
    const passInput = $('passwordInput');
    const btnLogin = $('btnLogin');
    const errEl = $('authError');
    const btnSwitchUser = $('btnSwitchUser');

    let authedCallbackFired = false;

    function showError(msg) {
      if (!errEl) return;
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    }

    function showLogin() {
      if (appEl) appEl.hidden = true;
      if (deniedEl) deniedEl.hidden = true;
      if (authEl) authEl.style.display = 'grid';
      if (passInput) passInput.value = '';
      setTimeout(() => {
        if (userInput && !userInput.value) userInput.focus();
        else if (passInput) passInput.focus();
      }, 50);
    }

    function showDenied() {
      if (authEl) authEl.style.display = 'none';
      if (appEl) appEl.hidden = true;
      if (deniedEl) {
        deniedEl.hidden = false;
        deniedEl.style.display = 'grid';
        return;
      }
      try { window.location.href = homeHref; } catch (_) {}
    }

    function showApp() {
      if (page) {
        applyPageName(page);
        if (!pageAccessFresh()) loadPageAccess().then(() => applyPageName(page));
      }
      if (authEl) authEl.style.display = 'none';
      if (deniedEl) deniedEl.hidden = true;
      if (appEl) appEl.hidden = false;

      // A temporary password is asked about before anything else: it is
      // the one thing that has to happen before the session is used.
      mountPasswordGate();

      // There is somebody to sign out now, so offer it.
      const out = $('logoutBtn');
      if (out) { out.hidden = false; out.style.display = ''; }

      startIdleTimer(async () => {
        // The idle rule and the button do the same thing and land in the
        // same place: the sign-in page.
        await logout();
        window.location.replace(homeHref);
      });

      if (onAuthed && !authedCallbackFired) {
        authedCallbackFired = true;
        try { onAuthed({ role: getRole(), user: getUser(), profile: getProfile() }); } catch (_) {}
      }
    }

    function decide() {
      if (!mayOpen(profile)) { showDenied(); return false; }
      showApp();
      return true;
    }

    function settle() {
      if (!isSessionValid()) { showLogin(); return false; }
      if (page && !pageAccessFresh()) return loadPageAccess().then(decide);
      return decide();
    }

    let busy = false;
    async function attemptLogin() {
      if (busy) return;
      busy = true;
      const label = btnLogin ? btnLogin.textContent : null;
      if (btnLogin) { btnLogin.disabled = true; btnLogin.textContent = 'Signing in…'; }
      showError('');
      try {
        const res = await login(
          userInput ? userInput.value : '',
          passInput ? passInput.value : '',
        );
        if (!res.ok) {
          showError(res.message || 'That username and password do not match an account.');
          if (passInput) passInput.value = '';
          if (userInput) userInput.focus();
          return;
        }
        if (passInput) passInput.value = '';
        settle();
      } finally {
        busy = false;
        if (btnLogin) { btnLogin.disabled = false; if (label) btnLogin.textContent = label; }
      }
    }

    if (btnLogin) btnLogin.addEventListener('click', attemptLogin);
    if (btnSwitchUser) {
      btnSwitchUser.addEventListener('click', async () => {
        await logout();
        showLogin();
      });
    }
    const onEnter = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); attemptLogin(); }
    };
    if (userInput) userInput.addEventListener('keydown', onEnter);
    if (passInput) passInput.addEventListener('keydown', onEnter);

    // Pages that do not carry a sign-out get one, hidden until there is
    // a session to end.
    mountSignOut(homeHref);

    /* Decide now from what is already on this machine, then confirm.

       Showing the sign-in panel first and asking afterwards is what made
       every page flash a login screen at somebody already signed in. The
       panel now appears only when we know there is no session -- which
       localStorage can answer with no network at all. */
    const hasToken = storedSessionLooksValid();
    const known = hasToken ? cachedProfile() : null;

    if (!hasToken) {
      // Nothing stored: the panel is the right answer, immediately.
      showLogin();
    } else if (known && known.role && (!page || pageAccess) && mayOpen(known)) {
      // Seen before in this tab. Draw the page straight away; the check
      // below still runs and will correct it if anything has changed.
      profile = known;
      showApp();
    } else {
      /* A token but nothing cached -- the first page of the session.
         Neither panel is right yet, so show neither: a blank moment is
         honest, where a login screen would be a lie about to be undone. */
      if (authEl) authEl.style.display = 'none';
      if (appEl) appEl.hidden = true;
    }

    /* Confirm, and be willing not to know.

       A confirmation that fails must not be able to sign anybody out.
       If the page is already drawn from a cached profile, an
       inconclusive answer leaves it drawn -- that is what the cache is
       for. Only an answer, or nothing to fall back on, closes the page. */
    function confirm(who, isRetry) {
      if (who === UNKNOWN) {
        if (profile && mayOpen(profile)) return true;  // leave it up
        if (!isRetry) return loadProfile().then((again) => confirm(again, true));
        showLogin();
        return false;
      }
      /* If the optimistic draw was wrong about the role -- someone
         changed it, or the session belongs to a different person now --
         the page was built for the wrong one. Start it again rather
         than patch it. */
      if (known && who && who.role !== known.role) {
        window.location.reload();
        return false;
      }
      return settle();
    }

    /* Confirmed a moment ago, in this tab: no need to ask again.

       Every page used to ask the server twice on arrival -- who is this
       token, and which employee is that -- even when the previous page
       had asked the same thing seconds before. On the free database plan
       those two were the most frequent requests the site made. The
       periodic check above still asks the server every few minutes, so a
       session ended elsewhere is still caught; a changed role shows on
       the next page after that window. */
    if (profile && known && Date.now() - Number(known.confirmedAt || 0) < SESSION_CHECK_MS) {
      return Promise.resolve(settle());
    }

    return loadProfile()
      .then((who) => confirm(who, false))
      .catch(() => confirm(UNKNOWN, true));
  }

  window.IEnergyAuth = {
    ensureAuth,
    login,
    logout,
    signOutAndLeave,
    isSessionValid,
    getRole,
    getUser,
    getProfile,
    loadProfile,
    needsPasswordChange,
    setPassword,
    openChangePassword,
    getClient,
    cachedLookup,
    loadPageAccess,
    canOpenPage,
    pageOrder,
    pageName,
    roleName,
    applyPageName,
    forgetPageAccess,
    IDLE_MS,
    // Kept so older pages reading it do not trip over undefined. The
    // session now ends on inactivity rather than at a fixed time.
    AUTH_TTL_MS: IDLE_MS,
  };
})();

/* Printing, Save PDF and WhatsApp, written to the change log.

   None of these change anything in the database, so its own log cannot
   see them; each page reports them here and log_activity() writes the
   line as the signed-in user. The Attendance Tracker has the same thing
   in src/lib/activity.js.

   - IEnergyActivity.log({ page, action, item, codes }) for a button.
     action: print, save_pdf, save_word or whatsapp. codes: the employees
     it concerns, if any.
   - Anything printed as the page itself, by a button or Ctrl+P, is
     caught by beforeprint; a page says what is on the paper by setting
     IEnergyActivity.describePrint. PDFs printed from a hidden frame do
     not fire it here, so those pages call log() themselves.

   The request is sent at once with keepalive, so it outlives the page
   when a phone hands over to the WhatsApp app. A failure never stops
   the print or the message: it goes to the console only.
*/
(function () {
  'use strict';

  const URL_ = 'https://ednaedkurjsgvjrvayys.supabase.co/rest/v1/rpc/log_activity';
  const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVkbmFlZGt1cmpzZ3ZqcnZheXlzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE5ODIzNzYsImV4cCI6MjEwNzU1ODM3Nn0.VvBg4YtwZsjmgmTxbf3vin3Oq_WyNTeioz6m-FRQLzA';
  const SESSION_KEY = 'sb-ednaedkurjsgvjrvayys-auth-token';

  function token() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)).access_token || null; } catch (_) { return null; }
  }

  async function send(body, retry) {
    const jwt = token();
    if (!jwt) return;
    try {
      const res = await fetch(URL_, {
        method: 'POST',
        keepalive: body.length < 60000,
        headers: { apikey: KEY, Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' },
        body,
      });
      // A sign-in being renewed: once more when the new token is in.
      if (res.status === 401 && retry) setTimeout(() => send(body, false), 4000);
      else if (!res.ok) console.warn('Change log:', res.status, await res.text());
    } catch (err) { console.warn('Change log:', err); }
  }

  function pageName() {
    return document.title.replace(/^i?energy\s*[—|-]\s*/i, '').trim() || 'Portal';
  }

  function log(entry) {
    const e = entry || {};
    const codes = (e.codes || []).filter((c) => c != null && c !== '').map(Number).filter(Number.isInteger);
    send(JSON.stringify({
      p_page: e.page || pageName(),
      p_action: e.action,
      p_item: e.item || null,
      p_codes: codes.length ? codes : null,
    }), true);
  }

  const api = { log, describePrint: null };
  window.IEnergyActivity = api;

  // Some browsers fire beforeprint twice for one print.
  let last = 0;
  window.addEventListener('beforeprint', () => {
    if (Date.now() - last < 1500) return;
    last = Date.now();
    let what = null;
    try { what = api.describePrint && api.describePrint(); } catch (_) { /* logged without the detail */ }
    log(Object.assign({}, what, { action: 'print' }));
  });
})();

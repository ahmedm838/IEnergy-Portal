/* The copyright line at the foot of every portal page.

   One line, centred under a horizontal rule, the same on every page.
   Loaded by every portal page except the main page, which writes the
   line into its own footer under the company address.

   Where a page already has a <footer class="footer">, its content is
   replaced, so the line keeps that footer's place in the layout. Where
   it has none, a footer is added at the end of the page's main
   container, or of the body when there is no container.

   Screen only: printed pages (an employee record, a policy, a report)
   keep the layout and page count they had.
*/
(function () {
  'use strict';

  var TEXT = '© 2027 IEnergy Meters Manufacturing. Internal use only.';

  function addStyle() {
    if (document.getElementById('portalFooterStyle')) return;
    var style = document.createElement('style');
    style.id = 'portalFooterStyle';
    style.textContent =
      '.portal-footer{flex:0 0 auto;margin:18px 16px 12px;padding:0;color:inherit;' +
      'font-size:12.5px;line-height:1.45;text-align:center}' +
      '.portal-footer.in-flow{margin:18px 0 12px}' +
      '.portal-footer hr{margin:0 0 10px;border:0;border-top:1px solid currentColor;opacity:.18}' +
      '.portal-footer .portal-footer-text{display:block;opacity:.65;text-align:center}' +
      '@media print{.portal-footer{display:none !important}}';
    (document.head || document.documentElement).appendChild(style);
  }

  function fill(footer) {
    footer.className = 'portal-footer' + (footer.classList.contains('in-flow') ? ' in-flow' : '');
    footer.removeAttribute('style');
    footer.innerHTML = '<hr><small class="portal-footer-text"></small>';
    footer.querySelector('.portal-footer-text').textContent = TEXT;
  }

  // A page shown inside the Bank forms workspace: the workspace around it
  // already carries the line, so it is not written twice.
  function inBankFormsFrame() {
    if (window === window.top) return false;
    try { return !!window.parent.BANK_FORMS_WORKSPACE; } catch (e) { return false; }
  }

  function run() {
    if (inBankFormsFrame()) return;
    addStyle();
    // Written into the page already: the style above is all it needs.
    if (document.querySelector('.portal-footer')) return;

    var footers = document.querySelectorAll('footer.footer');
    if (footers.length) {
      for (var i = 0; i < footers.length; i++) {
        footers[i].classList.add('in-flow');
        fill(footers[i]);
      }
      return;
    }

    var footer = document.createElement('footer');
    var host = document.querySelector('body > main.container, body > .container, body > .wrap');
    if (host) footer.classList.add('in-flow');
    fill(footer);
    (host || document.body).appendChild(footer);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();

/* The old password gate is gone: Bank forms now sits inside the portal, and
   the portal's sign-in plus Settings > Page access decide who opens it (the
   finance role, and super admins). The database refuses everyone else in
   any case. setupGate is kept so the pages that wait on it need no change. */
(function(){
'use strict';
window.setupGate = function(){ return Promise.resolve(); };
})();

/* Amounts in Arabic words, shared by the bank forms (app.js) and the
   Payroll transfer page. Moved out of app.js unchanged. */

/* ---------- amount in words, Arabic ----------
   Written the way Egyptian bank forms word it: فقط … لا غير.
   Grammar notes: 1 and 2 take the noun itself (ألف / ألفان), 3–10 take the
   plural (ثلاثة آلاف), 11–99 the accusative singular (أحد عشر ألفاً), and 100+
   the plain singular (مائة ألف). Units are said before tens: خمسة وعشرون. */
const AR_ONES = ['','واحد','اثنان','ثلاثة','أربعة','خمسة','ستة','سبعة','ثمانية','تسعة','عشرة',
  'أحد عشر','اثنا عشر','ثلاثة عشر','أربعة عشر','خمسة عشر','ستة عشر','سبعة عشر','ثمانية عشر','تسعة عشر'];
const AR_TENS = ['','','عشرون','ثلاثون','أربعون','خمسون','ستون','سبعون','ثمانون','تسعون'];
const AR_HUNDREDS = ['','مائة','مئتان','ثلاثمائة','أربعمائة','خمسمائة','ستمائة','سبعمائة','ثمانمائة','تسعمائة'];

/* `two` is the free form (ألفان), `twoC` the construct one used when a noun is
   annexed straight after it (ألفا دولار) */
const AR_SCALES = [
  { v:1e9, one:'مليار', two:'ملياران', twoC:'مليارا', plural:'مليارات', acc:'ملياراً', gen:'مليار' },
  { v:1e6, one:'مليون', two:'مليونان', twoC:'مليونا', plural:'ملايين',  acc:'مليوناً', gen:'مليون' },
  { v:1e3, one:'ألف',   two:'ألفان',   twoC:'ألفا',   plural:'آلاف',    acc:'ألفاً',   gen:'ألف'   },
];

/* `construct` is true when a noun follows directly, which turns مئتان into مئتا */
function arUnder1000(n, construct){
  const parts = [];
  const h = Math.floor(n/100), r = n % 100;
  if(h) parts.push(h === 2 && construct && !r ? 'مئتا' : AR_HUNDREDS[h]);
  if(r < 20){ if(r) parts.push(AR_ONES[r]); }
  else {
    const u = r % 10, t = Math.floor(r/10);
    if(u) parts.push(AR_ONES[u]);
    parts.push(AR_TENS[t]);
  }
  return parts.join(' و');
}

/* The counted noun agrees with the tail of the number, not the whole of it:
   284 ends in 84, so it is مئتان وأربعة وثمانون ألفاً, while 100 is مائة ألف. */
function arScaleWord(count, s){
  const tail = count % 100;
  if(tail === 0) return s.gen;
  if(tail >= 3 && tail <= 10) return s.plural;
  return s.acc;
}

function arInteger(n, construct){
  if(n === 0) return 'صفر';
  const parts = [];
  let rest = n;
  for(const s of AR_SCALES){
    const c = Math.floor(rest / s.v);
    if(!c) continue;
    rest %= s.v;
    const last = rest === 0;
    if(c === 1)      parts.push(s.one);
    else if(c === 2) parts.push(last && construct ? s.twoC : s.two);
    // a scale word always annexes what follows it, hence the construct flag here
    else             parts.push(arUnder1000(c, true) + ' ' + arScaleWord(c, s));
  }
  if(rest) parts.push(arUnder1000(rest, construct));
  return parts.join(' و');
}

const AR_CURRENCIES = {
  EGP: { major:'جنيه مصري',   dual:'جنيهان مصريان', minor:{ one:'قرش', two:'قرشان', plural:'قروش',  acc:'قرشاً' } },
  USD: { major:'دولار أمريكي', dual:'دولاران أمريكيان', minor:{ one:'سنت', two:'سنتان', plural:'سنتات', acc:'سنتاً' } },
  EUR: { major:'يورو',        dual:'يوروان',        minor:{ one:'سنت', two:'سنتان', plural:'سنتات', acc:'سنتاً' } },
};

function arMinor(frac, m){
  if(frac === 1) return m.one + ' واحد';
  if(frac === 2) return m.two;
  return arInteger(frac) + ' ' + (frac <= 10 ? m.plural : m.acc);
}

/* Some forms already print the wording around the blank — "فقط وقدره ___ جنيها
   مصريا فقط لا غير" — so only the number itself belongs in the gap. */
function amountInWordsArBare(amountStr){
  const clean = String(amountStr||'').replace(/[,\s]/g,'');
  if(!clean || !/^\d*\.?\d*$/.test(clean) || isNaN(parseFloat(clean))) return '';
  const num = parseFloat(clean), major = Math.floor(num);
  const frac = Math.round((num - major) * 100);
  let s = arInteger(major, true);
  if(frac > 0) s += ' و' + arMinor(frac, AR_CURRENCIES.EGP.minor);
  return s;
}

function amountInWordsAr(amountStr, ccy){
  const clean = String(amountStr||'').replace(/[,\s]/g,'');
  if(!clean || !/^\d*\.?\d*$/.test(clean) || isNaN(parseFloat(clean))) return '';
  const info = AR_CURRENCIES[(ccy||'').toUpperCase()];
  if(!info) return '';

  const num = parseFloat(clean), major = Math.floor(num);
  const frac = Math.round((num - major) * 100);

  // an amount under one unit is just the fraction: فقط خمسون قرشاً لا غير
  if(major === 0 && frac > 0) return 'فقط ' + arMinor(frac, info.minor) + ' لا غير';

  let head;
  if(major === 1)      head = info.major + ' واحد';
  else if(major === 2) head = info.dual;
  else                 head = arInteger(major, true) + ' ' + info.major;

  let s = 'فقط ' + head;
  if(frac > 0) s += ' و' + arMinor(frac, info.minor);
  return s + ' لا غير';
}

/* Filter and sort for the Payroll transfer's tables.

   TableTools.apply(table) is called each time a table is drawn. The first
   time it puts a bar above the table:
     Filter      shows a box under every column heading; a row stays when
                 it matches every box. Text matches anywhere in the cell;
                 a number may be compared: >5000, <=100, =0, 1000-2000.
     Sort by     a column, ascending or descending (clicking a column
                 heading does the same; click again to reverse)
     Clear       removes filters and sorting
   What was chosen is kept while the table is redrawn. Only what is shown
   changes: totals, exports and the transfer still use every row. */
window.TableTools = (function(){

const tools = {};

const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
const westernDigits = s => String(s ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const loose = s => westernDigits(s).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim();
function numberOf(text){
  const t = westernDigits(text).replace(/,/g, '').replace(/\s*(EGP|h)$/i, '').trim();
  if (t === '–' || t === '-') return 0;
  if (t === '' || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/* One filter box against one cell's text. */
function matches(query, text){
  const q = westernDigits(query).trim();
  if (!q) return true;
  const n = numberOf(text);
  let m = /^(>=|<=|>|<|=)\s*(-?[\d,]+(?:\.\d+)?)$/.exec(q);
  if (m && n != null){
    const v = Number(m[2].replace(/,/g, ''));
    return m[1] === '>' ? n > v : m[1] === '<' ? n < v : m[1] === '>=' ? n >= v : m[1] === '<=' ? n <= v : Math.abs(n - v) < 0.005;
  }
  m = /^(-?[\d,]+(?:\.\d+)?)\s*-\s*(-?[\d,]+(?:\.\d+)?)$/.exec(q);
  if (m && n != null) return n >= Number(m[1].replace(/,/g, '')) && n <= Number(m[2].replace(/,/g, ''));
  return loose(text).includes(loose(q));
}

function bar(table){
  const key = table.id;
  if (tools[key]) return tools[key];
  const t = tools[key] = { filters: {}, sortCol: -1, sortDir: 1, open: false };
  const wrap = table.closest('.tablewrap') || table;
  const box = el('div', 'tableTools');
  t.btnFilter = el('button', 'mini', 'Filter'); t.btnFilter.type = 'button';
  t.btnFilter.setAttribute('aria-pressed', 'false');
  t.btnFilter.addEventListener('click', () => { t.open = !t.open; apply(table); if (t.open){ const i = table.querySelector('tr.filterRow input'); if (i) i.focus(); } });
  const sortLabel = el('label', 'sortPick');
  sortLabel.append('Sort by ');
  t.sortSel = el('select'); t.sortSel.setAttribute('aria-label', 'Sort by');
  t.sortSel.addEventListener('change', () => { t.sortCol = Number(t.sortSel.value); apply(table); });
  sortLabel.appendChild(t.sortSel);
  t.btnDir = el('button', 'mini', '↑ Ascending'); t.btnDir.type = 'button';
  t.btnDir.addEventListener('click', () => { t.sortDir = -t.sortDir; apply(table); });
  const clear = el('button', 'mini', 'Clear'); clear.type = 'button';
  clear.addEventListener('click', () => {
    t.filters = {}; t.sortCol = -1; t.sortDir = 1;
    table.querySelectorAll('tr.filterRow input').forEach(i => { i.value = ''; });
    apply(table);
  });
  t.count = el('span', 'hint');
  box.append(t.btnFilter, sortLabel, t.btnDir, clear, t.count);
  wrap.parentNode.insertBefore(box, wrap);
  return t;
}

function apply(table){
  if (!table || !table.tHead || !table.tBodies[0]) return;
  const t = bar(table);
  const head = table.tHead.rows[0];
  const names = Array.from(head.cells).map(c => c.textContent.trim());

  // sort choices follow the columns
  const keep = t.sortCol;
  t.sortSel.replaceChildren(new Option('— as listed —', '-1'));
  names.forEach((n, i) => t.sortSel.add(new Option(n || `Column ${i + 1}`, String(i))));
  t.sortSel.value = String(keep < names.length ? keep : -1);
  t.btnDir.textContent = t.sortDir > 0 ? '↑ Ascending' : '↓ Descending';
  t.btnDir.disabled = t.sortCol < 0;
  t.btnFilter.classList.toggle('on', t.open || Object.values(t.filters).some(Boolean));
  t.btnFilter.setAttribute('aria-pressed', String(t.open));

  // headings sort when clicked
  Array.from(head.cells).forEach((c, i) => {
    c.classList.add('sortable');
    c.classList.toggle('sorted', i === t.sortCol);
    c.dataset.dir = i === t.sortCol ? (t.sortDir > 0 ? '▲' : '▼') : '';
    c.title = 'Sort by ' + names[i];
    c.onclick = () => { if (t.sortCol === i) t.sortDir = -t.sortDir; else { t.sortCol = i; t.sortDir = 1; } apply(table); };
  });

  // the filter boxes, one per column
  let fr = table.tHead.querySelector('tr.filterRow');
  if (t.open && !fr){
    fr = el('tr', 'filterRow');
    Array.from(head.cells).forEach((c, i) => {
      const th = el('th');
      // keep the payroll sheet's frozen columns frozen
      ['freeze', 'freeze-1', 'freeze-2'].forEach(k => { if (c.classList.contains(k)) th.classList.add(k); });
      const input = el('input'); input.type = 'search';
      input.placeholder = 'Filter'; input.setAttribute('aria-label', 'Filter ' + names[i]);
      input.value = t.filters[i] || '';
      input.addEventListener('input', () => { t.filters[i] = input.value; filterRows(table, t); });
      th.appendChild(input); fr.appendChild(th);
    });
    table.tHead.appendChild(fr);
  } else if (!t.open && fr) fr.remove();
  if (fr) table.style.setProperty('--filter-top', head.getBoundingClientRect().height + 'px');

  // sort the body rows (original order when no column is chosen)
  const body = table.tBodies[0];
  const rows = Array.from(body.rows);
  rows.forEach((r, i) => { if (r.dataset.order == null) r.dataset.order = i; });
  if (t.sortCol >= 0 && t.sortCol < names.length){
    const col = t.sortCol;
    const vals = rows.map(r => (r.cells[col] ? r.cells[col].textContent : ''));
    const numeric = vals.filter(v => v.trim()).every(v => numberOf(v) != null);
    rows.sort((a, b) => {
      const x = a.cells[col] ? a.cells[col].textContent : '', y = b.cells[col] ? b.cells[col].textContent : '';
      const d = numeric ? (numberOf(x) || 0) - (numberOf(y) || 0) : loose(x).localeCompare(loose(y), 'ar');
      return d * t.sortDir || (a.dataset.order - b.dataset.order);
    });
  } else rows.sort((a, b) => a.dataset.order - b.dataset.order);
  rows.forEach(r => body.appendChild(r));
  filterRows(table, t);
}

function filterRows(table, t){
  const rows = Array.from(table.tBodies[0].rows);
  const active = Object.entries(t.filters).filter(([, q]) => String(q || '').trim());
  let shown = 0;
  rows.forEach(r => {
    const ok = active.every(([i, q]) => matches(q, r.cells[i] ? r.cells[i].textContent : ''));
    r.hidden = !ok; if (ok) shown++;
  });
  t.btnFilter.classList.toggle('on', t.open || active.length > 0);
  t.count.textContent = active.length ? `Showing ${shown} of ${rows.length} rows` : `${rows.length} rows`;
}

return { apply };
})();

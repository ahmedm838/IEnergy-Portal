/* Payroll Transfer Sheet.

   Upload the monthly report; the page builds the payroll sheet and the bank
   transfer sheet and exports either as .xlsx.

   The monthly report carries only what changes each month. Everything standing —
   basic salary, insured wages, bank account — is read once from the employee
   list (columns found by header) and held only in temporary memory. People are matched on employee
   code, and the S.I. number is checked against it; a disagreement is reported
   rather than quietly accepted.

   Nothing is uploaded anywhere. The workbooks are parsed in the page and the
   employee list is never saved in browser storage. */

const { num, computeRow, DEFAULTS } = window.PAYROLL;
const state = window.BankFormsMemory.payroll || (window.BankFormsMemory.payroll =
  { master: {}, month: null, rows: [], mismatches: [], uploads: {}, payrollDuplicates: [] });
/* What the user ticked for each mismatched employee: { key: {payroll, transfer} }.
   Nothing ticked means the employee is left out of both sheets. */
if (!state.choices) state.choices = {};

const $ = id => document.getElementById(id);
const el = (t, c, x) => { const n = document.createElement(t); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
const money = n => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = n => Math.round(n).toLocaleString('en-US');

/* ---------- reading workbooks ---------- */
const readBook = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onerror = () => reject(new Error('could not read ' + file.name));
  r.onload = () => {
    try { resolve(XLSX.read(new Uint8Array(r.result), { type: 'array' })); }
    catch(e){ reject(new Error(file.name + ' is not a workbook this can read')); }
  };
  r.readAsArrayBuffer(file);
});

const grid = ws => XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
const isCode = v => /^\d{4,}$/.test(String(v).trim());

/* The employee list gives every standing figure. Columns are found by their
   header, so their order does not matter and extra columns are ignored. The
   company template (sheet "Payroll 2026") has: Code, Employee Name, Title,
   Arabic Name, S.I. No., Bank Acc. No., Gross Salary, S.I. Basic Wage and
   S.I. Gross Wage. The Arabic name is what the transfer sheet shows. */
const LIST_COLUMNS = {
  code:   ['Code','Employee Code','الكود'],
  nameEn: ['Employee Name','Name','English Name'],
  title:  ['Title','Job Title','الوظيفة'],
  nameAr: ['Arabic Name','Name (Arabic)','الاسم بالعربي','الاسم بالعربية','الاسم'],
  si:     ['S.I. No.','SI','SI No','S.I. Number','SI Number','الرقم التأميني'],
  bank:   ['Bank Acc. No.','Bank Account','Bank Account No.','Account Number','Account No.','رقم الحساب البنكي','رقم الحساب'],
  basic:  ['Gross Salary','Basic Gross Salary','الأجر الشامل الأساسي'],
  siBasic:['S.I. Basic Wage','SI Basic Wage'],
  siGross:['S.I. Gross Wage','SI Gross Wage'],
};
const label = v => String(v || '').toLowerCase().replace(/[^a-z0-9\u0621-\u064a]/g, '');

function readEmployeeList(wb){
  let found = null;
  for (const sheet of wb.SheetNames){
    const rows = grid(wb.Sheets[sheet]);
    const head = rows.slice(0, 30).findIndex(row => {
      const labels = row.map(label);
      return LIST_COLUMNS.code.some(n => labels.includes(label(n)))
          && LIST_COLUMNS.bank.some(n => labels.includes(label(n)));
    });
    if (head !== -1){ found = { sheet, rows, head }; break; }
  }
  if (!found) throw new Error('No header row with Code and Bank Acc. No. was found in the employee list.');
  const { sheet: name, rows, head } = found;
  const labels = rows[head].map(label), col = {};
  for (const [key, names] of Object.entries(LIST_COLUMNS)){
    col[key] = labels.findIndex(l => names.some(n => label(n) === l));
    if (col[key] === -1) throw new Error('Employee list is missing column: ' + names[0]);
  }
  const text = (r, key) => String(r[col[key]] ?? '').trim();
  const people = {};
  let seq = 0;
  const duplicates = [];
  for (const r of rows.slice(head + 1)){
    const code = text(r, 'code');
    if (!isCode(code)) continue;
    if (!text(r, 'nameEn') && !text(r, 'nameAr')) continue;    // totals and blank rows
    if(people[code]) duplicates.push(code);
    people[code] = {
      code,
      // the list's own row order, which is what both outputs follow: salary
      // alone cannot reproduce it, since people on equal salaries have a settled
      // order of their own
      seq: seq++,
      nameEn: text(r, 'nameEn'),
      nameAr: text(r, 'nameAr'),
      title:  text(r, 'title'),
      si:     text(r, 'si'),
      bank:   text(r, 'bank'),
      basic:  num(r[col.basic]),
      siBasic: num(r[col.siBasic]),
      siGross: num(r[col.siGross]),
    };
  }
  return { found: people, sheet: name, count: seq, duplicates };
}

/* The monthly report: this month's variable figures. */
function readMonthlyReport(wb){
  const normalise = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g,'');
  const aliases = {
    code:['Code','Employee Code'], nameEn:['Name','Employee Name'], si:['S.I. No.','SI','SI Number','S.I. Number'],
    allowances:['Total Allowances (EGP)','Total Allowances','Allowances','Allowances (EGP)'],
    incentive:['Incentive (EGP)','Incentive'], bonus:['Bonus (EGP)','Bonus'],
    adjustments:['Adjustments (EGP)','Adjustments'],
    overtimeHrs:['Overtime (hrs)','Overtime Hours','Overtime Hrs'],
    deductedHrs:['Total Deductions (hrs)','Deducted Hours','Deduction Hours','Deductions (hrs)'],
    advance:['Salary Advance (EGP)','Salary Advance','Advance Loans','Advance','Advance (EGP)']
  };
  let found;
  for(const name of wb.SheetNames){
    const rows=grid(wb.Sheets[name]);
    const head=rows.findIndex(row=>{
      const labels=row.map(normalise);
      return aliases.code.some(v=>labels.includes(normalise(v))) && aliases.nameEn.some(v=>labels.includes(normalise(v)));
    });
    if(head!==-1){found={name,rows,head};break;}
  }
  if(!found) throw new Error('No employee header row found. Upload a monthly or period report with Code and Name columns.');
  const {name,rows,head}=found, labels=rows[head].map(normalise), columns={};
  for(const [key,names] of Object.entries(aliases)){
    columns[key]=labels.findIndex(label=>names.some(n=>normalise(n)===label));
    if(columns[key]===-1) throw new Error('Monthly report is missing column: '+names[0]);
  }
  let period='';
  for(const row of rows.slice(0,head)) for(const value of row){
    const match=String(value).match(/\d{4}-\d{2}-\d{2}\s+to\s+\d{4}-\d{2}-\d{2}/i);
    if(match) period=match[0];
  }
  const out=[];
  for(const row of rows.slice(head+1)){
    const code=String(row[columns.code] || '').trim();
    if(!isCode(code)) continue;
    const person={code,union:0,medical:0};
    for(const [key,column] of Object.entries(columns)){
      if(key==='code') continue;
      person[key]=['nameEn','si'].includes(key)?String(row[column] || '').trim():num(row[column]);
    }
    out.push(person);
  }
  if(!out.length) throw new Error('No employee rows found in the monthly report.');
  return {people:out,period,sheet:name};
}

/* ---------- putting a month together ---------- */
/* A usable bank account has at least one non-zero digit. Blank cells and
   placeholders such as "-", "0", "N/A", "None" or "لا يوجد" do not count, so an
   employee with one of those cannot be ticked into the transfer sheet. */
const hasAccount = bank => /[1-9\u0661-\u0669]/.test(String(bank || ''));

const NO_MONTH = {nameEn:'',si:'',allowances:0,incentive:0,bonus:0,adjustments:0,overtimeHrs:0,deductedHrs:0,advance:0,union:0,medical:0};

/* Matched employees go into both sheets. A mismatched employee goes into a sheet
   only when it is ticked for it in the mismatch table; nothing ticked, neither. */
function build(){
  state.rows = []; state.mismatches = [];
  const choice = key => state.choices[key] || {payroll:false, transfer:false};
  // emp/mv are what a row can be computed from; without an employee-list record
  // there is no salary or account, so the row cannot go into either sheet
  const mismatch = (source,emp,reason,calc) => {
    const key = source+'|'+(emp.code||'')+'|'+(calc && calc.mv && calc.mv.code || '');
    const m = {key,source,code:emp.code||'',name:emp.nameEn||'',bank:emp.bank||'',reason,
      canPayroll:!!calc, canTransfer:!!(calc && hasAccount(calc.emp.bank) && calc.emp.nameAr)};
    state.mismatches.push(m);
    if(calc){
      const c = choice(key);
      const inPayroll = c.payroll, inTransfer = c.transfer && m.canTransfer;
      if(inPayroll || inTransfer) state.rows.push(Object.assign({emp:calc.emp,mv:calc.mv,inPayroll,inTransfer},computeRow(calc.emp,calc.mv)));
    }
  };
  const clean = value=>String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
  const bankCounts = {};
  Object.values(state.master).forEach(emp => {if(hasAccount(emp.bank))bankCounts[emp.bank]=(bankCounts[emp.bank]||0)+1;});
  if(!state.month) return;
  const counts = {}, seen = new Set(), reportCodes = new Set(state.month.people.map(mv=>mv.code));
  state.month.people.forEach(emp=>{counts[emp.code]=(counts[emp.code]||0)+1;});
  // list employees whose code is not in the report: a report row with an unknown
  // code may still be one of them under a different code, matched by S.I. or name
  const unmatched = Object.values(state.master).filter(emp=>!reportCodes.has(emp.code));
  const claimed = new Set();
  for(const mv of state.month.people){
    if(seen.has(mv.code))continue;
    seen.add(mv.code);
    const emp = state.master[mv.code];
    if(!emp){
      const other = unmatched.find(e=>!claimed.has(e.code) && ((e.si && e.si===mv.si) || (e.nameEn && clean(e.nameEn)===clean(mv.nameEn))));
      if(other){
        claimed.add(other.code);
        const reasons=[`Code is different: employee list ${other.code}, monthly report ${mv.code}`];
        if(other.si!==mv.si)reasons.push(`S.I. number is different: employee list ${other.si || 'missing'}, monthly report ${mv.si || 'missing'}`);
        if(clean(other.nameEn)!==clean(mv.nameEn))reasons.push(`Name is different: employee list "${other.nameEn}", monthly report "${mv.nameEn}"`);
        mismatch('Employee list & monthly report',other,reasons.join('; '),{emp:other,mv});
      } else mismatch('Monthly report',mv,'Not in the employee list');
      continue;
    }
    const reasons=[];
    if(counts[mv.code]>1) reasons.push('Code appears more than once in the monthly report');
    if(state.payrollDuplicates.includes(mv.code))reasons.push('Code appears more than once in the employee list');
    if((emp.si || mv.si) && emp.si !== mv.si)reasons.push(`S.I. number is different: employee list ${emp.si || 'missing'}, monthly report ${mv.si || 'missing'}`);
    if(emp.nameEn && mv.nameEn && clean(emp.nameEn)!==clean(mv.nameEn))reasons.push(`Name is different: employee list "${emp.nameEn}", monthly report "${mv.nameEn}"`);
    if(!hasAccount(emp.bank))reasons.push(emp.bank ? `Bank account is not valid in the employee list: "${emp.bank}"` : 'Bank account is missing in the employee list');
    else if(bankCounts[emp.bank]>1)reasons.push('Same bank account is used by more than one employee in the list');
    if(!emp.nameAr)reasons.push('Arabic name is missing in the employee list');
    if(reasons.length){mismatch('Employee list & monthly report',emp,reasons.join('; '),{emp,mv});continue;}
    state.rows.push(Object.assign({emp,mv,inPayroll:true,inTransfer:true},computeRow(emp,mv)));
  }
  unmatched.forEach(emp=>{
    // not in this month's report: computed on the basic salary with no monthly figures
    if(!claimed.has(emp.code))mismatch('Employee list',emp,'Not in the monthly report (no monthly figures)',{emp,mv:Object.assign({},NO_MONTH,{code:emp.code})});
  });
  // both tables: highest paid salary first; equal salaries keep the list's order
  state.rows.sort((a,b)=>(b.paid-a.paid) || ((a.emp.seq??1e9)-(b.emp.seq??1e9)));
}

const payrollRows = () => state.rows.filter(r=>r.inPayroll);

/* ---------- tables ---------- */
const PAYROLL_COLS = [
  ['الكود', 'Code',                  r => r.emp.code,    'text'],
  ['الاسم بالكامل', 'Employee Name', r => r.emp.nameEn,  'text'],
  ['الوظيفة', 'Title',               r => r.emp.title,   'text'],
  ['الرقم التأميني', 'S.I. No.',     r => r.emp.si,      'text'],
  ['رقم الحساب البنكي', 'Bank Acc. No.', r => r.emp.bank, 'text'],
  ['الأجر الشامل الأساسي', 'Basic Gross Salary', r => r.emp.basic, 'num'],
  ['البدلات', 'Allowances',          r => r.mv.allowances, 'num'],
  ['الحافز', 'Incentive',            r => r.mv.incentive,  'num'],
  ['مكافاة', 'Bonus',                r => r.mv.bonus,      'num'],
  ['تسويات', 'Adjustments',          r => r.mv.adjustments,'num'],
  ['الوقت الإضافي ساعات العمل', 'Overtime Hours', r => r.mv.overtimeHrs, 'num'],
  ['خصم ساعات العمل', 'Deducted Hours', r => r.mv.deductedHrs, 'num'],
  ['السلف المقدمة', 'Advance Loans', r => r.mv.advance,    'num'],
  ['اشتراك النقابة', 'Union Membership', r => r.mv.union,  'num'],
  ['التأمين الطبي الخاص', 'Medical Insurance', r => r.mv.medical, 'num'],
  ['إجمالي الإضافات', 'Total Additions', r => r.additions, 'num'],
  ['الخصومات الكلية', 'Total Deductions', r => r.deductions, 'num'],
  ['الأجر الشامل', 'Gross Salary',   r => r.gross,    'num'],
  ['أجر الاشتراك التأميني', 'S.I. Basic Wage', r => r.emp.siBasic, 'num'],
  ['الأجر الشامل التأميني', 'S.I. Gross Wage', r => r.emp.siGross, 'num'],
  ['حصة الموظف في التأمينات', 'S.I. Emp. Share', r => r.empShare, 'num'],
  ['حصة الشركة في التأمينات', 'S.I. Com. Share', r => r.comShare, 'num'],
  ['إجمالي الراتب الخاضع للضريبة', 'Taxable Salary', r => r.taxable, 'num'],
  ['ض. كسب العمل', 'Salary Tax',     r => r.tax,      'num'],
  ['صندوق الشهداء', 'Martyrs Tax',   r => r.martyrs,  'num'],
  ['صافي الراتب', 'Net Salary',      r => r.net,      'num'],
  ['الراتب النقدي', 'Paid Salary',   r => r.paid,     'num'],
];

const WHOLE_COLUMNS = new Set(['Allowances','Incentive','Bonus','Adjustments','Advance Loans','S.I. Basic Wage','S.I. Gross Wage','Net Salary','Paid Salary']);
const payrollNumber = (value, heading) => WHOLE_COLUMNS.has(heading) ? whole(value) : money(value);

const SUMMED = new Set(PAYROLL_COLS.map((c, i) => i).filter(i => {
  const h = PAYROLL_COLS[i][1];
  return !['Code','Employee Name','Title','S.I. No.','Bank Acc. No.','Taxable Salary'].includes(h);
}));

function renderPayroll(){
  const t = $('tblPayroll');
  t.innerHTML = '';
  const thead = el('thead');
  const hr = el('tr');
  PAYROLL_COLS.forEach(c => {
    const th = el('th');
    th.appendChild(el('span', 'ar', c[0]));
    th.appendChild(el('span', 'en', c[1]));
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  t.appendChild(thead);

  const rows = payrollRows();
  const tb = el('tbody');
  for (const r of rows){
    const tr = el('tr');
    PAYROLL_COLS.forEach(([, head, get, kind]) => {
      const v = get(r);
      const td = el('td', kind === 'num' ? 'n' : null, kind === 'num' ? (v ? payrollNumber(v, head) : '–') : v);
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  }
  t.appendChild(tb);

  const tf = el('tfoot');
  const fr = el('tr');
  PAYROLL_COLS.forEach(([, head, get, kind], i) => {
    if (i === 0){ fr.appendChild(el('td', null, '')); return; }
    if (i === 1){ fr.appendChild(el('td', null, 'Number of Employees')); return; }
    if (i === 2){ fr.appendChild(el('td', 'n', String(rows.length))); return; }
    if (kind === 'num' && SUMMED.has(i)){
      const total = rows.reduce((s, r) => s + (get(r) || 0), 0);
      fr.appendChild(el('td', 'n', total ? payrollNumber(total, head) : '–'));
    } else fr.appendChild(el('td', null, ''));
  });
  tf.appendChild(fr);
  t.appendChild(tf);

  $('payrollCount').textContent = rows.length + ' employees';
}

function transferRows(){
  return state.rows.filter(r=>r.inTransfer && hasAccount(r.emp.bank) && r.emp.nameAr).map((r, i) => ({
    serial: String(i + 1).padStart(2, '0'),
    name: r.emp.nameAr,    // the transfer sheet uses Arabic names only
    bank: r.emp.bank,
    salary: r.paid,
  }));
}

function renderTransfer(){
  const t = $('tblTransfer');
  t.innerHTML = '';
  const thead = el('thead');
  const hr = el('tr');
  ['Serial','Full Name','Account Number','Salary'].forEach(h => hr.appendChild(el('th', null, h)));
  thead.appendChild(hr);
  t.appendChild(thead);

  const tb = el('tbody');
  const rows = transferRows();
  for (const r of rows){
    const tr = el('tr');
    tr.appendChild(el('td', null, r.serial));
    const nm = el('td', 'ar-cell', r.name); nm.dir = 'auto';
    tr.appendChild(nm);
    tr.appendChild(el('td', 'n', r.bank));
    tr.appendChild(el('td', 'n', whole(r.salary)));
    tb.appendChild(tr);
  }
  t.appendChild(tb);

  const tf = el('tfoot');
  const fr = el('tr');
  fr.appendChild(el('td', null, ''));
  fr.appendChild(el('td', 'n', String(rows.length)));
  fr.appendChild(el('td', null, 'Total'));
  fr.appendChild(el('td', 'n', whole(rows.reduce((s, r) => s + r.salary, 0))));
  tf.appendChild(fr);
  t.appendChild(tf);

  $('transferCount').textContent = rows.length + ' employees';
}

/* ---------- exports ---------- */
function monthLabel(){
  const p = (state.month && state.month.period) || '';
  const m = p.match(/to\s+(\d{4})-(\d{2})-\d{2}/);
  if (!m) return 'payroll';
  const names = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  return names[Number(m[2]) - 1] + ' ' + m[1];
}

function styleExport(ws, rowCount, columnCount, headerRows, centered){
  for(let r=0;r<rowCount;r++) for(let c=0;c<columnCount;c++){
    const address=XLSX.utils.encode_cell({r,c});
    const cell=ws[address] || (ws[address]={t:'s',v:''});
    const header=r<headerRows, total=r===rowCount-1;
    cell.s={
      font:{name:'Arial',sz:11,bold:header || total,color:{rgb:header?'FFFFFF':'1A2233'}},
      alignment:{horizontal:header || centered.includes(c)?'center':cell.t==='n'?'right':'left',vertical:'center',wrapText:header},
      fill:{patternType:'solid',fgColor:{rgb:header?'1F5FA9':total?'DCE8F5':r%2?'F3F6FB':'FFFFFF'}},
      border:{bottom:{style:total?'double':'thin',color:{rgb:'D8DEE8'}}}
    };
  }
  ws['!rows']=Array.from({length:rowCount},(_,r)=>({hpt:18}));
}

/* Totals-row cells as live formulas. The range ends at INDEX(col:col,ROW()-1), the row just above
   the total, so rows inserted or deleted anywhere (even right above the total) stay counted.
   The computed value is kept as the cached result so the sheet shows numbers before recalculation. */
function totalCell(ws, r, c, firstDataRow, fn, cached, sourceCol = c){
  const col = XLSX.utils.encode_col(sourceCol);
  const address = XLSX.utils.encode_cell({r, c});
  ws[address] = { t:'n', v:cached, f:`${fn}(${col}${firstDataRow}:INDEX(${col}:${col},ROW()-1))` };
}

function exportPayroll(){
  const rows = payrollRows();
  const aoa = [
    PAYROLL_COLS.map(c => c[0]),
    PAYROLL_COLS.map(c => c[1]),
  ];
  for (const r of rows){
    aoa.push(PAYROLL_COLS.map(([, , get, kind]) => {
      const v = get(r);
      return kind === 'num' ? Number((v || 0).toFixed(2)) : v;
    }));
  }
  const foot = PAYROLL_COLS.map(([, , get, kind], i) => {
    if (i === 1) return 'Number of Employees';
    if (i === 2) return rows.length;
    if (kind === 'num' && SUMMED.has(i))
      return Number(rows.reduce((s, r) => s + (get(r) || 0), 0).toFixed(2));
    return '';
  });
  aoa.push(foot);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const totalRow = aoa.length - 1;   // data starts on Excel row 3 (two heading rows)
  PAYROLL_COLS.forEach(([, , , kind], i) => {
    if (i === 2) totalCell(ws, totalRow, i, 3, 'COUNTA', rows.length, 0);        // number of employees = codes in column A
    else if (kind === 'num' && SUMMED.has(i)) totalCell(ws, totalRow, i, 3, 'SUM', foot[i]);
  });
  for(let row=2;row<aoa.length;row++) PAYROLL_COLS.forEach((col,index)=>{
    const cell=ws[XLSX.utils.encode_cell({r:row,c:index})];
    if(col[3]==='num' && cell && cell.t==='n')cell.z=WHOLE_COLUMNS.has(col[1])?'#,##0':'#,##0.00';
  });
  styleExport(ws, aoa.length, PAYROLL_COLS.length, 2, [0,1,3,4]);
  ws['!cols'] = PAYROLL_COLS.map((c, i) => ({ wch: i === 1 ? 28 : i === 2 ? 24 : 14 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Payroll');
  XLSX.writeFile(wb, `Payroll Sheet - ${monthLabel()}.xlsx`);
  flash('Saved the payroll sheet.');
}

function exportTransfer(){
  const rows = transferRows();
  const aoa = [['Serial','Full Name','Account Number','Salary']];
  for (const r of rows) aoa.push([r.serial, r.name, r.bank, Number(r.salary.toFixed(2))]);
  aoa.push(['', rows.length, 'Total', Number(rows.reduce((s, r) => s + r.salary, 0).toFixed(2))]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const totalRow = aoa.length - 1;   // data starts on Excel row 2
  totalCell(ws, totalRow, 1, 2, 'COUNTA', rows.length);                     // number of employees (names)
  totalCell(ws, totalRow, 3, 2, 'SUM', aoa[totalRow][3]);                   // total salary
  for(let row=1;row<aoa.length;row++){const cell=ws['D'+(row+1)];if(cell && cell.t==='n')cell.z='#,##0';}
  styleExport(ws, aoa.length, 4, 1, [0,1,2]);
  ws['!cols'] = [{ wch: 8 }, { wch: 30 }, { wch: 18 }, { wch: 14 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Transfer');
  XLSX.writeFile(wb, `Transfer Sheet - ${monthLabel()}.xlsx`);
  flash('Saved the transfer sheet.');
}

/* ---------- screen ---------- */
function refresh(){
  const people=Object.keys(state.master);
  $('masterState').textContent=people.length ? `${people.length} employees loaded for this workspace.` : 'Upload the employee list to start.';
  $('masterTools').hidden=!Object.keys(state.uploads).length;
  $('masterDetail').textContent='Temporary only. All data clears when the workspace is refreshed or closed.';
  for(const [key,id] of [['payroll','masterFileState'],['report','reportState']]){
    const file=state.uploads[key];
    $(id).textContent=file ? `${file.name} — ${file.count} employees` : 'No file uploaded.';
  }
  build();
  const ready=state.rows.length>0;
  $('results').hidden=!ready; $('btnPayroll').disabled=!payrollRows().length;
  $('btnTransfer').disabled=!transferRows().length;
  if(ready){renderPayroll();renderTransfer();}
  const table=$('tblMismatch');table.replaceChildren();
  const head=el('thead'),hr=el('tr');
  ['Payroll','Bank transfer','Source','Employee code','Employee name','Account','Reason'].forEach(label=>hr.appendChild(el('th',null,label)));
  head.appendChild(hr);table.appendChild(head);
  const body=el('tbody');
  state.mismatches.forEach(row=>{
    const tr=el('tr'), picked=state.choices[row.key] || {payroll:false,transfer:false};
    for(const [kind,allowed,why] of [
      ['payroll',row.canPayroll,'Not in the employee list, so there is no salary to calculate'],
      ['transfer',row.canTransfer,row.canPayroll?'No valid bank account or Arabic name in the employee list':'Not in the employee list, so there is no salary or account']]){
      const td=el('td','pick'), box=el('input');
      box.type='checkbox'; box.checked=allowed && !!picked[kind]; box.disabled=!allowed;
      box.setAttribute('aria-label',(kind==='payroll'?'Add to payroll sheet: ':'Add to transfer sheet: ')+(row.name||row.code));
      if(!allowed)td.title=why;
      box.addEventListener('change',()=>{
        state.choices[row.key]=Object.assign({payroll:false,transfer:false},state.choices[row.key],{[kind]:box.checked});
        refresh();
      });
      td.appendChild(box);tr.appendChild(td);
    }
    ['source','code','name','bank','reason'].forEach(key=>tr.appendChild(el('td',null,row[key])));
    body.appendChild(tr);
  });
  table.appendChild(body);$('mismatchSection').hidden=!state.mismatches.length;
  $('mismatchCount').textContent=state.mismatches.length+' mismatches';
}

let flashTimer = null;
function flash(msg){
  const n = $('toast');
  n.textContent = msg; n.classList.add('show');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => n.classList.remove('show'), 3200);
}

/* ---------- wiring ---------- */
function hookDrop(dropId, inputId, handler){
  const drop = $(dropId), input = $(inputId);
  const take = async file => {
    if (!file) return;
    drop.classList.add('busy');
    try { await handler(file); }
    catch(e){ flash(e.message); }
    finally { drop.classList.remove('busy'); input.value = ''; }
  };
  input.addEventListener('change', () => take(input.files[0]));
  ['dragenter','dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave','drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => take(e.dataTransfer.files[0]));
}

async function boot(){
  await setupGate();


  hookDrop('dropMaster','fileMaster',async file=>{
    const parsed=readEmployeeList(await readBook(file));
    if(!parsed.count)throw new Error(`No employees found in ${file.name}`);
    state.master=parsed.found;state.payrollDuplicates=parsed.duplicates;
    state.uploads.payroll={name:file.name,count:parsed.count};state.choices={};refresh();
  });
  hookDrop('dropReport','fileReport',async file=>{
    const parsed=readMonthlyReport(await readBook(file));state.month=parsed;
    state.uploads.report={name:file.name,count:parsed.people.length};state.choices={};refresh();
  });

  $('btnPayroll').addEventListener('click', exportPayroll);
  $('btnTransfer').addEventListener('click', exportTransfer);
  $('btnForget').addEventListener('click',()=>{
    state.master={};state.month=null;state.uploads={};state.payrollDuplicates=[];state.choices={};refresh();flash('Uploaded files cleared.');
  });

  refresh();
}

boot().catch(err => flash('Could not start: ' + err.message));

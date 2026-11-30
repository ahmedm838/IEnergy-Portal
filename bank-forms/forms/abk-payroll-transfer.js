/* Payroll Debit Order: wording and paragraph layout from Payroll Debit Order.docx
   (revised 2026-11-29).
   Values flow inline, using the same Arial font as the supplied Word letter. */
window.FORM_DEFS = window.FORM_DEFS || {};

/* The months offered for "مرتبات شهر", in Arabic with Arabic-Indic digits
   (e.g. نوفمبر ٢٠٢٦): two months ahead back to a year ago, newest first. */
const PAYROLL_MONTHS = (() => {
  const names = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
  const digits = n => String(n).replace(/[0-9]/g, d => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  const now = new Date(), out = [];
  for(let k = 2; k >= -12; k--){
    const d = new Date(now.getFullYear(), now.getMonth() + k, 1);
    out.push(names[d.getMonth()] + ' ' + digits(d.getFullYear()));
  }
  return out;
})();

window.FORM_DEFS['payroll-debit-order'] = {
  title:'Payroll Debit Order', bank:'Al Ahli Bank of Kuwait – Egypt', ready:true,
  flowingLetter:true, overlayOnly:true,
  preview:'assets/payroll-debit-order-preview.png', page:{w:595.3,h:841.9}, fontSize:16,
  groups:[{id:'letter',title:'خصم مرتبات — Debit order'}],
  fields:[
    {id:'amount',label:'المبلغ بالأرقام — Amount in figures',group:'letter',latin:true,thousands:true,arabicDigits:true,required:true},
    {id:'amountWords',label:'المبلغ بالحروف — Amount in words',group:'letter',multi:true,wordsOf:'amount',wordsStyle:'bare',required:true},
    {id:'accountNo',label:'رقم الحساب — Account no.',group:'letter',latin:true,arabicDigits:true,required:true},
    {id:'branch',label:'الفرع — Branch',group:'letter',required:true},
    {id:'month',label:'مرتبات شهر — Month',group:'letter',type:'select',options:PAYROLL_MONTHS,required:true},
    {id:'signatory',label:'الاسم — Name of signatory',group:'letter',required:true,fileLabel:true},
    {id:'date',label:'التاريخ — Date',group:'letter',latin:true,arabicDigits:true,today:true,required:true,hint:'dd/mm/yyyy'},
  ],
};
window.FORM_DEFS['payroll-transfer'] = Object.assign(
  Object.create(window.FORM_DEFS['payroll-debit-order']),
  {alias:true,canonicalId:'payroll-debit-order'});

window.payrollLetterHtml = function(values, size = 16){
  const escape = text => String(text || '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const field = id => {
    const f = window.FORM_DEFS['payroll-debit-order'].fields.find(f => f.id === id);
    let value = String(values[id] || '');
    if(f.arabicDigits) value = value.replace(/[0-9]/g, n => '٠١٢٣٤٥٦٧٨٩'[Number(n)]);
    if(id === 'date' && /^[٠-٩0-9]{1,2}\/[٠-٩0-9]{1,2}\/[٠-٩0-9]{4}$/.test(value)){
      return '<span class="date-value" dir="rtl">' + value.split('/').map(part => '<bdi dir="ltr">'+escape(part)+'</bdi>').join('<span>/</span>') + '</span>';
    }
    return '<bdi>' + escape(value || '…………') + '</bdi>';
  };
  const pt = Math.max(7, Math.min(30, Number(size) || 16));
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Payroll Debit Order</title>
  <style>@page{size:210mm 297mm;margin:0}*{box-sizing:border-box}html{background:#fff;color:#000}
  body{font-family:Arial,sans-serif;font-size:${pt}pt;line-height:1.15;margin:36pt;width:523.3pt}
  p{margin:0 0 8pt;white-space:normal;overflow-wrap:anywhere;break-inside:avoid}
  .blank{height:26.4pt;line-height:26.4pt}.center{text-align:center}.double{line-height:2}
  .body{text-align:justify}.sign{width:calc(100% - 324pt);margin-right:324pt;margin-bottom:18pt}
  .signature{line-height:2;margin-bottom:24pt}
  .date-value{display:inline-flex;direction:rtl;unicode-bidi:isolate;white-space:nowrap}
  @media print{html,body{width:210mm}body{margin:0;padding:36pt}}</style></head><body>
  <p class="blank"></p><p class="blank"></p>
  <p class="blank">التاريخ: ${field('date')}</p><p class="blank"></p>
  <p>السادة / البنك الأهلي الكويتي - مصر</p>
  <p class="center">تحية طيبة وبعد،</p>
  <p class="center">&nbsp;</p>
  <p class="double">الحاقاً بعقد المرتبات المبرم بيننا نحن شركة أي انيرجي لصناعة العدادات وبين بنككم الموقر، برجاء التكرم بخصم مبلغ اجمالي قدره (${field('amount')}) فقط (${field('amountWords')}) جنيهاً مصرياً فقط لا غير من حسابنا طرفكم رقم (${field('accountNo')}) فرع (${field('branch')}) وذلك لتحويله لحسابات العاملين بالشركة (كما بالكشف المرفق) كمرتبات شهر (${field('month')}).</p>
  <p class="center double">برجاء التكرم بتحويل المبلغ وإخطارنا بالإشعارات الدالة على ذلك.</p>
  <p class="center double">وتفضلوا بقبول فائق الاحترام والتقدير،</p>
  <p class="sign">الاســم: ${field('signatory')}</p>
  <p class="sign">التاريخ: ${field('date')}</p>
  <p class="sign signature">التوقيع:</p>
  <p class="sign">ختم الشركة:</p>
  </body></html>`;
};

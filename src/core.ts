import Decimal from 'decimal.js'
import {logo} from './branding'
Decimal.set({precision: 40, rounding: Decimal.ROUND_HALF_UP})
export type Customer = {id?: number; name:string; address:string; gstin:string; shipping?:string; contact?:string; phone?:string; email?:string; state?:string; stateCode?:string; terms?:string; creditDays?:string; notes?:string; inactive?:boolean}
export type Item = {name:string; description:string; part:string; hsn:string; qty:string; rate:string; gst:string}
export type Product = Omit<Item,'qty'> & {id?:number}
export const defaults = {company:'M.M INDUSTRIES',address:'No. 9/112, Manali New Town, Tiruvottiyur,\nChennai, Tamil Nadu - 600019, India',mobile:'9025520428',email:'mmindustries2026@gmail.com',gstin:'33ILEPM2497G1ZU',logo,bank:'HDFC Bank Ltd.',holder:'',account:'50200108130101',ifsc:'HDFC0002064',branch:'02064',accountType:'Current',next:40,gst:'18',terms:'',reminderDays:'7',backupRetention:'90',pdfFolder:'',backupFolder:'',printer:''}
export type Settings = typeof defaults
export type Invoice = {id?:number; version?:number; number?:number; numberText?:string; manualRef?:string; source?:'Manual'|'Imported'; notes?:string; taxOverride?:{cgst:number;sgst:number;igst:number}; adjustments?:{charges:number;discount:number;roundOff:number}; voidedAt?:string; voidReason?:string; date:string; due:string; customer:Customer; po:string; dc:string; terms:string; igst:boolean; nonTaxable?:boolean; items:Item[]; company?:Settings}
export const blankCustomer = ():Customer => ({name:'',address:'',gstin:''})
export const blankItem = (gst='18'):Item => ({name:'',description:'',part:'',hsn:'',qty:'1',rate:'',gst})
export const today = () => new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10)
export const numberLabel = (n?:number) => n ? 'INV-'+String(n).padStart(6,'0') : 'DRAFT'
export function parseInvoiceNumber(value:string):number|undefined {
  const match=/^(?:INV-)?(\d{1,9})$/i.exec(value.trim())
  const n=match?Number(match[1]):0
  return n>0?n:undefined
}
export function decimal(value:unknown, label:string, max=999999999, places=4, optional=false) {
  if (optional && value === '') return new Decimal(0)
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value) || value.length>22) throw Error(label+' must be a non-negative number.')
  const d = new Decimal(value)
  if (d.gt(max) || d.decimalPlaces()>places) throw Error(label+' exceeds its allowed range or precision.')
  return d
}
export const minor = (d:Decimal) => {
  const n = d.times(100).toDecimalPlaces(0).toNumber()
  if (!Number.isSafeInteger(n)) throw Error('Amount is too large.')
  return n
}
export function totals(invoice:Pick<Invoice,'items'|'igst'|'nonTaxable'|'taxOverride'|'adjustments'>) {
  const rows = invoice.items.map(i => {
    const base = minor(decimal(i.qty,'Quantity',999999,4,true).times(decimal(i.rate,'Rate',999999999,4,true)))
    const tax = invoice.nonTaxable ? 0 : minor(new Decimal(base).times(decimal(i.gst,'GST',100,2,true)).div(10000))
    const cgst = invoice.igst ? 0 : Math.floor(tax/2)
    return {base,cgst,sgst:invoice.igst?0:tax-cgst,igst:invoice.igst?tax:0}
  })
  const sum = (k:keyof typeof rows[number]) => rows.reduce((n,r)=>n+r[k],0)
  const base=sum('base'), cgst=invoice.taxOverride?.cgst??sum('cgst'), sgst=invoice.taxOverride?.sgst??sum('sgst'), igst=invoice.taxOverride?.igst??sum('igst')
  const total=base+cgst+sgst+igst+(invoice.adjustments?.charges??0)-(invoice.adjustments?.discount??0)+(invoice.adjustments?.roundOff??0)
  if (!Number.isSafeInteger(total)||total<0) throw Error('Invoice total must be non-negative and within the allowed range.')
  return {rows,base,cgst,sgst,igst,total}
}
const indian = new Intl.NumberFormat('en-IN')
export const amount = (n:number) => {
  const paise=BigInt(Math.abs(n))
  return (n<0?'-':'')+indian.format(paise/100n)+'.'+String(paise%100n).padStart(2,'0')
}
const ones='Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' ')
const tens='Zero Ten Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ')
function words(n:number):string {
  if(n<20) return ones[n]
  if(n<100) return tens[Math.floor(n/10)]+(n%10?' '+ones[n%10]:'')
  for(const [unit,label] of [[10000000,'Crore'],[100000,'Lakh'],[1000,'Thousand'],[100,'Hundred']] as const) {
    if(n>=unit) return words(Math.floor(n/unit))+' '+label+(n%unit?' '+words(n%unit):'')
  }
  return ''
}
export const rupees = (n:number) => 'Rupees '+words(Math.floor(n/100))+(n%100?' and '+words(n%100)+' Paise':'')+' Only'
const esc = (v:unknown) => String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const field = (label:string,value:unknown) => value ? '<div><b>'+label+'</b> '+esc(value)+'</div>' : ''
// The PDF window and the live preview both lay out the same 277 mm printable area.
export function fillInvoicePage(sheet:ParentNode) {
  const first=sheet.querySelector<HTMLElement>('.banner')
  const footer=sheet.querySelector<HTMLElement>('.footer')
  const spacer=sheet.querySelector<HTMLTableRowElement>('.spacer')
  if(!first||!footer||!spacer)return
  spacer.hidden=true
  const contentHeight=footer.offsetTop+footer.offsetHeight-first.offsetTop
  const printableHeight=Math.floor(277*96/25.4)-4
  const gap=printableHeight-contentHeight
  if(gap<=0)return
  spacer.style.height=gap+'px'
  spacer.hidden=false
}
export function invoiceHtml(i:Invoice,s:Settings) {
  const t=totals(i)
  const displayedNumber=parseInvoiceNumber(i.numberText??'')??i.number
  const logo=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s.logo)?'<img src="'+s.logo+'" alt="Company logo">':''
  const rates=i.nonTaxable?[]:[...new Set(i.items.map(x=>x.gst).filter(Boolean).map(Number))]
  const heading=i.nonTaxable?'NON-TAXABLE INVOICE':'TAX INVOICE'
  const rateLabel=(split:boolean)=>rates.length===1?' @ '+(rates[0]/(split?2:1))+'%':''
  const row=(name:string,value:number)=>'<tr><td>'+name+'</td><td>'+amount(value)+'</td></tr>'
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${numberLabel(displayedNumber)}</title><style>
  @page{size:A4 portrait;margin:10mm 12mm}*{box-sizing:border-box}html{background:#fff}body{margin:0;color:#222;font:10pt "Times New Roman",serif;overflow-wrap:anywhere}h1{font-size:24pt;margin:0 0 4px;color:#8d1536}strong,b,th{font-weight:700}.banner{margin:0;background:#8d1536;color:#fff;text-align:center;font-size:14pt;padding:7px;border:1px solid #888}
  header{display:grid;grid-template-columns:15% 85%;border:1px solid #888;border-top:0;text-align:center;align-items:stretch}.logo{display:grid;place-items:center;border-right:1px solid #888;padding:8px}img{max-height:80px;max-width:100%;object-fit:contain}.company{padding:7px 12px;line-height:1.35}.address,.desc{white-space:pre-wrap}.meta,.footer{display:grid;grid-template-columns:51% 49%;border:1px solid #888;margin-top:2px}.meta>div+div,.footer>div+div{border-left:1px solid #888}.label,th{background:#f3eeee;color:#8d1536;font-weight:bold;border-bottom:1px solid #888}.label{padding:6px}.fields{line-height:1.45;padding:5px 6px;min-height:82px}
  table{width:100%;border-collapse:collapse;table-layout:fixed}.items{margin-top:2px}.items thead{display:table-header-group}.items td,.items th{border-inline:1px solid #888;padding:7px 5px;vertical-align:top}.items th{border-top:1px solid #888;vertical-align:middle}.items tbody{border-bottom:1px solid #888}.items tr{break-inside:avoid}.items td:first-child,.items td:nth-child(3),.items td:nth-child(4){text-align:center}.items td:nth-child(n+5){text-align:right}.spacer[hidden]{display:none}.spacer td{padding:0}.part{margin-top:2px}.summary{break-inside:avoid}.totals{border-inline:1px solid #888;border-bottom:1px solid #888;display:flex;justify-content:flex-end}.money{width:47%}.money td{border-left:1px solid #888;border-bottom:1px solid #888;padding:6px}.money td+td{text-align:right;width:36%}.money tr:last-child td{border-bottom:0;background:#f3eeee;font-weight:bold}.words{border:1px solid #888;border-top:0;padding:6px;min-height:31px}.footer{margin-top:0;border-top:0;break-inside:avoid;line-height:1.35}.footer>div{padding:6px}.footer .heading{color:#8d1536;font-weight:bold;margin-bottom:3px}.sign{text-align:center;display:flex;flex-direction:column;justify-content:space-between;min-height:86px}
  @media screen{body{padding:10mm calc(12mm + 2px) 10mm 12mm;max-width:210mm;min-height:297mm;margin:auto;background:white}}@media print{body{width:calc(100% - 2px);margin:0 auto 0 0;background:white}*{print-color-adjust:exact}}
  </style></head><body><h2 class="banner">${i.voidedAt?'VOID '+heading:i.number?heading:'INVOICE DRAFT'}</h2><header><div class="logo">${logo}</div><div class="company"><h1>${esc(s.company)}</h1><div class="address">${esc(s.address)}</div><div>${s.mobile?'Mobile: '+esc(s.mobile):''}${s.mobile&&s.email?' &nbsp; ':''}${s.email?'Email: '+esc(s.email):''}</div>${s.gstin?'<strong>GSTIN: '+esc(s.gstin)+'</strong>':''}</div></header>
  <section class="meta"><div><div class="label">BILL TO</div><div class="fields">${field('Customer name:',i.customer.name)}<div class="address">${esc(i.customer.address)}</div>${field('GSTIN:',i.customer.gstin)}</div></div><div><div class="label">INVOICE DETAILS</div><div class="fields">${field('Invoice No.:',numberLabel(displayedNumber))}${field('Invoice Date:',i.date)}${field('Your Order No.:',i.po)}${field('DC No.:',i.dc)}${field('Terms:',i.terms)}${field('Due Date:',i.due)}${field('Voided:',i.voidedAt?.slice(0,10))}${i.nonTaxable?field('Tax treatment:','Non-taxable (No GST)'):''}</div></div></section>
  <table class="items"><colgroup><col style="width:7%"><col style="width:41%"><col style="width:12%"><col style="width:9%"><col style="width:14%"><col style="width:17%"></colgroup><thead><tr><th>S. No.</th><th>Description of Goods / Services</th><th>HSN / SAC</th><th>Qty</th><th>Rate (&#8377;)</th><th>Amount (&#8377;)</th></tr></thead>
  <tbody>${i.items.map((x,k)=>`<tr><td>${k+1}</td><td><b>${esc(x.name)}</b><div class="desc">${esc(x.description)}</div><div class="part">${field('Part No.:',x.part)}${rates.length>1&&x.gst?'GST '+esc(x.gst)+'%':''}</div></td><td>${esc(x.hsn)}</td><td>${esc(x.qty)}</td><td>${decimal(x.rate,'Rate',999999999,4,true).toFixed(Math.max(2,decimal(x.rate,'Rate',999999999,4,true).decimalPlaces()))}</td><td>${amount(t.rows[k].base)}</td></tr>`).join('')}<tr class="spacer" aria-hidden="true" hidden><td></td><td></td><td></td><td></td><td></td><td></td></tr></tbody></table>
  <section class="summary"><div class="totals"><table class="money">${row('Sub Total',t.base)}${i.nonTaxable?row('GST (not charged)',0):i.igst?row('IGST'+rateLabel(false),t.igst):row('CGST'+rateLabel(true),t.cgst)+row('SGST'+rateLabel(true),t.sgst)}${row('Grand Total (&#8377;)',t.total)}</table></div><div class="words"><b>Total Amount (Rupees in Words):</b> ${rupees(t.total)}</div></section>
  <footer class="footer"><div><div class="heading">Payment Details</div>${field('Bank:',s.bank)}${field('Account Holder:',s.holder)}${field('Account No.:',s.account)}${field('IFSC:',s.ifsc)}${field('Account Type:',s.accountType)}${field('Branch Code:',s.branch)}</div><div class="sign"><div class="heading">For ${esc(s.company)}</div><b>Authorised Signatory</b></div></footer></body></html>`
}

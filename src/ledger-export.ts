import ExcelJS from 'exceljs'
import type {Settings} from './core'
import {amount} from './core'
import {add,dateIn,displayDate,label} from './ledger-model'
import type {CompanyLedger} from './ledger-model'

const headers=['Date','Invoice','DC number','Part number','Part name','Quantity','Rate (INR)','Taxable (INR)','CGST (INR)','SGST (INR)','IGST (INR)','Total (INR)','Received (INR)','Balance (INR)','Due date','Status','Source']
const inr=(value:number)=>value/100
const cellDate=(value:string)=>value?new Date(value+'T00:00:00Z'):null
const fill={type:'pattern' as const,pattern:'solid' as const,fgColor:{argb:'FF182B45'}}
const periodLabel=(ledger:CompanyLedger)=>[displayDate(ledger.period.from)||'Beginning',displayDate(ledger.asOf)].join(' to ')

export async function workbook(ledgers:CompanyLedger[],variant:string,settings:Settings){
 const book=new ExcelJS.Workbook()
 book.creator=settings.company
 const names=new Set<string>()
 for(const ledger of ledgers){
   const base=ledger.company.name.replace(/[\\/*?:\[\]]/g,' ').trim().replace(/^'+|'+$/g,'')||'Company'
   let name=base.slice(0,31),n=1
   while(names.has(name.toLowerCase())||name.toLowerCase()==='history'){const suffix=' '+(++n);name=base.slice(0,31-suffix.length)+suffix}
   names.add(name.toLowerCase())
   const payments=variant==='payments'
   const columns=payments?['Payment date','Method','Reference','State','Amount (INR)','Allocated (INR)','Notes']:headers
   const sheet=book.addWorksheet(name,{views:[{state:'frozen',ySplit:7}],pageSetup:{paperSize:9,orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0}})
   sheet.mergeCells(1,1,1,columns.length)
   sheet.getCell('A1').value=ledger.company.name
   sheet.getCell('A1').font={bold:true,size:18,color:{argb:'FFFFFFFF'}}
   sheet.getCell('A1').fill=fill
   const joined=(index:number,value:string)=>{sheet.mergeCells(index,1,index,columns.length);sheet.getCell(index,1).value=value}
   joined(2,ledger.company.address)
   joined(3,[ledger.company.gstin,ledger.company.contact,ledger.company.phone,ledger.company.email].filter(Boolean).join(' · '))
   joined(4,periodLabel(ledger))
   joined(5,'Period opening ₹'+amount(ledger.periodOpening)+'   ·   Outstanding ₹'+amount(ledger.outstanding)+'   ·   Advance / credit ₹'+amount(ledger.advance))
   sheet.getRow(7).values=columns
   sheet.getRow(7).eachCell(cell=>{cell.fill=fill;cell.font={bold:true,color:{argb:'FFFFFFFF'}}})
   sheet.getRow(7).height=24
   const moneyColumns=payments?[5,6]:[7,8,9,10,11,12,13,14]
   const start=8
   if(payments){
     for(const r of ledger.paymentRows.filter(r=>dateIn(r.date,ledger.period))){
       sheet.addRow([cellDate(r.date),r.method,r.reference,r.displayState,inr(r.displayState==='confirmed'?r.amount:0),inr(r.used),r.note])
     }
   }else{
     for(const r of ledger.invoices.filter(r=>variant==='outstanding'?r.balance>0:dateIn(r.invoice.date,ledger.period))){
       const i=r.invoice
       for(const [index,item] of i.items.entries()){
         const tax=r.tax.rows[index]
         const override=i.taxOverride
         sheet.addRow([cellDate(i.date),label(i),i.dc,item.part,item.name||item.description,Number(item.qty),Number(item.rate),
           !r.cancelled?inr(i.nonTaxable?0:tax.base):null,!r.cancelled?inr(override?(index===0?override.cgst:0):tax.cgst):null,
           !r.cancelled?inr(override?(index===0?override.sgst:0):tax.sgst):null,!r.cancelled?inr(override?(index===0?override.igst:0):tax.igst):null,index===0&&!r.cancelled?inr(i.total):null,
           index===0&&!r.cancelled?inr(r.received):null,index===0?inr(r.balance):null,cellDate(i.due),
           r.overdue?r.status+' / Overdue':r.status,i.source??'Automatic'])
       }
     }
   }
   const end=sheet.rowCount
   sheet.autoFilter={from:{row:7,column:1},to:{row:Math.max(7,end),column:columns.length}}
   for(let n=start;n<=end;n++){
     const row=sheet.getRow(n)
     row.getCell(1).numFmt='dd/mm/yyyy'
     if(!payments)row.getCell(15).numFmt='dd/mm/yyyy'
     for(const c of moneyColumns)row.getCell(c).numFmt='₹ #,##,##0.00'
     const status=row.getCell(payments?4:16)
     const value=String(status.value)
     const color=value.includes('Overdue')?'FF842438':value==='Paid'||value==='confirmed'?'FF20603C':value==='Partial'?'FF8A590B':'FF536276'
     status.font={color:{argb:color},bold:true}
   }
   const total=sheet.addRow(['Column totals'])
   total.font={bold:true}
   for(const c of moneyColumns.filter(c=>payments||c>7)){
     const column=sheet.getColumn(c).letter
     total.getCell(c).value=end>=start?{formula:'SUM('+column+start+':'+column+end+')',result:add(Array.from({length:end-start+1},(_,n)=>Number(sheet.getCell(start+n,c).value??0)))}:0
     total.getCell(c).numFmt='₹ #,##,##0.00'
   }
   for(const [index,title] of columns.entries())sheet.getColumn(index+1).width=index===(payments?6:4)?34:Math.max(15,title.length+3)
   sheet.pageSetup.printTitlesRow='7:7'
   if(!payments&&variant==='ledger'){
     sheet.addRow([])
     const balanceHeading=sheet.addRow(['Opening balance movements'])
     balanceHeading.font={bold:true}
     for(const entry of ledger.openings.filter(o=>dateIn(o.date,ledger.period))){
       const movement=sheet.addRow([cellDate(entry.date),entry.amount<0?'Credit':'Debit',entry.note,inr(entry.amount)])
       movement.getCell(1).numFmt='dd/mm/yyyy'
       movement.getCell(4).numFmt='₹ #,##,##0.00'
     }
   }
 }
 if(!ledgers.length)book.addWorksheet('Company ledger').getCell('A1').value='No companies in this export.'
 return Buffer.from(await book.xlsx.writeBuffer())
}
const esc=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const money=(n:number)=>'₹'+amount(n)
const row=(values:unknown[])=>'<tr>'+values.map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>'
const table=(head:string[],rows:string)=>'<table><thead><tr>'+head.map(v=>'<th>'+esc(v)+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table>'
export function statement(ledger:CompanyLedger,variant:string,settings:Settings){
 const receiptKey=variant.startsWith('receipt:')?Number(variant.slice(8)):null
 const selected=receiptKey===null?undefined:ledger.paymentRows.find(r=>r.id===Math.abs(receiptKey)&&r.legacy===(receiptKey<0))
 if(receiptKey!==null&&!selected)throw Error('Payment receipt could not be found for this statement.')
 const title=selected?'Payment receipt':variant==='outstanding'?'Outstanding statement':'Company ledger statement'
 const logo=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(settings.logo)?'<img src="'+settings.logo+'" alt="Company logo">':''
 const invoices=ledger.invoices.filter(r=>variant==='outstanding'?r.balance>0:dateIn(r.invoice.date,ledger.period))
 const payments=ledger.paymentRows.filter(r=>dateIn(r.date,ledger.period))
 const sections=selected
   ?table(['Date','Method','Reference','State','Amount','Allocated'],row([displayDate(selected.date),selected.method,selected.reference,selected.displayState,money(selected.amount),money(selected.used)]))
   :'<section><h2>Invoice transactions</h2>'+table(['Date','Invoice','Parts','Total','Received','Balance','Due date','Status'],invoices.map(r=>row([displayDate(r.invoice.date),label(r.invoice),r.invoice.items.map(i=>i.name||i.description).join(', '),money(r.invoice.total),money(r.received),money(r.balance),displayDate(r.invoice.due),r.overdue?r.status+' / Overdue':r.status])).join(''))+'</section>'+
    (variant==='outstanding'?'':'<section><h2>Payment transactions</h2>'+table(['Date','Method','Reference','State','Amount'],payments.map(r=>row([displayDate(r.date),r.method,r.reference,r.displayState,money(r.amount)])).join(''))+'</section>')+
    (variant==='ledger'&&ledger.openings.length?'<section><h2>Opening balance movements</h2>'+table(['Date','Type','Amount','Notes'],ledger.openings.filter(o=>dateIn(o.date,ledger.period)).map(o=>row([displayDate(o.date),o.amount<0?'Credit':'Debit',money(Math.abs(o.amount)),o.note])).join(''))+'</section>':'')+
    '<section><h2>Tax and balances</h2>'+table(['Opening for period','Taxable sales','CGST','SGST','IGST','Outstanding','Advance / credit','Net closing balance'],row([signedMoney(ledger.periodOpening),money(ledger.taxable),money(ledger.cgst),money(ledger.sgst),money(ledger.igst),money(ledger.outstanding),money(ledger.advance),signedMoney(ledger.outstanding-ledger.advance)]))+'</section>'
 return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${esc(title)}</title><style>
 @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}body{margin:0;font:10pt Arial,sans-serif;color:#182b45;overflow-wrap:anywhere}header{display:flex;gap:18px;border-bottom:2px solid #8d1536;padding:0 0 10px}img{width:58px;height:58px;object-fit:contain}h1,h2,p{margin:0 0 7px}h1{font-size:20pt}h2{font-size:13pt;margin-top:13px;break-after:avoid}p{white-space:pre-line}table{border-collapse:collapse;table-layout:fixed;width:100%;margin-bottom:12px}thead{display:table-header-group;background:#182b45;color:white}th,td{padding:6px;border:1px solid #d6dbe2;text-align:left;vertical-align:top}tr{break-inside:avoid}footer{text-align:right;margin-top:26px;break-inside:avoid}@media screen{body{max-width:1080px;margin:auto;padding:24px}}@media print{*{print-color-adjust:exact}}
 </style></head><body><header>${logo}<div><h1>${esc(settings.company)}</h1><p>${esc(settings.address)}</p></div></header><h2>${esc(title)}</h2><p><b>${esc(ledger.company.name)}</b> · ${esc(periodLabel(ledger))}</p><p>${esc(ledger.company.address)} ${esc(ledger.company.gstin)} ${esc(ledger.company.contact)} ${esc(ledger.company.phone)}</p>${sections}<footer>Authorised Signatory</footer></body></html>`
}
function signedMoney(n:number){return n<0?'-'+money(-n):money(n)}

import {numberLabel,totals,today} from './core'
import type {Customer,Invoice} from './core'
import type {Stored} from './db'

export type Receipt={id:number;company_id:number;date:string;amount:number;method:string;reference:string;bank:string;cheque:string;note:string;state:string}
export type Allocation={id:number;receipt_id:number;invoice_id:number|null;opening_id:number|null;amount:number;date:string;reversed_on:string|null}
export type CreditAllocation=Omit<Allocation,'receipt_id'> & {credit_id:number}
export type Opening={id:number;company_id:number;date:string;amount:number;note:string}
export type LegacyPayment={id:number;company_id:number;invoice_id:number;date:string;amount:number;note:string;reversed_on:string|null;reason:string|null}
export type Event={id:number;company_id:number|null;kind:string;record_id:number;at:string;data:{day?:string;reason?:string}}
export type LedgerSnapshot={receipts:Receipt[];allocations:Allocation[];credits:CreditAllocation[];openings:Opening[];legacy:LegacyPayment[];events:Event[];revisions:{invoice_id:number;changed_at:string;data:Stored}[]}
export const emptyLedger:LedgerSnapshot={receipts:[],allocations:[],credits:[],openings:[],legacy:[],events:[],revisions:[]}
export type Company=Customer & {id:number}
export type LedgerInput={customers:Company[];invoices:Stored[];ledger:LedgerSnapshot}
export type Period={from:string;to:string}
export const label=(i:Pick<Invoice,'manualRef'|'number'>)=>i.manualRef||numberLabel(i.number)
export const displayDate=(date:string)=>date?date.split('-').reverse().join('/'):''
export const dateIn=(date:string,period:Period)=>Boolean(date&&(!period.from||date>=period.from)&&(!period.to||date<=period.to))
export const paymentMethods=['Cash','UPI','NEFT','RTGS','IMPS','Cheque','Bank Transfer','Other']
export const add=(values:number[])=>values.reduce((a,b)=>a+b,0)
export const duration=(from:string,to:string)=>Math.max(0,Math.floor((Date.parse(to)-Date.parse(from))/86400000))
export type BalanceRow={key:number;kind:'invoice'|'opening';date:string;label:string;balance:number}
export function companyLedger(input:LedgerInput,company:Company,period:Period,asOf=period.to||today()){
  const {ledger}=input
  const priorById=new Map<number,Stored>()
  for(const revision of ledger.revisions)if(revision.changed_at.slice(0,10)>asOf&&!priorById.has(revision.invoice_id))priorById.set(revision.invoice_id,revision.data)
  const own=input.invoices.map(i=>priorById.get(i.id)??i).filter(i=>i.customer.id===company.id&&i.number&&i.date<=asOf)
  const events=ledger.events.filter(e=>e.company_id===company.id)
  const receipts=ledger.receipts.filter(r=>r.company_id===company.id&&r.date<=asOf)
  const legacy=ledger.legacy.filter(r=>r.company_id===company.id&&r.date<=asOf)
  const openings=ledger.openings.filter(r=>r.company_id===company.id&&r.date<=asOf)
  const stateAt=(r:Receipt)=>{
    const cleared=events.find(e=>e.record_id===r.id&&e.kind==='Cheque cleared')
    const bounced=events.find(e=>e.record_id===r.id&&e.kind==='Cheque bounced')
    const reversed=events.find(e=>e.record_id===r.id&&e.kind==='Payment reversed'&&!(e.data as {legacy?:boolean}).legacy)
    if(reversed?.data.day&&reversed.data.day<=asOf)return 'reversed'
    if(bounced?.data.day&&bounced.data.day<=asOf)return 'bounced'
    if(cleared?.data.day&&cleared.data.day>asOf||!cleared&&bounced?.data.day&&bounced.data.day>asOf)return 'pending'
    if(bounced?.data.day&&bounced.data.day>asOf)return 'confirmed'
    return r.state==='reversed'?'confirmed':r.state
  }
  const confirmed=receipts.filter(r=>stateAt(r)==='confirmed')
  const activeLegacy=legacy.filter(r=>!r.reversed_on||r.reversed_on>asOf)
  const confirmedIds=new Set(confirmed.map(r=>r.id))
  const allocations=ledger.allocations.filter(a=>confirmedIds.has(a.receipt_id)&&a.date<=asOf&&(!a.reversed_on||a.reversed_on>asOf))
  const awaiting=receipts.filter(r=>stateAt(r)==='pending')
  const paidByInvoice=new Map<number,number>()
  const paidByOpening=new Map<number,number>()
  const usedByReceipt=new Map<number,number>()
  const accumulate=(map:Map<number,number>,key:number,value:number)=>map.set(key,(map.get(key)??0)+value)
  for(const a of allocations){
    if(a.invoice_id!==null)accumulate(paidByInvoice,a.invoice_id,a.amount)
    if(a.opening_id!==null)accumulate(paidByOpening,a.opening_id,a.amount)
    accumulate(usedByReceipt,a.receipt_id,a.amount)
  }
  const ownCreditIds=new Set(openings.filter(o=>o.amount<0).map(o=>o.id))
  const creditAllocations=ledger.credits.filter(a=>ownCreditIds.has(a.credit_id)&&a.date<=asOf&&(!a.reversed_on||a.reversed_on>asOf))
  for(const a of creditAllocations){
    if(a.invoice_id!==null)accumulate(paidByInvoice,a.invoice_id,a.amount)
    if(a.opening_id!==null)accumulate(paidByOpening,a.opening_id,a.amount)
  }
  for(const r of activeLegacy)accumulate(paidByInvoice,r.invoice_id,r.amount)
  const invoices=own.map(i=>{
    const cancelled=Boolean(i.voidedAt&&i.voidedAt.slice(0,10)<=asOf)
    const received=paidByInvoice.get(i.id)??0, balance=cancelled?0:Math.max(0,i.total-received)
    const overdue=Boolean(balance&&i.due&&i.due<asOf)
    return {invoice:i,received,balance,overdue,cancelled,status:cancelled?'Cancelled':balance===0?'Paid':received?'Partial':'Pending',tax:totals(i)}
  })
  const active=invoices.filter(r=>!r.cancelled)
  const inPeriod=active.filter(r=>dateIn(r.invoice.date,period))
  const pending:BalanceRow[]=[
    ...active.filter(r=>r.balance>0).map(r=>({key:r.invoice.id,kind:'invoice' as const,date:r.invoice.date,label:label(r.invoice),balance:r.balance})),
    ...openings.filter(o=>o.amount>(paidByOpening.get(o.id)??0)).map(o=>({key:o.id,kind:'opening' as const,date:o.date,label:'Opening balance',balance:o.amount-(paidByOpening.get(o.id)??0)}))
  ].sort((a,b)=>a.date.localeCompare(b.date)||a.key-b.key)
  const paymentRows=[
    ...receipts.map(r=>({...r,legacy:false,displayState:stateAt(r),used:usedByReceipt.get(r.id)??0,effectiveDate:events.find(e=>e.kind==='Cheque cleared'&&e.record_id===r.id)?.data.day??r.date})),
    ...legacy.map(r=>({...r,method:'Other',reference:'',bank:'',cheque:'',legacy:true,displayState:r.reversed_on&&r.reversed_on<=asOf?'reversed':'confirmed',used:r.amount,effectiveDate:r.date}))
  ].sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id)
  const confirmedPeriod=paymentRows.filter(r=>r.displayState==='confirmed'&&dateIn(r.effectiveDate,period))
  const billed=add(inPeriod.map(r=>r.invoice.total))
  const received=add(confirmedPeriod.map(r=>r.amount))
  const outstanding=add(pending.map(r=>r.balance))
  const advance=add(confirmed.map(r=>r.amount-(usedByReceipt.get(r.id)??0)))+add(openings.filter(o=>o.amount<0).map(o=>-o.amount))-add(creditAllocations.map(a=>a.amount))
  const pastCharges=add(active.filter(r=>period.from&&r.invoice.date<period.from).map(r=>r.invoice.total))
  const pastOpening=add(openings.filter(o=>period.from&&o.date<period.from).map(o=>o.amount))
  const pastReceipts=add(paymentRows.filter(r=>r.displayState==='confirmed'&&period.from&&r.effectiveDate<period.from).map(r=>r.amount))
  const opening=add(openings.map(o=>o.amount))
  return {company,asOf,period,invoices,paymentRows,allocations,creditAllocations,openings,events,pending,awaiting,billed,received,outstanding,advance,opening,
    periodOpening:pastCharges+pastOpening-pastReceipts,
    overdue:add(active.filter(r=>r.overdue).map(r=>r.balance)),
    taxable:add(inPeriod.filter(r=>!r.invoice.nonTaxable).map(r=>r.tax.base)),
    cgst:add(inPeriod.map(r=>r.tax.cgst)),sgst:add(inPeriod.map(r=>r.tax.sgst)),igst:add(inPeriod.map(r=>r.tax.igst)),
    lastDate:[...own.map(i=>i.date),...paymentRows.map(p=>p.date),...openings.map(o=>o.date)].sort().at(-1)??''}
}
export type CompanyLedger=ReturnType<typeof companyLedger>

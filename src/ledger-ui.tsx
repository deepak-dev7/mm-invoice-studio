import React,{useState} from 'react'
import {amount,blankItem,decimal,minor,totals,today} from './core'
import type {Item,Settings} from './core'
import type {Stored} from './db'
import {companyLedger,displayDate,label} from './ledger-model'
import type {Company,LedgerInput} from './ledger-model'

type Props={data:LedgerInput;settings:Settings;companyId?:number;select:(id?:number)=>void;
  invoke:<T=unknown>(action:string,...args:unknown[])=>Promise<T>;refresh:()=>Promise<unknown>;
  open:(invoice:Stored)=>void;create:(company:Company)=>void;editCompany:()=>void}
const money=(paise:number)=>'₹'+amount(paise)
const filters=['All','Paid','Pending','Partial'] as const
type Filter=typeof filters[number]
const newEntry=()=>({reference:'',date:today(),dc:'',tax:'none',received:'',paymentDate:today(),notes:''})
const newPayment=()=>({amount:'',date:today(),note:''})
function Input({label,value,onChange,type='text',required=false}:{label:string;value:string;onChange:(s:string)=>void;type?:string;required?:boolean}){
  return <label>{label}<input type={type} step={type==='number'?'any':undefined} value={value} onChange={e=>onChange(e.target.value)} required={required}/></label>
}
export function LedgerScreen({data,settings,companyId,select,invoke,refresh,open,create,editCompany}:Props){
  const company=data.customers.find(c=>c.id===companyId)
  const ledger=company?companyLedger(data,company,{from:'',to:''}):undefined
  const [filter,setFilter]=useState<Filter>('All')
  const [form,setForm]=useState<'entry'|'payment'|'history'>()
  const [entry,setEntry]=useState(newEntry)
  const [items,setItems]=useState<Item[]>([blankItem(settings.gst)])
  const [editing,setEditing]=useState<Stored>()
  const [selected,setSelected]=useState<number>()
  const [payment,setPayment]=useState(newPayment)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState<{message:string;error:boolean}>()
  const rows=ledger?.invoices.filter(r=>filter==='All'||r.status===filter).sort((a,b)=>b.invoice.date.localeCompare(a.invoice.date)||b.invoice.id-a.invoice.id)??[]
  const chosen=ledger?.invoices.find(r=>r.invoice.id===selected)
  const changedTaxMode=Boolean(editing&&entry.tax!==(editing.nonTaxable?'none':editing.igst?'igst':'local'))
  const paidInvoiceIds=new Set([
    ...data.ledger.legacy.map(p=>p.invoice_id),...data.ledger.allocations.map(p=>p.invoice_id),...data.ledger.credits.map(p=>p.invoice_id)
  ])
  const info=(message:string,error=false)=>setNotice({message,error})
  async function run(work:()=>Promise<void>){
    if(busy)return
    setBusy(true);setNotice(undefined)
    try{await work()}catch(error){info(error instanceof Error?error.message:String(error),true)}finally{setBusy(false)}
  }
  function choose(id?:number){
    select(id);setForm(undefined);setSelected(undefined);setFilter('All');setNotice(undefined)
  }
  function startEntry(invoice?:Stored){
    setNotice(undefined);setEditing(invoice);setForm('entry')
    setItems(invoice?.items??[blankItem(settings.gst)])
    setEntry(invoice?{...newEntry(),reference:invoice.manualRef??'',date:invoice.date,dc:invoice.dc,
      tax:invoice.nonTaxable?'none':invoice.igst?'igst':'local',notes:invoice.notes??''}:newEntry())
  }
  function startPayment(id:number){
    setNotice(undefined);setSelected(id);setPayment(newPayment());setForm('payment')
  }
  function saveEntry(){
    if(!company)return
    void run(async()=>{
      await invoke('save',{
        ...editing,customer:company,date:entry.date,due:editing?.due??'',manualRef:entry.reference,dc:entry.dc,
        po:editing?.po??'',terms:company.terms??'',notes:entry.notes,items,clearOverride:changedTaxMode,igst:entry.tax==='igst',nonTaxable:entry.tax==='none',
        initialPayment:!editing&&Number(entry.received)>0?{amount:entry.received,date:entry.paymentDate,method:'Other',reference:''}:undefined
      },editing?'revise':'manual',editing?'Corrected in company ledger':undefined)
      await refresh();setForm(undefined);setFilter('All');info('Entry saved.')
    })
  }
  function savePayment(){
    if(!company||!chosen)return
    void run(async()=>{
      await invoke('receipt',company.id,{...payment,method:'Other',mode:'manual',allocations:[{kind:'invoice',key:chosen.invoice.id,amount:payment.amount}]})
      await refresh();setForm(undefined);setFilter('All');info('Payment saved.')
    })
  }
  function reverse(kind:'legacy'|'receipt'|'credit',id:number,allocation?:number){
    if(!window.confirm('Reverse this payment allocation? The payment record will stay in history.'))return
    void run(async()=>{
      await invoke('paymentAction',id,{action:kind==='legacy'?'reverse-legacy':kind==='credit'?'reverse-credit':'unallocate',
        allocation,date:today(),reason:'Reversed from company ledger'})
      await refresh();info('Payment allocation reversed.')
    })
  }
  function output(mode:'xlsx'|'pdf'){
    if(!company)return
    void run(async()=>{if(await invoke('ledgerOutput',mode,company.id,{from:'',to:''},'ledger'))info('Export saved.')})
  }
  let total:number|undefined
  let enteredPaymentValid=true
  try{
    total=totals({items,igst:entry.tax==='igst',nonTaxable:entry.tax==='none',taxOverride:changedTaxMode?undefined:editing?.taxOverride,adjustments:editing?.adjustments}).total
    if(!editing&&entry.received){
      try {enteredPaymentValid=minor(decimal(entry.received,'Amount paid',999999999,2))<=total}
      catch {enteredPaymentValid=false}
    }
  }catch{total=undefined}
  return <div className="simple-ledger">
    <div className="panel padded simple-ledger-top">
      <label>Company<select aria-label="Company" value={companyId??''} disabled={busy} onChange={e=>choose(Number(e.target.value)||undefined)}>
        <option value="">Select company</option>
        {[...data.customers].sort((a,b)=>a.name.localeCompare(b.name)).map(c=><option key={c.id} value={c.id}>{c.name}{c.inactive?' (Archived)':''}</option>)}
      </select></label>
      {company?<div className="actions"><button className="primary" disabled={busy||company.inactive} onClick={()=>startEntry()}>+ Add entry</button>
        <button disabled={busy||company.inactive} onClick={()=>create(company)}>Create invoice</button></div>:<button onClick={editCompany}>+ Add company</button>}
    </div>
    {notice&&<div className={'notice '+(notice.error?'error':'')} role={notice.error?'alert':'status'}>{notice.message}</div>}
    {company&&form==='entry'&&<section className="panel padded">
      <div className="panel-head"><h2>{editing?'Edit entry':'Add entry'}</h2><button disabled={busy} onClick={()=>setForm(undefined)}>Cancel</button></div>
      <form onSubmit={e=>{e.preventDefault();saveEntry()}}>
        <fieldset disabled={busy||Boolean(editing?.voidedAt)}>
          <div className="ledger-fields">
            <Input label="Invoice number" required value={entry.reference} onChange={reference=>setEntry({...entry,reference})}/>
            <Input label="Invoice date" type="date" required value={entry.date} onChange={date=>setEntry({...entry,date})}/>
            <Input label="DC number" value={entry.dc} onChange={dc=>setEntry({...entry,dc})}/>
            <label>Tax treatment<select aria-label="Tax treatment" value={entry.tax} onChange={e=>setEntry({...entry,tax:e.target.value})}>
              <option value="none">Non-taxable (No GST)</option><option value="local">CGST + SGST</option><option value="igst">IGST</option>
            </select></label>
          </div>
          {items.map((item,index)=><div className="ledger-fields ledger-item" key={index}>
            {([['name','Part name','text'],['part','Part number','text'],['qty','Quantity','number'],['rate','Rate','number'],['gst','GST %','number']] as const)
              .filter(([key])=>key!=='gst'||entry.tax!=='none').map(([key,title,type])=><Input key={key} label={title} type={type} value={item[key]}
                required={key==='name'||key==='qty'||key==='rate'} onChange={value=>setItems(items.map((row,n)=>n===index?{...row,[key]:value}:row))}/>)}
            {items.length>1&&<button type="button" onClick={()=>setItems(items.filter((_,n)=>n!==index))}>Remove part</button>}
          </div>)}
          <div className="actions"><button type="button" disabled={items.length>=300} onClick={()=>setItems([...items,blankItem(settings.gst)])}>+ Add part</button></div>
          <div className="ledger-fields">
            {!editing&&<Input label="Amount already paid" type="number" value={entry.received} onChange={received=>setEntry({...entry,received})}/>}
            {!editing&&Number(entry.received)>0&&<Input label="Payment date" required type="date" value={entry.paymentDate} onChange={paymentDate=>setEntry({...entry,paymentDate})}/>}
            <Input label="Notes" value={entry.notes} onChange={notes=>setEntry({...entry,notes})}/>
          </div>
          <div className="actions"><button className="primary" disabled={total===undefined||!enteredPaymentValid}>Save entry</button><strong>Total {total===undefined?'—':money(total)}</strong></div>
          {!enteredPaymentValid&&<p role="alert">Enter a valid amount paid, up to the entry total.</p>}
        </fieldset>
      </form>
    </section>}
    {company&&form==='payment'&&chosen&&<section className="panel padded">
      <div className="panel-head"><h2>Record payment · {label(chosen.invoice)}</h2><button disabled={busy} onClick={()=>setForm(undefined)}>Cancel</button></div>
      <form onSubmit={e=>{e.preventDefault();savePayment()}}><div className="ledger-fields">
        <Input label="Amount received" type="number" required value={payment.amount} onChange={amount=>setPayment({...payment,amount})}/>
        <Input label="Payment date" type="date" required value={payment.date} onChange={date=>setPayment({...payment,date})}/>
        <Input label="Notes or reference" value={payment.note} onChange={note=>setPayment({...payment,note})}/>
      </div><div className="actions"><button className="primary" disabled={busy}>Save payment</button><span>Maximum {money(chosen.balance)}</span></div></form>
    </section>}
    {company&&form==='history'&&chosen&&<section className="panel padded">
      <div className="panel-head"><h2>Payments · {label(chosen.invoice)}</h2><button disabled={busy} onClick={()=>setForm(undefined)}>Close</button></div>
      {data.ledger.legacy.filter(r=>r.invoice_id===chosen.invoice.id).map(r=><div className="record" key={'legacy-'+r.id}><span>{displayDate(r.date)} · {money(r.amount)} · {r.note}{r.reversed_on?' · Reversed':''}</span>{!r.reversed_on&&<button disabled={busy} onClick={()=>reverse('legacy',r.id)}>Reverse</button>}</div>)}
      {data.ledger.allocations.filter(r=>r.invoice_id===chosen.invoice.id).map(r=><div className="record" key={'receipt-'+r.id}><span>{displayDate(r.date)} · {money(r.amount)}{r.reversed_on?' · Reversed':''}</span>{!r.reversed_on&&<button disabled={busy} onClick={()=>reverse('receipt',r.receipt_id,r.id)}>Reverse</button>}</div>)}
      {data.ledger.credits.filter(r=>r.invoice_id===chosen.invoice.id).map(r=><div className="record" key={'credit-'+r.id}><span>{displayDate(r.date)} · {money(r.amount)} · Opening credit{r.reversed_on?' · Reversed':''}</span>{!r.reversed_on&&<button disabled={busy} onClick={()=>reverse('credit',r.credit_id,r.id)}>Reverse</button>}</div>)}
    </section>}
    <section className="panel">
      <div className="panel-head"><h2>Payment list</h2>{company&&<div className="actions" aria-label="Payment status filter">
        {filters.map(option=><button key={option} aria-pressed={filter===option} className={filter===option?'primary':''} onClick={()=>setFilter(option)}>{option}</button>)}
      </div>}</div>
      {!company?<p className="empty">Select a company to view its entries and payments.</p>:rows.length?
      <div className="table-scroll"><table><thead><tr><th>Date</th><th>Invoice</th><th>Part</th><th className="right">Total</th><th className="right">Paid</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      {rows.map(row=><tr key={row.invoice.id}>
        <td>{displayDate(row.invoice.date)}</td><td><strong>{label(row.invoice)}</strong></td><td>{row.invoice.items.map(i=>i.name||i.description).filter(Boolean).join(', ')}</td>
        <td className="right num">{money(row.invoice.total)}</td><td className="right num">{money(row.received)}</td><td><span className={'badge '+row.status.toLowerCase()}>{row.status}</span></td>
        <td><div className="actions">{row.balance>0&&<button className="plain" onClick={()=>startPayment(row.invoice.id)}>Record payment</button>}
          <button className="plain" onClick={()=>row.invoice.manualRef?startEntry(row.invoice):open(row.invoice)}>{row.invoice.manualRef?(row.cancelled?'View entry':'Edit entry'):'Open invoice'}</button>
          {paidInvoiceIds.has(row.invoice.id)&&
            <button className="plain" onClick={()=>{setSelected(row.invoice.id);setForm('history')}}>Payments</button>}</div></td>
      </tr>)}</tbody></table></div>:<p className="empty">No {filter==='All'?'entries':filter.toLowerCase()+' entries'} for this company.</p>}
    </section>
    {company&&<div className="actions simple-ledger-exports"><button disabled={busy} onClick={()=>output('xlsx')}>Export Excel</button><button disabled={busy} onClick={()=>output('pdf')}>Export PDF</button></div>}
  </div>
}

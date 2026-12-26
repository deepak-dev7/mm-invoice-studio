import React,{useEffect,useMemo,useState} from 'react'
import {amount,blankItem,decimal,minor,totals,today} from './core'
import type {Item,Settings} from './core'
import type {Stored} from './db'
import {add,companyLedger,dateIn,displayDate,duration,label,paymentMethods} from './ledger-model'
import type {BalanceRow,Company,CompanyLedger,LedgerInput,Period} from './ledger-model'

type Props={data:LedgerInput;settings:Settings;mode:'companies'|'payments'|'outstanding';companyId?:number;initialPeriod?:Period;select:(id?:number)=>void;
  invoke:<T=unknown>(action:string,...args:unknown[])=>Promise<T>;refresh:()=>Promise<unknown>;open:(invoice:Stored)=>void;
  create:(company:Company)=>void;editCompany:(company?:Company)=>void}
type Form='manual'|'payment'|'opening'|'action'
const money=(n:number)=>'₹'+amount(n)
const emptyPeriod={from:'',to:''}
const tabs=['All transactions','Invoices','Pending payments','Paid invoices','Payment history','Company details','Audit history']
const now=()=>today()
const defaultPayment=()=>({date:now(),amount:'',method:'Bank Transfer',reference:'',bank:'',cheque:'',note:'',mode:'oldest',pending:false})
const defaultManual=()=>({date:now(),due:'',reference:'',dc:'',notes:'',charges:'0',discount:'0',roundOff:'0',tax:'local',source:'Manual',override:false,cgst:'0',sgst:'0',igst:'0',received:'',paymentDate:now(),method:'Other',paymentReference:'',reason:''})
function Input({label,value,onChange,type='text',required=false}:{label:string;value:string;onChange:(v:string)=>void;type?:string;required?:boolean}){
 return <label>{label}{type==='area'?<textarea value={value} onChange={e=>onChange(e.target.value)} required={required}/>:<input type={type} value={value} onChange={e=>onChange(e.target.value)} required={required} step={type==='number'?'any':undefined}/>}</label>
}
function Select({label,value,choices,onChange}:{label:string;value:string;choices:string[];onChange:(s:string)=>void}){
 return <label>{label}<select aria-label={label} value={value} onChange={e=>onChange(e.target.value)}>{choices.map(choice=><option key={choice}>{choice}</option>)}</select></label>
}
function Metrics({values}:{values:[string,string|number][]}){
 return <div className="metrics ledger-metrics">{values.map(([label,value])=><div className="metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
}
function PeriodFields({period,setPeriod}:{period:Period;setPeriod:(p:Period)=>void}){
 const d=now(), year=Number(d.slice(0,4)), month=Number(d.slice(5,7))
 function range(s:string){
   if(s==='All dates')setPeriod(emptyPeriod)
   if(s==='Today')setPeriod({from:d,to:d})
   if(s==='This week'){const monday=new Date(d+'T00:00:00Z');monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);setPeriod({from:monday.toISOString().slice(0,10),to:d})}
   if(s==='This month')setPeriod({from:d.slice(0,7)+'-01',to:d})
   if(s==='Previous month'){
     const last=new Date(Date.UTC(year,month-1,0)).toISOString().slice(0,10)
     setPeriod({from:last.slice(0,7)+'-01',to:last})
   }
   if(s==='Financial year'){
     const start=year-(month<4?1:0)
     setPeriod({from:start+'-04-01',to:d})
   }
 }
 return <div className="actions"><label>Period<select aria-label="Period preset" defaultValue="" onChange={e=>{range(e.target.value);e.target.value=''}}><option value="">Choose period</option>{['All dates','Today','This week','This month','Previous month','Financial year'].map(x=><option key={x}>{x}</option>)}</select></label>
 <Input label="From" type="date" value={period.from} onChange={from=>setPeriod({...period,from})}/><Input label="To / as of" type="date" value={period.to} onChange={to=>setPeriod({...period,to})}/></div>
}
export function LedgerScreen(props:Props){
 const {data,settings,mode,companyId,select,invoke,refresh,open,create,editCompany}=props
 const [period,setPeriod]=useState<Period>(props.initialPeriod??emptyPeriod),[query,search]=useState(''),[status,setStatus]=useState('All'),[sort,setSort]=useState('Company name'),[page,setPage]=useState(0),[tab,setTab]=useState(tabs[0])
 const [form,setForm]=useState<Form>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[failed,setFailed]=useState(false)
 const [manual,setManual]=useState(defaultManual),[items,setItems]=useState<Item[]>([blankItem(settings.gst)]),[editing,setEditing]=useState<Stored>()
 const [payment,setPayment]=useState(defaultPayment),[allocations,setAllocations]=useState<Record<string,string>>({}),[preview,setPreview]=useState<{plan:(BalanceRow&{amount:number})[];remaining:number}>()
 const [correctReceipt,setCorrectReceipt]=useState<{key:number;legacy:boolean;reason:string}>()
 const [opening,setOpening]=useState({date:now(),amount:'',kind:'Debit',note:''})
 const [action,setAction]=useState({key:0,action:'',date:now(),reason:'',mode:'oldest',allocation:0})
 const [clock,tick]=useState(now)
 useEffect(()=>{const update=()=>tick(now());const interval=setInterval(update,30000);window.addEventListener('focus',update);return ()=>{clearInterval(interval);window.removeEventListener('focus',update)}},[])
 const ledgers=useMemo(()=>data.customers.map(c=>companyLedger(data,c,period,period.to||clock)),[data,period,clock])
 const current=ledgers.find(l=>l.company.id===companyId)
 const company=current?.company
 const show=(text:string,error=false)=>{setNotice(text);setFailed(error)}
 async function run(work:()=>Promise<void>){
   if(busy)return
   setBusy(true);show('')
   try{await work()}catch(error){show(error instanceof Error?error.message:String(error),true)}finally{setBusy(false)}
 }
 function setCompany(key?:number){select(key);setTab(tabs[0]);setForm(undefined);setStatus('All');search('');show('')}
 function begin(next:Form,key?:number){
   if(key!==undefined){select(key);setTab(tabs[0])}
   show('');setForm(next);setPreview(undefined);setAllocations({})
   if(next==='manual'){setManual(defaultManual());setItems([blankItem(settings.gst)]);setEditing(undefined)}
   if(next==='payment'){setPayment(defaultPayment());setCorrectReceipt(undefined)}
   if(next==='opening')setOpening({date:now(),amount:'',kind:'Debit',note:''})
 }
 function editHistorical(invoice:Stored){
   begin('manual')
   setEditing(invoice);setItems(invoice.items)
   setManual({...defaultManual(),date:invoice.date,due:invoice.due,reference:invoice.manualRef??'',dc:invoice.dc,notes:invoice.notes??'',charges:String((invoice.adjustments?.charges??0)/100),discount:String((invoice.adjustments?.discount??0)/100),roundOff:String((invoice.adjustments?.roundOff??0)/100),
     tax:invoice.nonTaxable?'none':invoice.igst?'igst':'local',source:invoice.source??'Manual',
     override:Boolean(invoice.taxOverride),cgst:String((invoice.taxOverride?.cgst??0)/100),sgst:String((invoice.taxOverride?.sgst??0)/100),igst:String((invoice.taxOverride?.igst??0)/100)})
 }
 function manualSave(addAnother:boolean){
   if(!company)return
   void run(async()=>{
     const value={...editing,customer:company,date:manual.date,due:manual.due,manualRef:manual.reference,dc:manual.dc,po:'',terms:company.terms??'',
       notes:manual.notes,source:manual.source,items,igst:manual.tax==='igst',nonTaxable:manual.tax==='none',
       adjustmentInput:{charges:manual.charges||'0',discount:manual.discount||'0',roundOff:manual.roundOff||'0'},clearOverride:!manual.override,
       override:manual.override?{cgst:manual.cgst,sgst:manual.sgst,igst:manual.igst}:undefined,
       initialPayment:!editing&&manual.received?{amount:manual.received,date:manual.paymentDate,method:manual.method,reference:manual.paymentReference}:undefined}
     await invoke('save',value,editing?'revise':'manual',manual.reason)
     await refresh()
     if(addAnother){setManual(defaultManual());setItems([blankItem(settings.gst)]);setEditing(undefined)}
     else setForm(undefined)
     show(editing?'Historical invoice corrected.':'Historical invoice saved.')
   })
 }
 const paymentInput=()=>({...payment,correct:correctReceipt,allocations:Object.entries(allocations).filter(([,amount])=>Number(amount)>0).map(([token,amount])=>{
   const [kind,key]=token.split(':')
   return {kind,key:Number(key),amount}
 })})
 function previewPayment(){
   if(!company)return
   void run(async()=>setPreview(await invoke('allocationPreview',company.id,paymentInput())))
 }
 function savePayment(){
   if(!company||!preview)return
   void run(async()=>{await invoke('receipt',company.id,paymentInput());await refresh();setForm(undefined);show('Payment recorded.')})
 }
 function saveOpening(){
   if(!company)return
   void run(async()=>{await invoke('opening',company.id,{...opening,kind:opening.kind.toLowerCase()});await refresh();setForm(undefined);show('Opening balance saved.')})
 }
 function beginAction(key:number,type:string,allocation=0){
   begin('action')
   setAction({key,action:type,date:now(),reason:'',mode:type==='clear'?'advance':'oldest',allocation})
 }
 function saveAction(){
   void run(async()=>{await invoke('paymentAction',action.key,action);await refresh();setForm(undefined);show('Payment updated.')})
 }
 function exportOutput(type:string,id?:number,variant='ledger'){
   void run(async()=>{if(await invoke('ledgerOutput',type,id??null,period,variant))show(type==='print'?'Sent to printer.':'Export complete.')})
 }
 const allOutstanding=add(ledgers.map(l=>l.outstanding)),allOverdue=add(ledgers.map(l=>l.overdue))
 const needle=query.trim().toLowerCase()
 const found=ledgers.filter(l=>[l.company.name,l.company.gstin].join(' ').toLowerCase().includes(needle)&&
   (status==='All'||status==='Active'&&!l.company.inactive||status==='Archived'&&l.company.inactive||status==='Outstanding'&&l.outstanding>0||status==='Overdue'&&l.overdue>0))
   .sort((a,b)=>sort==='Outstanding'?b.outstanding-a.outstanding:sort==='Overdue'?b.overdue-a.overdue:a.company.name.localeCompare(b.company.name))
 const visible=found.slice(page*20,page*20+20)
 const dueRows=ledgers.flatMap(l=>l.invoices.filter(r=>r.balance&&(!companyId||l.company.id===companyId)).map(r=>({...r,company:l.company})))
 const matchingDue=dueRows.filter(r=>(status!=='Overdue'||r.overdue)&&[r.company.name,label(r.invoice),...r.invoice.items.map(i=>i.name)].join(' ').toLowerCase().includes(needle))
 const invoiceRows=current?.invoices.filter(r=>dateIn(r.invoice.date,period)&&(tab!=='Pending payments'||r.balance>0)&&(tab!=='Paid invoices'||r.status==='Paid')&&
   (status==='All'||status===r.status||status==='Overdue'&&r.overdue||status===(r.invoice.source??'Automatic'))&&
   [label(r.invoice),r.invoice.dc,...r.invoice.items.flatMap(item=>[item.name,item.part,item.description])].join(' ').toLowerCase().includes(needle))??[]
 const validPeriod=!period.from||!period.to||period.from<=period.to
 function invoiceTable(rows:typeof invoiceRows,showCompany=false){
   return <div className="table-scroll"><table className="ledger-table"><thead><tr><th>#</th><th>Date</th><th>Invoice</th>{showCompany&&<th>Company</th>}<th>DC no.</th><th>Parts / qty / rate</th><th>Taxable</th><th>CGST</th><th>SGST</th><th>IGST</th><th>Total</th><th>Received</th><th>Balance</th><th>Due date</th><th>Status</th><th>Source</th><th>Action</th></tr></thead><tbody>{rows.map((r,index)=><tr key={r.invoice.id}>
     <td>{index+1}</td><td>{displayDate(r.invoice.date)}</td><td><strong>{label(r.invoice)}</strong></td>{showCompany&&<td>{r.invoice.customer.name}</td>}<td>{r.invoice.dc||'—'}</td>
     <td>{r.invoice.items.map((item,n)=><div key={n}>{[item.part,item.name||item.description].filter(Boolean).join(' · ')} · {item.qty} × ₹{item.rate}</div>)}</td>
     <td>{money(r.invoice.nonTaxable?0:r.tax.base)}</td><td>{money(r.tax.cgst)}</td><td>{money(r.tax.sgst)}</td><td>{money(r.tax.igst)}</td><td>{money(r.invoice.total)}</td><td>{money(r.received)}</td><td>{money(r.balance)}</td><td>{displayDate(r.invoice.due)||'—'}</td>
     <td><span className={'badge '+(r.overdue?'overdue':r.status.toLowerCase())}>{r.status}{r.overdue?' · '+duration(r.invoice.due,current?.asOf??(period.to||clock))+'d overdue':''}</span></td><td>{r.invoice.source??'Automatic'}</td>
     <td>{r.invoice.manualRef?<button className="plain" onClick={()=>{if(!companyId)setCompany(r.invoice.customer.id);editHistorical(r.invoice)}}>{r.cancelled?'View record':'Edit record'}</button>:<button className="plain" onClick={()=>open(r.invoice)}>Open invoice</button>}</td>
   </tr>)}</tbody></table>{!rows.length&&<p className="empty">No matching invoices.</p>}</div>
 }
 return <div className="ledger">
 {notice&&<div className={'notice '+(failed?'error':'')} role={failed?'alert':'status'}>{notice}</div>}
 {!validPeriod&&<div className="notice error" role="alert">The start date must be on or before the end date.</div>}
 <div className="panel padded ledger-toolbar"><PeriodFields period={period} setPeriod={setPeriod}/>{mode!=='companies'&&<label>Company<select aria-label="Ledger company" value={companyId??''} onChange={e=>setCompany(Number(e.target.value)||undefined)}><option value="">All companies</option>{ledgers.map(l=><option key={l.company.id} value={l.company.id}>{l.company.name}</option>)}</select></label>}
 <div className="actions"><button disabled={!validPeriod||busy} onClick={()=>exportOutput('xlsx',companyId,mode==='payments'?'payments':mode==='outstanding'?'outstanding':'ledger')}>Export Excel</button>{!company&&<button onClick={()=>editCompany()}>+ Add company</button>}</div></div>
 {!company&&mode!=='outstanding'&&<>
   <Metrics values={[[ 'Companies',ledgers.length],['Invoiced',money(add(ledgers.map(l=>l.billed)))],['Received',money(add(ledgers.map(l=>l.received)))],['Outstanding',money(allOutstanding)],['Overdue',money(allOverdue)]]}/>
   <section className="panel"><div className="toolbar"><Input label="Search company" value={query} onChange={v=>{search(v);setPage(0)}}/><Select label="Filter" value={status} choices={['All','Active','Archived','Outstanding','Overdue']} onChange={v=>{setStatus(v);setPage(0)}}/><Select label="Sort" value={sort} choices={['Company name','Outstanding','Overdue']} onChange={v=>{setSort(v);setPage(0)}}/></div>
   <div className="table-scroll"><table className="ledger-table"><thead><tr><th>#</th><th>Company</th><th>GSTIN</th><th>Invoices</th><th>Sales</th><th>Received</th><th>Outstanding</th><th>Overdue</th><th>Last transaction</th><th>Status</th><th>Actions</th></tr></thead><tbody>{visible.map((l,n)=><tr key={l.company.id} onClick={()=>setCompany(l.company.id)}><td>{page*20+n+1}</td><td><button className="text-button" onClick={()=>setCompany(l.company.id)}>{l.company.name}</button></td><td>{l.company.gstin||'—'}</td><td>{l.invoices.filter(r=>!r.cancelled&&dateIn(r.invoice.date,period)).length}</td><td>{money(l.billed)}</td><td>{money(l.received)}</td><td>{money(l.outstanding)}</td><td>{money(l.overdue)}</td><td>{displayDate(l.lastDate)||'—'}</td><td>{l.company.inactive?'Archived':l.overdue?'Overdue':l.outstanding?'Outstanding':l.advance?'Advance':'Settled'}</td><td><div className="actions" onClick={e=>e.stopPropagation()}><button className="plain" onClick={()=>setCompany(l.company.id)}>View ledger</button><button className="plain" disabled={l.company.inactive} onClick={()=>begin('manual',l.company.id)}>Add entry</button><button className="plain" onClick={()=>begin('payment',l.company.id)}>Record payment</button><button className="plain" onClick={()=>editCompany(l.company)}>Edit</button><button className="plain" onClick={()=>exportOutput('xlsx',l.company.id)}>Excel</button><button className="plain" onClick={()=>exportOutput('pdf',l.company.id)}>PDF</button><button className="plain" onClick={()=>exportOutput('print',l.company.id)}>Print</button></div></td></tr>)}</tbody></table>{!found.length&&<p className="empty">No matching companies.</p>}</div>
   {found.length>20&&<div className="panel-head"><button disabled={page===0} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page+1} of {Math.ceil(found.length/20)}</span><button disabled={(page+1)*20>=found.length} onClick={()=>setPage(page+1)}>Next</button></div>}</section>
 </>}
 {mode==='outstanding'&&<section className="panel"><div className="toolbar"><Input label="Search outstanding" value={query} onChange={search}/><Select label="Status" value={status} choices={['All','Overdue']} onChange={setStatus}/></div>{invoiceTable(matchingDue,true)}</section>}
 {company&&current&&<>
 <div className="panel padded"><div className="panel-head"><div><h2>{company.name}</h2><p>{[company.gstin,company.address,company.contact,company.phone,company.terms].filter(Boolean).join(' · ')}</p></div><div className="actions"><button disabled={company.inactive} onClick={()=>create(company)}>+ Create invoice</button><button disabled={company.inactive} onClick={()=>begin('manual')}>+ Add manual entry</button><button onClick={()=>begin('payment')}>+ Record payment</button><button onClick={()=>begin('opening')}>+ Opening balance</button><button onClick={()=>setCompany(undefined)}>All companies</button></div></div>
 <div className="actions"><button onClick={()=>exportOutput('preview',company.id)}>Print preview</button><button onClick={()=>exportOutput('pdf',company.id)}>Ledger PDF</button><button onClick={()=>exportOutput('pdf',company.id,'outstanding')}>Outstanding PDF</button><button onClick={()=>exportOutput('print',company.id)}>Print statement</button></div></div>
 <Metrics values={[[ 'Opening balances',money(current.opening)],['Taxable sales',money(current.taxable)],['CGST',money(current.cgst)],['SGST',money(current.sgst)],['IGST',money(current.igst)],['Invoiced',money(current.billed)],['Received',money(current.received)],['Outstanding',money(current.outstanding)],['Overdue',money(current.overdue)],['Advance / credit',money(current.advance)]]}/>
 {form&&<section className="panel padded ledger-form"><div className="panel-head"><h2>{form==='manual'?editing?'Historical invoice':'Add manual entry':form==='payment'?'Record payment':form==='opening'?'Opening balance':'Update payment'}</h2><button onClick={()=>setForm(undefined)} disabled={busy}>Close</button></div>
 {form==='manual'&&<form onSubmit={e=>{e.preventDefault();manualSave(false)}}>
   <fieldset disabled={busy||Boolean(editing?.voidedAt)}>
   <div className="ledger-fields">{([['reference','Invoice number','text'],['date','Invoice date','date'],['due','Due date','date'],['dc','DC number','text'],['notes','Notes','area']] as const).map(([key,title,type])=><Input key={key} label={title} type={type} value={manual[key]} onChange={v=>setManual({...manual,[key]:v})}/>)}
   <Select label="Tax treatment" value={{local:'CGST + SGST',igst:'IGST',none:'Non-taxable (No GST)'}[manual.tax]??''} choices={['CGST + SGST','IGST','Non-taxable (No GST)']} onChange={v=>setManual({...manual,tax:v==='IGST'?'igst':v.startsWith('Non')?'none':'local'})}/>
   <Select label="Entry source" value={manual.source} choices={['Manual','Imported']} onChange={source=>setManual({...manual,source})}/></div>
   {items.map((item,n)=><div className="ledger-fields ledger-item" key={n}>{([['name','Part name','text'],['part','Part number','text'],['qty','Quantity','number'],['rate','Rate','number'],['gst','GST rate %','number']] as const).filter(([key])=>key!=='gst'||manual.tax!=='none').map(([key,title,type])=><Input key={key} label={title} type={type} value={item[key]} onChange={v=>setItems(items.map((old,k)=>n===k?{...old,[key]:v}:old))}/>)}<button type="button" disabled={items.length<2} onClick={()=>setItems(items.filter((_,k)=>k!==n))}>Remove part</button></div>)}
   <div className="actions"><button type="button" onClick={()=>setItems([...items,blankItem(settings.gst)])}>+ Add another part</button><label className="check"><input type="checkbox" checked={manual.override} onChange={e=>setManual({...manual,override:e.target.checked})}/>Override historical tax amounts</label></div>
   {manual.override&&<div className="ledger-fields">{(['cgst','sgst','igst'] as const).map(key=><Input key={key} type="number" label={key.toUpperCase()+' amount'} value={manual[key]} onChange={v=>setManual({...manual,[key]:v})}/>)}</div>}
   <div className="ledger-fields">{([['charges','Charges'],['discount','Discount'],['roundOff','Round-off adjustment']] as const).map(([key,name])=><Input key={key} type="number" label={name} value={manual[key]} onChange={v=>setManual({...manual,[key]:v})}/>)}</div>
   {(()=>{try{
     const paise=(input:string)=>minor(decimal(input,'Amount',999999999,2,true))
     const calculated=totals({items,igst:manual.tax==='igst',nonTaxable:manual.tax==='none',
       taxOverride:manual.override?{cgst:paise(manual.cgst),sgst:paise(manual.sgst),igst:paise(manual.igst)}:undefined,
       adjustments:{charges:paise(manual.charges),discount:paise(manual.discount),roundOff:(manual.roundOff.startsWith('-')?-1:1)*paise(manual.roundOff.replace(/^-/,'') )}})
     return <p>Items {money(calculated.base)} · GST {money(calculated.cgst+calculated.sgst+calculated.igst)} · Total {money(calculated.total)}</p>
   }catch{return <p>Check the item quantities, rates and tax amounts.</p>}})()}
   <div className="ledger-fields">{editing?<Input label="Correction reason" value={manual.reason} required onChange={reason=>setManual({...manual,reason})}/>:<>
   <Input label="Already received" type="number" value={manual.received} onChange={received=>setManual({...manual,received})}/>
   {manual.received&&<><Input label="Payment date" type="date" value={manual.paymentDate} onChange={paymentDate=>setManual({...manual,paymentDate})}/><Select label="Payment method" value={manual.method} choices={paymentMethods} onChange={method=>setManual({...manual,method})}/><Input label="Payment reference" value={manual.paymentReference} onChange={paymentReference=>setManual({...manual,paymentReference})}/></>}</>}</div>
   <div className="actions"><button className="primary">Save entry</button>{!editing&&<button type="button" onClick={()=>manualSave(true)}>Save and add another</button>}
   {editing&&!editing.voidedAt&&<button type="button" onClick={()=>{const reason=manual.reason.trim();if(!reason){show('Enter a cancellation reason.',true);return}if(window.confirm('Void this historical invoice?'))void run(async()=>{await invoke('remove',editing.id,editing.version,'void',reason);await refresh();setForm(undefined);show('Invoice voided.')})}}>Void record</button>}</div>
   </fieldset></form>}
 {form==='payment'&&<form onSubmit={e=>{e.preventDefault();if(preview)savePayment();else previewPayment()}}>
   <div className="ledger-fields">{([['date','Payment date','date'],['amount','Amount received','number'],['reference','Transaction reference','text'],['bank','Bank','text'],['cheque','Cheque number','text'],['note','Notes','area']] as const).map(([key,title,type])=><Input key={key} label={title} type={type} value={payment[key]} onChange={v=>{setPayment({...payment,[key]:v});setPreview(undefined)}}/>)}
   <Select label="Payment method" value={payment.method} choices={paymentMethods} onChange={method=>{setPayment({...payment,method,pending:method==='Cheque'});setPreview(undefined)}}/>
   <Select label="Allocation" value={payment.mode==='oldest'?'Oldest first':payment.mode==='manual'?'Choose invoices':'Keep as advance'} choices={['Oldest first','Choose invoices','Keep as advance']} onChange={v=>{setPayment({...payment,mode:v==='Oldest first'?'oldest':v==='Choose invoices'?'manual':'advance'});setPreview(undefined)}}/>
   {correctReceipt&&<Input label="Correction reason" required value={correctReceipt.reason} onChange={reason=>{setCorrectReceipt({...correctReceipt,reason});setPreview(undefined)}}/>}
   {payment.method==='Cheque'&&<label className="check"><input type="checkbox" checked={payment.pending} onChange={e=>{setPayment({...payment,pending:e.target.checked});setPreview(undefined)}}/>Pending clearance</label>}</div>
   {payment.mode==='manual'&&!payment.pending&&<div className="ledger-fields">{current.pending.filter(t=>t.date<=payment.date).map(target=>{
      const key=target.kind+':'+target.key
      return <Input key={key} label={target.label+' · due '+money(target.balance)} type="number" value={allocations[key]??''} onChange={v=>{setAllocations({...allocations,[key]:v});setPreview(undefined)}}/>
   })}</div>}
   {preview&&<div className="padded"><strong>Allocation preview</strong>{preview.plan.map(r=><p key={r.kind+':'+r.key}>{r.label} · {money(r.amount)} · remaining {money(r.balance-r.amount)}</p>)}<p>{payment.pending?'Pending clearance':'Unallocated amount'} {money(preview.remaining)}</p></div>}
   <button className="primary" disabled={busy}>{preview?'Confirm payment':'Preview allocation'}</button>
 </form>}
 {form==='opening'&&<form className="ledger-fields" onSubmit={e=>{e.preventDefault();saveOpening()}}><Input label="Effective date" type="date" value={opening.date} onChange={date=>setOpening({...opening,date})}/><Select label="Balance type" choices={['Debit','Credit']} value={opening.kind} onChange={kind=>setOpening({...opening,kind})}/><Input label="Opening balance amount" type="number" value={opening.amount} onChange={amount=>setOpening({...opening,amount})}/><Input label="Notes" value={opening.note} required onChange={note=>setOpening({...opening,note})}/><button className="primary" disabled={busy}>Save opening balance</button></form>}
 {form==='action'&&<form className="ledger-fields" onSubmit={e=>{e.preventDefault();saveAction()}}><Input label="Action date" type="date" value={action.date} onChange={date=>setAction({...action,date})}/><Input label="Reason" value={action.reason} required onChange={reason=>setAction({...action,reason})}/>{action.action==='clear'&&<Select label="After clearance" value={action.mode==='advance'?'Keep as advance':'Oldest first'} choices={['Keep as advance','Oldest first']} onChange={v=>setAction({...action,mode:v==='Oldest first'?'oldest':'advance'})}/>}<button className="primary" disabled={busy}>Confirm {action.action.replace('-legacy','')}</button></form>}
 </section>}
 {mode!=='outstanding'&&<section className="panel"><div className="toolbar">{tabs.map(t=><button key={t} className={t===tab?'primary':''} onClick={()=>{setTab(t);setStatus('All')}}>{t}</button>)}</div>
 {['All transactions','Invoices','Pending payments','Paid invoices'].includes(tab)&&<><div className="toolbar"><Input label="Search invoice or part" value={query} onChange={search}/><Select label="Filter" value={status} choices={['All','Pending','Paid','Partial','Overdue','Cancelled','Automatic','Manual','Imported']} onChange={setStatus}/></div>{invoiceTable(invoiceRows)}</>}
 {['All transactions','Payment history'].includes(tab)&&<div className="table-scroll"><table className="ledger-table"><thead><tr><th>Date</th><th>Method</th><th>Reference</th><th>Amount</th><th>Allocated</th><th>State</th><th>Actions</th></tr></thead><tbody>{current.paymentRows.filter(r=>dateIn(r.date,period)).map(r=><tr key={String(r.legacy)+r.id}><td>{displayDate(r.date)}</td><td>{r.method}</td><td>{r.reference||r.note||'—'}</td><td>{money(r.amount)}</td><td>{money(r.used)}</td><td><span className={'badge '+r.displayState}>{r.displayState}</span></td><td><div className="actions">
 {r.displayState==='pending'&&<><button className="plain" onClick={()=>beginAction(r.id,'clear')}>Clear cheque</button><button className="plain" onClick={()=>beginAction(r.id,'bounce')}>Mark bounced</button></>}
 {r.displayState==='confirmed'&&<><button className="plain" onClick={()=>beginAction(r.id,r.legacy?'reverse-legacy':'reverse')}>Reverse</button><button className="plain" onClick={()=>{
   begin('payment');setCorrectReceipt({key:r.id,legacy:r.legacy,reason:''});setPayment({...defaultPayment(),amount:String(r.amount/100),method:r.method,reference:r.reference,note:r.note})
 }}>Correct payment</button>{!r.legacy&&r.method==='Cheque'&&<button className="plain" onClick={()=>beginAction(r.id,'bounce')}>Mark bounced</button>}
 {!r.legacy&&current.allocations.filter(a=>a.receipt_id===r.id).map(a=><button key={a.id} className="plain" onClick={()=>beginAction(r.id,'unallocate',a.id)}>Unallocate {a.invoice_id?label(data.invoices.find(i=>i.id===a.invoice_id)??{}):'opening balance'} · {money(a.amount)}</button>)}{!r.legacy&&r.amount>r.used&&<button className="plain" onClick={()=>beginAction(r.id,'allocate')}>Apply advance</button>}<button className="plain" onClick={()=>exportOutput('pdf',company.id,'receipt:'+String(r.legacy?'-':'')+r.id)}>Receipt PDF</button></>}
 </div></td></tr>)}</tbody></table>{!current.paymentRows.length&&<p className="empty">No payments recorded.</p>}</div>}
 {tab==='All transactions'&&<div className="padded"><h2>Opening balances</h2>{current.openings.map(o=><div className="actions" key={o.id}><span>{displayDate(o.date)} · {o.amount<0?'Credit':'Debit'} {money(Math.abs(o.amount))} · {o.note}</span>{o.amount<0&&<><button className="plain" onClick={()=>beginAction(o.id,'apply-credit')}>Apply opening credit</button>{current.creditAllocations.filter(a=>a.credit_id===o.id).map(a=><button className="plain" key={a.id} onClick={()=>beginAction(o.id,'reverse-credit',a.id)}>Reverse allocation {money(a.amount)}</button>)}</>}</div>)}</div>}
 {tab==='Company details'&&<div className="padded"><p>{[company.address,company.shipping,company.contact,company.phone,company.email,company.state,company.stateCode,company.terms,company.notes].filter(Boolean).join(' · ')}</p><button onClick={()=>editCompany(company)}>Edit company</button></div>}
 {tab==='Audit history'&&<div className="padded">{current.events.map(e=><p key={e.id}>{displayDate(e.at.slice(0,10))} · {e.kind} · {e.data.reason??''}</p>)}</div>}
 </section>}
 </>}
 </div>
}
export function LedgerDashboard({data,open,reminderDays}:{data:LedgerInput;reminderDays:number;open:(mode:'companies'|'payments'|'outstanding',company?:number,period?:Period)=>void}){
 const [period,setPeriod]=useState<Period>(emptyPeriod)
 const [selected,setSelected]=useState('')
 const [clock,tick]=useState(now)
 useEffect(()=>{const update=()=>tick(now());const timer=setInterval(update,30000);window.addEventListener('focus',update);return ()=>{clearInterval(timer);window.removeEventListener('focus',update)}},[])
 const rows=data.customers.filter(c=>!selected||String(c.id)===selected).map(c=>companyLedger(data,c,period,period.to||clock))
 const invoices=rows.flatMap(r=>r.invoices)
 const billed=invoices.filter(r=>!r.cancelled&&dateIn(r.invoice.date,period))
 const settled=rows.flatMap(r=>r.paymentRows).filter(r=>r.displayState==='confirmed'&&dateIn(r.effectiveDate,period))
 const grouped=(entries:[string,number][])=>{
   const values=new Map<string,number>()
   for(const [key,amount] of entries)values.set(key,(values.get(key)??0)+amount)
   return [...values.entries()].sort(([a],[b])=>a.localeCompare(b)).slice(-12)
 }
 const ageing=[0,0,0,0,0]
 for(const row of invoices.filter(r=>r.balance>0)){
   const days=row.overdue?duration(row.invoice.due,period.to||clock):0
   ageing[days===0?0:days<=30?1:days<=60?2:days<=90?3:4]+=row.balance
 }
 const upcoming=invoices.filter(r=>r.balance&&r.invoice.due>=clock&&duration(clock,r.invoice.due)<=reminderDays).length
 const overdue=invoices.filter(r=>r.overdue).length
 const bar=(name:string,items:[string,number][],target:'companies'|'payments'|'outstanding',count=false)=>{
   const max=Math.max(...items.map(([,n])=>n),1)
   return <section className="panel padded"><h2>{name}</h2>{items.length?items.map(([label,value])=><button key={label} className="ledger-bar" onClick={()=>open(target,Number(selected)||undefined,period)}><span>{label}</span><span className="bar-track"><i style={{width:100*value/max+'%'}}/></span><strong>{count?value:money(value)}</strong></button>):<p>No records for this period.</p>}</section>
 }
 return <section className="ledger-dash">
 <div className="panel padded ledger-toolbar"><h2>Accounts monitoring</h2><PeriodFields period={period} setPeriod={setPeriod}/><label>Company<select aria-label="Dashboard company" value={selected} onChange={e=>setSelected(e.target.value)}><option value="">All companies</option>{data.customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label></div>
 <Metrics values={[[ 'Companies',rows.length],['Invoices',billed.length],['Sales',money(add(rows.map(r=>r.billed)))],['Taxable sales',money(add(rows.map(r=>r.taxable)))],['GST',money(add(rows.map(r=>r.cgst+r.sgst+r.igst)))],['CGST',money(add(rows.map(r=>r.cgst)))],['SGST',money(add(rows.map(r=>r.sgst)))],['IGST',money(add(rows.map(r=>r.igst)))],['Confirmed receipts',money(add(rows.map(r=>r.received)))],['Outstanding',money(add(rows.map(r=>r.outstanding)))],['Overdue',money(add(rows.map(r=>r.overdue)))],['Advances / credits',money(add(rows.map(r=>r.advance)))]]}/>
 <section className="panel padded"><h2>Payment reminders</h2><div className="actions"><button onClick={()=>open('outstanding',Number(selected)||undefined,period)}>{overdue} overdue · {money(add(rows.map(r=>r.overdue)))}</button><button onClick={()=>open('outstanding',Number(selected)||undefined,period)}>{upcoming} due within {reminderDays} days</button><button onClick={()=>open('payments',Number(selected)||undefined,period)}>{add(rows.map(r=>r.awaiting.length))} cheques pending clearance</button></div></section>
 <div className="ledger-charts">{bar('Monthly sales',grouped(billed.map(r=>[r.invoice.date.slice(0,7),r.invoice.total])),'companies')}{bar('Monthly collections',grouped(settled.map(r=>[r.effectiveDate.slice(0,7),r.amount])),'payments')}{bar('Company sales',rows.map(r=>[r.company.name,r.billed]),'companies')}{bar('Company outstanding',rows.map(r=>[r.company.name,r.outstanding]),'outstanding')}{bar('Settlement status',['Paid','Pending','Partial'].map(s=>[s,billed.filter(r=>r.status===s).length]),'companies',true)}{bar('Outstanding ageing',['Not yet due','1–30 days','31–60 days','61–90 days','Over 90 days'].map((s,n)=>[s,ageing[n]]),'outstanding')}</div>
 </section>
}

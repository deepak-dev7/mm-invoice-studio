import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {amount,blankCustomer,blankItem,defaults,fillInvoicePage,invoiceHtml,numberLabel,parseInvoiceNumber,today,totals} from './core'
import type {Customer,Invoice,Item,Product,Settings} from './core'
import type {Stored} from './db'
import './ui.css'
import {LedgerDashboard,LedgerScreen} from './ledger-ui'
import {emptyLedger,label as ledgerLabel} from './ledger-model'
import type {Company,LedgerSnapshot,Period} from './ledger-model'

type Data={autoBackupError?:string;settings:Settings;customers:Customer[];products:Product[];invoices:Stored[];ledger:LedgerSnapshot}
type Detail={payments:{date:string;amount:number;note:string;state?:string}[];revisions:{changed_at:string;reason:string;data:Stored}[]}
declare global {interface Window {studio:{call:(action:string,...args:unknown[])=>Promise<{ok:boolean;value:unknown;error?:string}>}}}
async function call<T=unknown>(action:string,...args:unknown[]):Promise<T>{
  const r=await window.studio.call(action,...args)
  if(!r.ok) throw Error(r.error)
  return r.value as T
}
const fresh=(s:Settings):Invoice=>({date:today(),due:'',customer:blankCustomer(),po:'',dc:'',terms:s.terms,igst:false,items:[blankItem(s.gst)]})
const money=(n:number)=>'₹'+amount(n)
const taxTreatment=(i:Invoice)=>i.nonTaxable?'Non-taxable (No GST)':i.igst?'IGST':'CGST + SGST'
const status=(i:Stored)=>i.voidedAt?'Voided':!i.number?'Draft':i.received>=i.total?'Paid':i.received?'Partially paid':'Unpaid'
const norm=(s:string)=>s.toLocaleLowerCase()
const routes=['Dashboard','New invoice','Invoice history','Company ledger','Payment management','Outstanding payments','Customers','Products','Reports','Settings'] as const
type Route=typeof routes[number]
const icons:Record<Route,string>={'Company ledger':'M4 4h16v16H4z M8 4v16 M11 9h6 M11 14h6','Payment management':'M3 6h18v12H3z M7 12h10','Outstanding payments':'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18 M12 7v6 M12 16h.01','Dashboard':'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z','New invoice':'M12 5v14 M5 12h14','Invoice history':'M6 3h9l4 4v14H6z M9 11h7 M9 15h7','Customers':'M16 20H3v-2a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4z M13 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M17 14c3 0 4 2 4 4v2 M16 4a3 3 0 0 1 0 6','Products':'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10','Reports':'M4 3v17h17 M8 16v-4 M13 16V8 M18 16V5','Settings':'M4 7h16 M4 17h16 M8 4v6 M16 14v6'}
function Icon({path}:{path:string}){return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path}/></svg>}
function Field({label,value,onChange,type='text',wide=false}:{label:string;value:string|number;onChange:(v:string)=>void;type?:string;wide?:boolean}){
  return <label className={wide?'wide':''}>{label}{type==='area'?<textarea rows={2} value={value} onChange={e=>onChange(e.target.value)}/>:<input type={type} value={value} inputMode={type==='number'?'decimal':undefined} step={type==='number'?'any':undefined} onChange={e=>onChange(e.target.value)}/>}</label>
}
function SearchChoice<T>({label,choices,onPick}:{label:string;choices:{label:string;value:T}[];onPick:(v:T)=>void}){
  const [query,set]=useState('')
  const [open,toggle]=useState(false)
  const [selected,index]=useState(0)
  const found=choices.filter(x=>norm(x.label).includes(norm(query))).slice(0,20)
  function pick(item:typeof found[number]){onPick(item.value);set('');index(0);toggle(false)}
  return <div className="choice"><label>{label}<input value={query} placeholder="Type to search" onFocus={()=>toggle(true)} onBlur={()=>toggle(false)} onChange={e=>{set(e.target.value);index(0);toggle(true)}} onKeyDown={e=>{
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();toggle(true);index(Math.max(0,Math.min(found.length-1,selected+(e.key==='ArrowDown'?1:-1))))}
    if(e.key==='Enter'&&open&&found[selected]){e.preventDefault();pick(found[selected])}
    if(e.key==='Escape')toggle(false)
  }}/></label>{open&&<div className="options">{found.length?found.map((item,n)=><button key={n} type="button" className={n===selected?'focused':''} onMouseDown={e=>e.preventDefault()} onClick={()=>pick(item)}>{item.label}</button>):<span>No matches</span>}</div>}</div>
}
const sum=(rows:Stored[],fn:(i:Stored)=>number)=>rows.reduce((acc,i)=>acc+fn(i),0)
const customerChoices=(data:Data)=>data.customers.filter(c=>!c.inactive).map(c=>({label:[c.name,c.gstin].filter(Boolean).join(' · '),value:c}))
const productChoices=(data:Data)=>data.products.map(p=>({label:[p.name,p.part,p.hsn].filter(Boolean).join(' · '),value:p}))
function csv(rows:(string|number)[][]) {
  return rows.map(row=>row.map(v=>{
    const s=String(v)
    return '"'+(typeof v==='string'&&/^[\s]*[=+\-@\t\r\n]/.test(s)?"'"+s:s).replaceAll('"','""')+'"'
  }).join(',')).join('\r\n')
}
function InvoiceTable({rows,view,onRemove,busy}:{rows:Stored[];view:(i:Stored)=>void;onRemove?:(i:Stored)=>void;busy?:boolean}){
  return <div className="table-scroll"><table><thead><tr><th>Invoice</th><th>Customer</th><th>Date</th><th className="right">Amount</th><th>Status</th><th></th></tr></thead><tbody>{rows.map(i=><tr key={i.id}><td><button className="text-button" onClick={()=>view(i)}>{ledgerLabel(i)}</button></td><td>{i.customer.name||'—'}</td><td>{i.date}</td><td className="right num">{money(i.total)}</td><td><span className={'badge '+status(i).toLowerCase().replaceAll(' ','-')}>{status(i)}</span></td><td><div className="actions"><button className="plain" onClick={()=>view(i)}>Open →</button>{onRemove&&!i.voidedAt&&<button className="plain" disabled={busy} onClick={()=>onRemove(i)}>{i.number?'Void invoice':'Delete draft'}</button>}</div></td></tr>)}</tbody></table>{!rows.length&&<div className="empty">No invoices to display.</div>}</div>
}
function Paper({html}:{html:string}){
  const element=useRef<HTMLDivElement>(null)
  const host=useRef<HTMLDivElement>(null)
  const [dimensions,setDimensions]=useState({scale:1,height:1123})
  useLayoutEffect(()=>{
    const container=element.current!
    const target=host.current!
    const shadow=target.shadowRoot??target.attachShadow({mode:'open'})
    const parsed=new DOMParser().parseFromString(html,'text/html')
    const styles=document.createElement('style')
    styles.textContent=parsed.querySelector('style')?.textContent?.replace(/\bhtml\b/g,':host').replace(/\bbody\b/g,'.invoice-sheet')??''
    const sheet=document.createElement('div')
    sheet.className='invoice-sheet'
    sheet.append(...parsed.body.childNodes)
    shadow.replaceChildren(styles,sheet)
    fillInvoicePage(sheet)
    const measure=()=>{
      const scale=Math.min(1,Math.max(.1,(container.clientWidth-2)/794))
      const height=Math.max(1123,Math.ceil(sheet.offsetHeight))
      setDimensions(previous=>previous.scale===scale&&previous.height===height?previous:{scale,height})
    }
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(container)
    observer.observe(sheet)
    return ()=>observer.disconnect()
  },[html])
  const {scale,height}=dimensions
  return <div className="paper-viewport" ref={element} aria-label="A4 invoice document"><div className="paper-frame" style={{width:794*scale,height:height*scale}}><div className="paper-content" ref={host} style={{transform:`scale(${scale})`}}/></div></div>
}
function App(){
  const [data,setData]=useState<Data>({settings:defaults,customers:[],products:[],invoices:[],ledger:emptyLedger})
  const [route,setRoute]=useState<Route>('Dashboard')
  const [collapsed,setCollapsed]=useState(false)
  const [invoice,setInvoice]=useState<Invoice>(()=>fresh(defaults))
  const [dirty,setDirty]=useState(false)
  const [revising,setRevising]=useState(false)
  const [voiding,setVoiding]=useState(false)
  const [ledgerCompany,setLedgerCompany]=useState<number>()
  const [ledgerPeriod,setLedgerPeriod]=useState<Period>()
  const [createCompanyForInvoice,setCreateCompanyForInvoice]=useState(false)
  const [historyVoid,setHistoryVoid]=useState<Stored>()
  const [historyStatus,setHistoryStatus]=useState('all')
  const [reason,setReason]=useState('')
  const [details,setDetails]=useState<Detail>({payments:[],revisions:[]})
  const [snapshot,setSnapshot]=useState<Stored>()
  const [payment,setPayment]=useState({date:today(),amount:'',note:''})
  const [notice,setNotice]=useState<{message:string;error:boolean}>()
  const [busy,setBusy]=useState(false)
  const [query,setQuery]=useState('')
  const [range,setRange]=useState({from:'',to:''})
  const [customerFilter,filterCustomer]=useState<number>()
  const [master,setMaster]=useState<Customer|Product>()
  const [settings,setSettings]=useState<Settings>(defaults)
  const [printers,setPrinters]=useState<{name:string;label:string}[]>([])
  const [report,setReport]=useState('Monthly sales')
  const message=(message:string,error=false)=>setNotice({message,error})
  async function refresh(){
    const values=await call<Data>('load')
    setData(values);setSettings(values.settings)
    return values
  }
  useEffect(()=>{void refresh().catch(e=>message(e.message,true))},[])
  async function run(fn:()=>Promise<unknown>){
    if(busy)return
    setBusy(true)
    setNotice(undefined)
    try{await fn()}catch(e){message(e instanceof Error?e.message:String(e),true)}finally{setBusy(false)}
  }
  function leave(){return !dirty||window.confirm('Discard unsaved invoice changes?')}
  function nav(next:Route){
    if(!leave())return
    setDirty(false);setRevising(false);setVoiding(false);setHistoryVoid(undefined);setReason('');setSnapshot(undefined);setRoute(next);setNotice(undefined);setMaster(undefined)
    if(next==='New invoice'){setInvoice(fresh(data.settings));setDetails({payments:[],revisions:[]})}
    if(next==='Invoice history'||next==='Customers'||next==='Products'){setHistoryStatus('all');setQuery('');filterCustomer(undefined);setRange({from:'',to:''})}
    if(next==='Settings'){setSettings(data.settings);void call<typeof printers>('printers').then(setPrinters).catch(e=>message(e.message,true))}
  }
  function ledgerRoute(next:'companies'|'payments'|'outstanding',company?:number,period?:Period){
    nav(next==='companies'?'Company ledger':next==='payments'?'Payment management':'Outstanding payments')
    setLedgerCompany(company);setLedgerPeriod(period)
  }
  function customerForInvoice(company:Company){
    if(!leave())return
    setDirty(false);setRevising(false);setVoiding(false);setSnapshot(undefined);setRoute('New invoice')
    const draft=fresh(data.settings)
    const due=new Date(draft.date+'T00:00:00Z')
    due.setUTCDate(due.getUTCDate()+Number(company.creditDays||0))
    setInvoice({...draft,customer:company,terms:company.terms||draft.terms,due:company.creditDays?due.toISOString().slice(0,10):''})
    setDirty(true)
  }
  function view(i:Stored,force=false){
    if(!force&&!leave())return
    if(i.manualRef){ledgerRoute('companies',i.customer.id);return}
    setInvoice(i);setRoute('New invoice');setDirty(false);setRevising(false);setVoiding(false);setHistoryVoid(undefined);setReason('');setSnapshot(undefined)
    setDetails({payments:[],revisions:[]});setPayment({date:today(),amount:'',note:''})
    if(i.number)void call<Detail>('details',i.id).then(setDetails).catch(e=>message(e.message,true))
  }
  function edit(patch:Partial<Invoice>){setInvoice(i=>({...i,...patch}));setDirty(true)}
  function editItem(n:number,patch:Partial<Item>){edit({items:invoice.items.map((x,k)=>n===k?{...x,...patch}:x)})}
  const stored=data.invoices.find(x=>x.id===invoice.id)
  const readonly=Boolean(invoice.number&&!revising)
  async function save(mode:'draft'|'issue'|'revise'){
    if(mode==='revise'&&!window.confirm('Save this correction and archive the previous version?'))return
    const entered=invoice.numberText?.trim()??''
    const selected=parseInvoiceNumber(entered)
    if(entered&&!selected){message('Enter a number from 1 to 999999999, with an optional INV- prefix.',true);return}
    if(mode==='issue'&&!window.confirm('Issue '+numberLabel(selected??data.settings.next)+'? This assigns its final invoice number.'))return
    await run(async()=>{
      const saved=await call<Stored>('save',invoice,mode,reason)
      setDirty(false);view(saved,true);await refresh()
      message(mode==='draft'?'Draft saved.':numberLabel(saved.number)+' saved.')
    })
  }
  function remove(target:Stored|undefined,action:'delete'|'void',fromHistory=false){
    if(!target)return
    if(action==='void'&&!reason.trim()){message('Enter a reason for voiding this invoice.',true);return}
    const prompt=action==='delete'?'Permanently delete this draft?':'Void '+numberLabel(target.number)+'? Its number and payment history will be retained. Voiding does not record a refund.'
    if(!window.confirm(prompt))return
    void run(async()=>{
      await call('remove',target.id,target.version,action,action==='void'?reason:'')
      const updated=await refresh()
      setDirty(false);setVoiding(false);setReason('')
      if(fromHistory) {
        setHistoryVoid(undefined)
      } else if(action==='void') {
        const archived=updated.invoices.find(i=>i.id===target.id)
        if(archived)view(archived,true)
      } else {
        setInvoice(fresh(updated.settings));setRoute('Invoice history');setHistoryStatus('all');setQuery('');setRange({from:'',to:''});filterCustomer(undefined)
      }
      message(action==='delete'?'Draft deleted.':'Invoice voided.')
    })
  }
  function output(mode:'print'|'pdf'|'preview'){
    if(!invoice.id||dirty){message('Save your invoice before printing or exporting.',true);return}
    void run(async()=>{if(await call<boolean>(mode,invoice.id)&&mode!=='preview')message(mode==='pdf'?'PDF exported.':'Invoice sent to the printer.')})
  }
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(!e.ctrlKey||e.altKey)return
      const k=e.key.toLowerCase()
      if(!['n','s','p','f'].includes(k))return
      e.preventDefault()
      if(busy)return
      if(k==='n')nav('New invoice')
      if(k==='s'&&route==='New invoice'&&!readonly)void save(revising?'revise':'draft')
      if(k==='p'&&route==='New invoice')output('print')
      if(k==='f'){nav('Invoice history');requestAnimationFrame(()=>document.getElementById('history-search')?.focus())}
    }
    const guard=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue=''}}
    window.addEventListener('keydown',key)
    window.addEventListener('beforeunload',guard)
    return ()=>{window.removeEventListener('keydown',key);window.removeEventListener('beforeunload',guard)}
  })
  const activeInvoices=data.invoices.filter(i=>!i.voidedAt)
  const issued=activeInvoices.filter(i=>i.number)
  const which=(i:Stored)=> (!range.from||i.date>=range.from)&&(!range.to||i.date<=range.to)
  const invoiceRows=data.invoices.filter(i=>which(i)&&(historyStatus==='all'||(historyStatus==='voided'?i.voidedAt:!i.voidedAt))&&(!customerFilter||i.customer.id===customerFilter)&&norm([ledgerLabel(i),i.numberText,i.customer.name,i.po,i.dc].join(' ')).includes(norm(query)))
  const previewInvoice=snapshot??invoice
  let preview='', tally:ReturnType<typeof totals>|undefined
  if(route==='New invoice'){
    try{tally=totals(invoice);preview=invoiceHtml(previewInvoice,previewInvoice.company??data.settings)}catch{/* Invalid values remain editable. */}
  }
  const editorTitle=invoice.number?numberLabel(invoice.number):invoice.id?'Invoice draft':'Create invoice'
  const title=route==='New invoice'?editorTitle:route
  const filterDates=<div className="date-range"><Field label="From date" type="date" value={range.from} onChange={from=>setRange({...range,from})}/><Field label="To date" type="date" value={range.to} onChange={to=>setRange({...range,to})}/></div>
  const fields=(source:Record<string,unknown>, keys:[string,string,string?][], onSet:(k:string,v:string)=>void)=>keys.map(([k,label,type])=><Field key={k} label={label} type={type} value={String(source[k]??'')} onChange={v=>onSet(k,v)} wide={type==='area'}/>)
  function makeReport(){
    const rows=issued.filter(which)
    const groupBy=(select:(i:Stored)=>string)=>{
      const groups=new Map<string,Stored[]>()
      for(const i of rows){const k=select(i);groups.set(k,[...(groups.get(k)??[]),i])}
      return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b))
    }
    const units=(n:number)=>amount(n).replaceAll(',','')
    if(report==='Outstanding payments')return {head:['Invoice','Customer','Due date','Billed (INR)','Received (INR)','Outstanding (INR)'],rows:rows.filter(i=>i.total>i.received).map(i=>[ledgerLabel(i),i.customer.name,i.due,units(i.total),units(i.received),units(i.total-i.received)])}
    if(report==='GST summary')return {head:['Invoice','Customer GSTIN','Tax treatment','Taxable (INR)','Non-taxable (INR)','CGST (INR)','SGST (INR)','IGST (INR)','Total (INR)'],rows:rows.map(i=>{const t=totals(i);return [ledgerLabel(i),i.customer.gstin,taxTreatment(i),...[i.nonTaxable?0:t.base,i.nonTaxable?t.base:0,t.cgst,t.sgst,t.igst,t.total].map(units)]})}
    const label=report==='Daily sales'?'Date':report==='Monthly sales'?'Month':'Customer'
    return {head:[label,'Invoices','Billed (INR)','Received (INR)','Outstanding (INR)'],rows:groupBy(i=>label==='Date'?i.date:label==='Month'?i.date.slice(0,7):i.customer.name+(i.customer.gstin?' · '+i.customer.gstin:'')).map(([key,group])=>[key,group.length,units(sum(group,i=>i.total)),units(sum(group,i=>i.received)),units(sum(group,i=>i.total-i.received))])}
  }
  const exportCsv=(filename:string,table:(string|number)[][])=>void run(async()=>{if(await call('csv',filename,csv(table)))message('CSV exported.')})
  return <div className={'app '+(collapsed?'collapsed':'')}>
    <aside className="sidebar"><div className="brand"><img src={defaults.logo} alt=""/><div><strong>M.M</strong><span>INVOICE STUDIO</span></div><button className="collapse" aria-label={collapsed?'Expand sidebar':'Collapse sidebar'} onClick={()=>setCollapsed(!collapsed)}>{collapsed?'›':'‹'}</button></div>
    <nav>{routes.map(r=><button key={r} title={r} className={route===r?'active':''} onClick={()=>nav(r)}><Icon path={icons[r]}/><span>{r}</span></button>)}</nav><div className="sidebar-footer"><i/> <span>Offline workspace</span></div></aside>
    <main><header className="topbar"><span>M.M INDUSTRIES</span><span className="today">{new Intl.DateTimeFormat('en-IN',{dateStyle:'long'}).format(new Date())}</span></header>
    <div className={'workspace '+(route==='New invoice'?'editor-space':'')}>
    <div className="page-head"><div><h1>{title}</h1>{route==='Dashboard'&&<p>Billing and payment overview</p>}{route==='New invoice'&&!invoice.number&&<p>Next invoice number <strong>{numberLabel(data.settings.next)}</strong></p>}</div>
    {route==='Dashboard'&&<button className="primary" onClick={()=>nav('New invoice')}><Icon path={icons['New invoice']}/>Create invoice</button>}
    {route==='New invoice'&&<div className="actions">
      {readonly?<><button onClick={()=>{const {id:_i,number:_n,numberText:_numberText,version:_v,company:_c,voidedAt:_voidedAt,voidReason:_voidReason,...copy}=invoice;setInvoice({...copy,date:today(),due:''});setDirty(true);setVoiding(false);setReason('');setDetails({payments:[],revisions:[]});setSnapshot(undefined)}}>Duplicate</button>{!invoice.voidedAt&&<><button onClick={()=>{setVoiding(false);setReason('');setRevising(true);setSnapshot(undefined)}}>Correct invoice</button><button disabled={busy||voiding} onClick={()=>{setVoiding(true);setReason('')}}>Void invoice</button></>}</>:<>{revising?<><button onClick={()=>stored&&view(stored)}>Cancel correction</button><button className="primary" disabled={busy} onClick={()=>void save('revise')}>Save correction</button></>:<><button disabled={busy} onClick={()=>void save('draft')}>Save draft</button><button className="primary" disabled={busy} onClick={()=>void save('issue')}>Issue invoice</button>{stored&&<button disabled={busy} onClick={()=>remove(stored,'delete')}>Delete draft</button>}</>}</>}
      <button disabled={!invoice.id||busy||dirty} onClick={()=>output('preview')}>Print preview</button><button disabled={!invoice.id||busy||dirty} onClick={()=>output('print')}>Print</button><button disabled={!invoice.id||busy||dirty} onClick={()=>output('pdf')}>Export PDF</button>
    </div>}
    </div>
    {notice&&<div role={notice.error?'alert':'status'} className={'notice '+(notice.error?'error':'')}>{notice.message}<button className="plain" onClick={()=>setNotice(undefined)} aria-label="Dismiss message">×</button></div>}
    {(route==='Company ledger'||route==='Payment management'||route==='Outstanding payments')&&<LedgerScreen key={route} data={{...data,customers:data.customers as Company[]}} settings={data.settings}
      mode={route==='Company ledger'?'companies':route==='Payment management'?'payments':'outstanding'} companyId={ledgerCompany} initialPeriod={ledgerPeriod} select={setLedgerCompany}
      invoke={call} refresh={refresh} open={view} create={customerForInvoice} editCompany={company=>{nav('Customers');setMaster(company??blankCustomer())}}/>}
    {route==='Dashboard'&&<>
      <section className="metrics">{[['Total invoices',String(issued.length)],['Total billed',money(sum(issued,i=>i.total))],['Received payments',money(sum(issued,i=>i.received))],['Outstanding',money(sum(issued,i=>i.total-i.received))],["This month’s billing",money(sum(issued.filter(i=>i.date.startsWith(today().slice(0,7))),i=>i.total))]].map(([label,value])=><div className="metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</section>
      <section className="panel"><div className="panel-head"><h2>Recent invoices</h2><button className="plain" onClick={()=>nav('Invoice history')}>View invoice history →</button></div><InvoiceTable rows={activeInvoices.slice(0,8)} view={view}/>{!activeInvoices.length&&<div className="empty-action"><button className="primary" onClick={()=>nav('New invoice')}>Create your first invoice</button></div>}</section>
    </>}
    {route==='Dashboard'&&<LedgerDashboard reminderDays={Number(data.settings.reminderDays)} data={{...data,customers:data.customers as Company[]}} open={ledgerRoute}/>}
    {route==='New invoice'&&<div className="editor">
      <div className="entry"><section className="panel padded"><h2>Invoice details</h2><fieldset disabled={readonly} className="form-grid">
        <label>Invoice number<input value={invoice.numberText??(invoice.number?numberLabel(invoice.number):'')} placeholder={numberLabel(data.settings.next)} onChange={e=>edit({numberText:e.target.value})}/></label>
        <SearchChoice label="Find a saved customer" choices={customerChoices(data)} onPick={customer=>{
          const due=new Date(invoice.date+'T00:00:00Z')
          if(customer.creditDays&&Number.isFinite(due.getTime()))due.setUTCDate(due.getUTCDate()+Number(customer.creditDays))
          edit({customer,terms:customer.terms||invoice.terms,due:customer.creditDays&&Number.isFinite(due.getTime())?due.toISOString().slice(0,10):invoice.due})
        }}/>
        {!readonly&&!invoice.customer.id&&<button type="button" onClick={()=>setCreateCompanyForInvoice(true)}>Add company to invoice</button>}
        {createCompanyForInvoice&&!readonly&&<div className="wide actions"><button type="button" onClick={()=>void run(async()=>{
          const id=await call<number>('customer',invoice.customer)
          await refresh();edit({customer:{...invoice.customer,id}});setCreateCompanyForInvoice(false);message('Company saved.')
        })}>Save entered company</button><button type="button" onClick={()=>setCreateCompanyForInvoice(false)}>Cancel</button></div>}
        <Field label="Customer name" value={invoice.customer.name} onChange={name=>edit({customer:{...invoice.customer,name,id:undefined}})}/>
        <Field label="Customer address" type="area" wide value={invoice.customer.address} onChange={address=>edit({customer:{...invoice.customer,address}})}/>
        <Field label="Customer GSTIN" value={invoice.customer.gstin} onChange={gstin=>edit({customer:{...invoice.customer,gstin}})}/>
        <Field label="Invoice date" type="date" value={invoice.date} onChange={date=>edit({date})}/>
        <Field label="Purchase order no." value={invoice.po} onChange={po=>edit({po})}/>
        <Field label="DC number" value={invoice.dc} onChange={dc=>edit({dc})}/>
        <Field label="Payment terms" value={invoice.terms} onChange={terms=>edit({terms})}/>
        <Field label="Due date" type="date" value={invoice.due} onChange={due=>edit({due})}/>
        <label>Tax treatment<select aria-label="Tax treatment" value={invoice.nonTaxable?'none':invoice.igst?'igst':'local'} onChange={e=>edit({igst:e.target.value==='igst',nonTaxable:e.target.value==='none'})}><option value="local">CGST + SGST</option><option value="igst">IGST</option><option value="none">Non-taxable (No GST)</option></select></label>
      </fieldset></section>
      <section className="panel padded"><h2>Line items</h2>
      <fieldset disabled={readonly}>{invoice.items.map((item,n)=><div className="line" key={n}><div className="line-head"><strong>Item {n+1}</strong><span>{tally?money(tally.rows[n].base):'—'}</span>{!readonly&&invoice.items.length>1&&<button className="plain" onClick={()=>edit({items:invoice.items.filter((_,k)=>k!==n)})}>Remove</button>}</div><div className="form-grid">
        <SearchChoice label="Find a saved product" choices={productChoices(data)} onPick={({id:_id,...p})=>editItem(n,p)}/>
        <Field label="Product name" value={item.name} onChange={name=>editItem(n,{name})}/>
        <Field label="Description" value={item.description} type="area" wide onChange={description=>editItem(n,{description})}/>
        {fields(item,[['part','Part number'],['hsn','HSN / SAC'],['qty','Quantity','number'],['rate','Rate (₹)','number'],...(invoice.nonTaxable?[]:[['gst','GST (%)','number'] as [string,string,string]])],(k,v)=>editItem(n,{[k]:v}))}
      </div></div>)}
      {!readonly&&<button onClick={()=>edit({items:[...invoice.items,blankItem(data.settings.gst)]})} disabled={invoice.items.length>=300}>+ Add item</button>}
      </fieldset></section>
      {voiding&&<section className="panel padded"><h2>Void invoice</h2><Field label="Reason for voiding" type="area" value={reason} onChange={setReason}/><div className="actions"><button className="primary" disabled={busy} onClick={()=>remove(stored,'void')}>Confirm void</button><button onClick={()=>{setVoiding(false);setReason('')}}>Cancel</button></div></section>}
      {invoice.voidedAt&&<section className="panel padded"><h2>Invoice voided</h2><p>{new Date(invoice.voidedAt).toLocaleString('en-IN')} · {invoice.voidReason}</p></section>}
      {revising&&<section className="panel padded"><h2>Correction reason</h2><Field label="Reason for your records" type="area" value={reason} onChange={setReason}/></section>}
      {readonly&&stored&&<section className="panel padded"><h2>Payments <span className={'badge '+status(stored).toLowerCase().replaceAll(' ','-')}>{status(stored)}</span></h2><p>Received <strong>{money(stored.received)}</strong> · Balance <strong>{money(stored.voidedAt?0:stored.total-stored.received)}</strong></p>
        {!stored.voidedAt&&stored.total>stored.received&&<form className="form-grid" onSubmit={e=>{e.preventDefault();void run(async()=>{
          await call('payment',stored.id,payment);setDetails(await call<Detail>('details',stored.id));await refresh();setPayment({date:today(),amount:'',note:''});message('Payment recorded.')
        })}}>{fields(payment,[['date','Payment date','date'],['amount','Amount received (₹)','number'],['note','Reference or note','area']],(k,v)=>setPayment({...payment,[k]:v}))}<button className="primary" disabled={busy}>Record payment</button></form>}
        {details.payments.map((p,n)=><div className="record" key={n}><span>{p.date} {p.note}{p.state==='reversed'?' · Reversed':''}</span><strong>{money(p.amount)}</strong></div>)}
      </section>}
      {readonly&&details.revisions.length>0&&<section className="panel padded"><h2>Revision history</h2>{details.revisions.map((r,n)=><div className="record" key={n}><span>Version {r.data.version} · {numberLabel(r.data.number)} · {new Date(r.changed_at).toLocaleString('en-IN')}<br/>{r.reason}</span><button onClick={()=>setSnapshot(r.data)}>Preview</button></div>)}</section>}
      </div><section className="preview"><div className="preview-bar"><strong>{snapshot?'Revision '+snapshot.version:'A4 invoice preview'}</strong>{snapshot?<button onClick={()=>setSnapshot(undefined)}>Current version</button>:<span>{tally?money(tally.total):'Check item values'}</span>}</div>{preview?<Paper html={preview}/>:<div className="empty">Enter valid quantities, rates and tax percentages to preview the invoice.</div>}</section>
    </div>}
    {route==='Invoice history'&&<section className="panel"><div className="toolbar"><label>Search invoices<input id="history-search" type="search" value={query} placeholder="Invoice, customer, PO or DC" onChange={e=>setQuery(e.target.value)}/></label>{filterDates}<label>Status<select aria-label="Invoice status" value={historyStatus} onChange={e=>setHistoryStatus(e.target.value)}><option value="all">All invoices</option><option value="active">Exclude voided</option><option value="voided">Voided only</option></select></label><button onClick={()=>{setQuery('');setRange({from:'',to:''});filterCustomer(undefined);setHistoryStatus('all')}}>Reset</button><button onClick={()=>exportCsv('invoice-records.csv',[['Invoice','Date','Due date','Customer','Address','GSTIN','PO','DC','Terms','Tax treatment','Taxable (INR)','Non-taxable (INR)','CGST (INR)','SGST (INR)','IGST (INR)','Billed (INR)','Received (INR)','Outstanding (INR)','Status','Void reason'],...invoiceRows.map(i=>{const t=totals(i);return [ledgerLabel(i),i.date,i.due,i.customer.name,i.customer.address,i.customer.gstin,i.po,i.dc,i.terms,taxTreatment(i),...[i.nonTaxable?0:t.base,i.nonTaxable?t.base:0,t.cgst,t.sgst,t.igst,i.total,i.received,i.voidedAt?0:i.total-i.received].map(n=>amount(n).replaceAll(',','')),status(i),i.voidReason??'']})])}>Export CSV</button></div>
      {customerFilter&&<div className="panel-head"><span>Customer history · {data.customers.find(c=>c.id===customerFilter)?.name}</span><button className="plain" onClick={()=>filterCustomer(undefined)}>Show all customers</button></div>}
      {historyVoid&&<form className="padded" onSubmit={e=>{e.preventDefault();remove(historyVoid,'void',true)}}>
        <h2>Void {numberLabel(historyVoid.number)}</h2>
        <label>Reason for voiding<textarea autoFocus required rows={2} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <div className="actions"><button className="primary" disabled={busy}>Confirm void</button><button type="button" disabled={busy} onClick={()=>{setHistoryVoid(undefined);setReason('')}}>Cancel</button></div>
      </form>}
      <InvoiceTable rows={invoiceRows} view={view} busy={busy||Boolean(historyVoid)} onRemove={i=>{
        if(i.number){setNotice(undefined);setReason('');setHistoryVoid(i)}
        else remove(i,'delete',true)
      }}/>
    </section>}
    {(route==='Customers'||route==='Products')&&(()=>{
      const customers=route==='Customers'
      const rows=customers?data.customers:data.products
      return <div className="master-grid"><section className="panel"><div className="toolbar"><label>Search {route.toLowerCase()}<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder={customers?'Name or GSTIN':'Name, part number or HSN'}/></label><button className="primary" onClick={()=>setMaster(customers?blankCustomer():blankItem(data.settings.gst))}>+ Add {customers?'customer':'product'}</button></div>
        <div className="table-scroll"><table><thead><tr><th>Name</th><th>{customers?'GSTIN':'Part number'}</th><th></th></tr></thead><tbody>{rows.filter(x=>norm([x.name,'gstin' in x?x.gstin:x.part,'hsn' in x?x.hsn:''].join(' ')).includes(norm(query))).map(x=><tr key={x.id}><td><strong>{x.name}</strong></td><td>{('gstin' in x?x.gstin:x.part)||'—'}</td><td><div className="actions"><button onClick={()=>setMaster(x)}>Edit</button>{customers&&<button onClick={()=>{nav('Invoice history');filterCustomer(x.id)}}>Invoices</button>}</div></td></tr>)}</tbody></table></div>{!rows.length&&<div className="empty">No {route.toLowerCase()} saved yet.</div>}
      </section>{master&&<section className="panel padded"><h2>{master.id?'Edit':'Add'} {customers?'customer':'product'}</h2><form className="form-grid" onSubmit={e=>{e.preventDefault();void run(async()=>{if(customers){
          const name=norm(master.name.trim()).replace(/[^\p{L}\p{N}]/gu,'')
          const similar=data.customers.some(c=>c.id!==master.id&&name.length>2&&norm(c.name).replace(/[^\p{L}\p{N}]/gu,'').includes(name))
          if(similar&&!window.confirm('A company with a similar name exists. Save this company?'))return
        }
        await call(customers?'customer':'product',master);await refresh();setMaster(undefined);message(customers?'Customer saved.':'Product saved.')})}}>
        {fields(master,customers?[['name','Customer name'],['gstin','GSTIN'],['address','Billing address','area'],['shipping','Shipping address','area'],['contact','Contact person'],['phone','Mobile number'],['email','Email','email'],['state','State'],['stateCode','State code'],['terms','Payment terms'],['creditDays','Credit days','number'],['notes','Notes','area']]:[['name','Product name'],['part','Part number'],['hsn','HSN / SAC'],['rate','Default rate (₹)','number'],['gst','Default GST (%)','number'],['description','Description','area']],(k,v)=>setMaster({...master,[k]:v}))}
        {customers&&'gstin' in master&&<label className="check wide"><input type="checkbox" checked={Boolean(master.inactive)} onChange={e=>setMaster({...master,inactive:e.target.checked})}/>Archive company</label>}
        <div className="actions wide"><button className="primary" disabled={busy}>Save {customers?'customer':'product'}</button><button type="button" onClick={()=>setMaster(undefined)}>Cancel</button></div></form></section>}</div>
    })()}
    {route==='Reports'&&(()=>{
      const r=makeReport()
      return <section className="panel"><div className="toolbar"><label>Report<select value={report} onChange={e=>setReport(e.target.value)}>{['Daily sales','Monthly sales','Customer-wise sales','GST summary','Outstanding payments'].map(x=><option key={x}>{x}</option>)}</select></label>{filterDates}<button onClick={()=>exportCsv(report.toLowerCase().replaceAll(' ','-')+'.csv',[r.head,...r.rows])}>Export CSV</button></div>
      <div className="table-scroll"><table><thead><tr>{r.head.map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{r.rows.map((row,n)=><tr key={n}>{row.map((x,k)=><td key={k}>{x||'—'}</td>)}</tr>)}</tbody></table></div>{!r.rows.length&&<div className="empty">No matching records for this report.</div>}</section>
    })()}
    {route==='Settings'&&<><form className="settings-grid" onSubmit={e=>{e.preventDefault();void run(async()=>{await call('settings',settings);await refresh();message('Settings saved.')})}}>
      <section className="panel padded"><h2>Company information</h2><div className="form-grid">{fields(settings,[['company','Company name'],['gstin','GSTIN'],['mobile','Mobile no.'],['email','Email','email'],['address','Registered address','area']],(k,v)=>setSettings({...settings,[k]:v}))}
      <label className="wide">Company logo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>2100000){message('Choose a logo under 2 MB.',true);return}const reader=new FileReader();reader.onload=()=>setSettings(s=>({...s,logo:String(reader.result)}));reader.onerror=()=>message('Could not read the logo file.',true);reader.readAsDataURL(file)}}/></label>
      {settings.logo&&<div className="actions wide"><img className="logo-preview" alt="Current logo" src={settings.logo}/><button type="button" onClick={()=>setSettings({...settings,logo:''})}>Remove logo</button></div>}</div></section>
      <section className="panel padded"><h2>Bank details</h2><div className="form-grid">{fields(settings,[['bank','Bank'],['holder','Account holder'],['account','Account number'],['ifsc','IFSC'],['accountType','Account type'],['branch','Branch code']],(k,v)=>setSettings({...settings,[k]:v}))}</div></section>
      <section className="panel padded"><h2>Invoice defaults</h2><div className="form-grid">{fields(settings,[['next','Next invoice number','number'],['gst','Default GST (%)','number'],['terms','Default payment terms','area'],['reminderDays','Payment reminder days','number'],['backupRetention','Backup retention days','number']],(k,v)=>setSettings({...settings,[k]:k==='next'?Number(v):v}))}<label className="wide">Preferred printer<select value={settings.printer} onChange={e=>setSettings({...settings,printer:e.target.value})}><option value="">Windows default</option>{settings.printer&&!printers.some(p=>p.name===settings.printer)&&<option value={settings.printer}>{settings.printer} (unavailable)</option>}{printers.map(p=><option value={p.name} key={p.name}>{p.label}</option>)}</select></label></div></section>
      <section className="panel padded"><h2>Storage folders</h2>{(['pdfFolder','backupFolder'] as const).map(k=><div className="folder" key={k}><Field label={k==='pdfFolder'?'PDF export folder':'Automatic backup folder'} value={settings[k]} onChange={v=>setSettings({...settings,[k]:v})}/><button type="button" onClick={()=>void run(async()=>{const path=await call<string|undefined>('folder');if(path)setSettings(s=>({...s,[k]:path}))})}>Browse</button></div>)}<p>Automatic backups run daily while the app is open. A blank folder uses local app storage.</p></section>
      <div className="wide"><button className="primary" disabled={busy}>Save settings</button></div>
    </form><section className="panel padded backup"><h2>Database backup and restore</h2>{data.autoBackupError&&<p role="alert">Automatic backup failed: {data.autoBackupError}</p>}<div className="actions"><button disabled={busy} onClick={()=>void run(async()=>{if(await call('backup'))message('Database backup saved.')})}>Save backup as</button><button disabled={busy} onClick={()=>void run(async()=>{await call('backupNow');await refresh();message('Today’s automatic backup was updated.')})}>Update daily backup</button><button disabled={busy} onClick={()=>void run(async()=>{if(await call('restore')){await refresh();message('Database restored.')}})}>Restore backup</button></div></section></>}
    </div></main></div>
}
createRoot(document.getElementById('root')!).render(<App/>)

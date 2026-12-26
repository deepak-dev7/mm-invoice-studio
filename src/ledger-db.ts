import {decimal,minor,numberLabel,totals} from './core'
import type {Invoice} from './core'
import {date,id,obj,text} from './db'
import type {Store} from './db'

export const ledgerSchema=`
CREATE TABLE receipts(id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES customers(id), date TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>0), method TEXT NOT NULL, reference TEXT NOT NULL, bank TEXT NOT NULL,
 cheque TEXT NOT NULL, note TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('confirmed','pending','bounced','reversed')));
CREATE INDEX receipts_company ON receipts(company_id,date);
CREATE TABLE opening_balances(id INTEGER PRIMARY KEY,company_id INTEGER NOT NULL REFERENCES customers(id),date TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount<>0),note TEXT NOT NULL);
CREATE TABLE allocations(id INTEGER PRIMARY KEY,receipt_id INTEGER NOT NULL REFERENCES receipts(id),
 invoice_id INTEGER REFERENCES invoices(id),opening_id INTEGER REFERENCES opening_balances(id),
 amount INTEGER NOT NULL CHECK(amount>0),date TEXT NOT NULL,reversed_on TEXT,
 CHECK((invoice_id IS NULL)<>(opening_id IS NULL)));
CREATE INDEX allocations_invoice ON allocations(invoice_id);
CREATE INDEX allocations_receipt ON allocations(receipt_id);
CREATE TABLE credit_allocations(id INTEGER PRIMARY KEY,credit_id INTEGER NOT NULL REFERENCES opening_balances(id),
 invoice_id INTEGER REFERENCES invoices(id),opening_id INTEGER REFERENCES opening_balances(id),
 amount INTEGER NOT NULL CHECK(amount>0),date TEXT NOT NULL,reversed_on TEXT,
 CHECK((invoice_id IS NULL)<>(opening_id IS NULL)));
CREATE INDEX credit_invoice ON credit_allocations(invoice_id);
CREATE TABLE legacy_reversals(payment_id INTEGER PRIMARY KEY REFERENCES payments(id),date TEXT NOT NULL,reason TEXT NOT NULL);
CREATE TABLE ledger_events(id INTEGER PRIMARY KEY,company_id INTEGER REFERENCES customers(id),kind TEXT NOT NULL,
 record_id INTEGER NOT NULL,at TEXT NOT NULL,data TEXT NOT NULL);
CREATE VIEW effective_payments AS
 SELECT p.invoice_id,p.date,p.amount,p.note FROM payments p LEFT JOIN legacy_reversals r ON r.payment_id=p.id WHERE r.payment_id IS NULL
 UNION ALL SELECT a.invoice_id,a.date,a.amount,r.note FROM allocations a JOIN receipts r ON r.id=a.receipt_id
 WHERE a.invoice_id IS NOT NULL AND a.reversed_on IS NULL AND r.state='confirmed'
 UNION ALL SELECT invoice_id,date,amount,'Opening credit allocated' FROM credit_allocations
 WHERE invoice_id IS NOT NULL AND reversed_on IS NULL;
`
export const methods=['Cash','UPI','NEFT','RTGS','IMPS','Cheque','Bank Transfer','Other']
export const fiscalYear=(day:string)=>Number(day.slice(0,4))-(day.slice(5,7)<'04'?1:0)
export const invoiceLabel=(i:Pick<Invoice,'number'|'manualRef'>)=>i.manualRef||numberLabel(i.number)
export const formatDate=(day:string)=>day?day.split('-').reverse().join('/'):''
export const currencyInput=(v:unknown,label:string)=>minor(decimal(v,label,999999999,2))
const num=(value:unknown)=>Number(value??0)

export class Ledger {
 constructor(private store:Store){}
 get db(){return this.store.db}
 audit(company:number|undefined,kind:string,key:number,data:unknown){
   this.db.prepare('INSERT INTO ledger_events(company_id,kind,record_id,at,data) VALUES(?,?,?,?,?)')
     .run(company??null,kind,key,new Date().toISOString(),JSON.stringify(data))
 }
 company(key:unknown){
   const row=this.db.prepare('SELECT id,data FROM customers WHERE id=?').get(id(key))
   if(!row)throw Error('Company no longer exists.')
   return {...JSON.parse(String(row.data)),id:Number(row.id)} as Invoice['customer'] & {id:number}
 }
 link(snapshot:Invoice['customer'],migrating=false){
   if(snapshot.id!==undefined)return this.company(snapshot.id).id
   const matches=this.db.prepare('SELECT id,data FROM customers ORDER BY id').all().map(row=>({...JSON.parse(String(row.data)),id:row.id})).filter(c=>snapshot.gstin
     ?c.gstin===snapshot.gstin
     :!c.gstin&&String(c.name).trim().toLowerCase()===snapshot.name.toLowerCase()&&String(c.address).trim().toLowerCase()===snapshot.address.toLowerCase())
   if(matches.length===1)return Number(matches[0].id)
   if(matches.length>1) {
     const exact=matches.filter(c=>c.name===snapshot.name&&c.address===snapshot.address)
     if(exact.length===1)return Number(exact[0].id)
     if(!migrating)throw Error('Several companies match. Select the intended company from the list.')
     const unlinked=this.db.prepare("SELECT id FROM customers WHERE json_extract(data,'$.legacyIdentity')=?").get(JSON.stringify([snapshot.gstin,snapshot.name,snapshot.address]))
     if(unlinked)return Number(unlinked.id)
     return Number(this.db.prepare('INSERT INTO customers(data) VALUES(?)').run(JSON.stringify({...snapshot,gstin:'',legacyIdentity:JSON.stringify([snapshot.gstin,snapshot.name,snapshot.address])})).lastInsertRowid)
   }
   return Number(this.store.master('customers',snapshot))
 }
 opening(key:unknown,value:unknown){
   const company=this.company(key),x=obj(value),day=date(x.date)
   const amount=currencyInput(x.amount,'Opening balance')
   if(!amount||(x.kind!=='debit'&&x.kind!=='credit'))throw Error('Enter a positive amount and select debit or credit.')
   const note=text(x.note,1000,true)
   return this.store.tx(()=>{
     const key=Number(this.db.prepare('INSERT INTO opening_balances(company_id,date,amount,note) VALUES(?,?,?,?)')
       .run(company.id,day,x.kind==='credit'?-amount:amount,note).lastInsertRowid)
     this.audit(company.id,'Opening balance',key,{day,amount,kind:x.kind,note})
     return key
   })
 }
 private targets(company:number,day:string){
   const invoices=this.store.list().filter(i=>i.number&&!i.voidedAt&&i.customer.id===company&&i.date<=day&&i.total>i.received)
     .map(i=>({key:i.id,kind:'invoice' as const,date:i.date,label:invoiceLabel(i),balance:i.total-i.received}))
   const openings=this.db.prepare(`SELECT o.*,COALESCE((SELECT SUM(a.amount) FROM allocations a JOIN receipts r ON r.id=a.receipt_id
     WHERE a.opening_id=o.id AND a.reversed_on IS NULL AND r.state='confirmed'),0)
     +COALESCE((SELECT SUM(amount) FROM credit_allocations WHERE opening_id=o.id AND reversed_on IS NULL),0) received
     FROM opening_balances o WHERE o.company_id=? AND o.date<=? AND o.amount>0`).all(company,day)
     .map(o=>({key:num(o.id),kind:'opening' as const,date:String(o.date),label:'Opening balance',balance:num(o.amount)-num(o.received)})).filter(o=>o.balance>0)
   return [...invoices,...openings].sort((a,b)=>a.date.localeCompare(b.date)||a.key-b.key)
 }
 private plan(company:number,day:string,available:number,mode:unknown,selected:unknown){
   if(mode!=='manual'&&mode!=='oldest'&&mode!=='advance')throw Error('Choose an allocation mode.')
   const targets=this.targets(company,day)
   const requested=mode==='manual'?(Array.isArray(selected)?selected:[]):[]
   let remaining=available
   const plan=[]
   if(mode==='manual'){
     const seen=new Set<string>()
     for(const raw of requested){
       const entry=obj(raw),key=id(entry.key),kind=entry.kind
       const target=targets.find(t=>t.key===key&&t.kind===kind)
       const amount=currencyInput(entry.amount,'Allocation')
       const token=String(kind)+':'+key
       if(!target||amount<=0||amount>target.balance||amount>remaining||seen.has(token))throw Error('An allocation exceeds the available amount or invoice balance, or belongs to another company.')
       seen.add(token);remaining-=amount;plan.push({...target,amount})
     }
   } else if(mode==='oldest') {
     for(const target of targets){
       const amount=Math.min(remaining,target.balance)
       if(amount<=0)break
       remaining-=amount;plan.push({...target,amount})
     }
   }
   return {plan,remaining,targets}
 }
 private postAllocations(receipt:number,day:string,plan:ReturnType<Ledger['plan']>['plan']){
   const insert=this.db.prepare('INSERT INTO allocations(receipt_id,invoice_id,opening_id,amount,date) VALUES(?,?,?,?,?)')
   for(const line of plan)insert.run(receipt,line.kind==='invoice'?line.key:null,line.kind==='opening'?line.key:null,line.amount,day)
 }
 receipt(key:unknown,value:unknown,preview=false){
   const company=this.company(key),x=obj(value),day=date(x.date),amount=currencyInput(x.amount,'Payment amount')
   if(amount<=0)throw Error('Enter a positive payment amount.')
   const method=text(x.method,40,true)
   if(!methods.includes(method))throw Error('Choose a valid payment method.')
   const state=method==='Cheque'&&x.pending===true?'pending':'confirmed'
   const reference=text(x.reference??'',250),bank=text(x.bank??'',250),cheque=text(x.cheque??'',100),note=text(x.note??'',1000)
   const work=()=>{
     const corrected=x.correct===undefined?undefined:obj(x.correct)
     if(corrected){
       const old=id(corrected.key)
       const owner=corrected.legacy===true
         ?this.db.prepare("SELECT json_extract(i.data,'$.customer.id') id FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.id=?").get(old)?.id
         :this.db.prepare('SELECT company_id id FROM receipts WHERE id=?').get(old)?.id
       if(Number(owner)!==company.id)throw Error('A correction must belong to this company.')
       this.paymentAction(old,{action:corrected.legacy===true?'reverse-legacy':'reverse',date:day,reason:corrected.reason})
     }
     const result=this.plan(company.id,day,amount,state==='pending'?'advance':x.mode,x.allocations)
     if(preview)return result
     const receipt=Number(this.db.prepare('INSERT INTO receipts(company_id,date,amount,method,reference,bank,cheque,note,state) VALUES(?,?,?,?,?,?,?,?,?)')
       .run(company.id,day,amount,method,reference,bank,cheque,note,state).lastInsertRowid)
     this.postAllocations(receipt,day,result.plan)
     this.audit(company.id,'Payment recorded',receipt,{day,amount,method,reference,bank,cheque,note,state,allocations:result.plan})
     return {...result,id:receipt}
   }
   if(!preview)return this.store.tx(work)
   if(x.correct===undefined)return work()
   this.db.exec('SAVEPOINT receipt_preview')
   try {return work()}finally{this.db.exec('ROLLBACK TO receipt_preview; RELEASE receipt_preview')}
 
 }
 paymentAction(key:unknown,value:unknown){
   const x=obj(value),receipt=id(key),action=text(x.action,30,true),day=date(x.date),reason=text(x.reason,1000,true)
   return this.store.tx(()=>{
     if(action==='apply-credit'||action==='reverse-credit'){
       const credit=this.db.prepare('SELECT * FROM opening_balances WHERE id=? AND amount<0').get(receipt)
       if(!credit||day<String(credit.date))throw Error('Opening credit or action date is invalid.')
       const company=num(credit.company_id)
       if(action==='reverse-credit'){
         if(!this.db.prepare('UPDATE credit_allocations SET reversed_on=? WHERE id=? AND credit_id=? AND reversed_on IS NULL AND date<=?').run(day,id(x.allocation),receipt,day).changes)
           throw Error('Credit allocation cannot be reversed on this date.')
       }else{
         const used=num(this.db.prepare('SELECT SUM(amount) n FROM credit_allocations WHERE credit_id=? AND reversed_on IS NULL').get(receipt)?.n)
         const plan=this.plan(company,day,-num(credit.amount)-used,'oldest',[])
         if(!plan.plan.length)throw Error('There are no outstanding balances for this credit.')
         for(const line of plan.plan)this.db.prepare('INSERT INTO credit_allocations(credit_id,invoice_id,opening_id,amount,date) VALUES(?,?,?,?,?)')
           .run(receipt,line.kind==='invoice'?line.key:null,line.kind==='opening'?line.key:null,line.amount,day)
       }
       this.audit(company,action==='apply-credit'?'Opening credit applied':'Credit allocation reversed',receipt,{day,reason})
       return
     }
     if(action==='reverse-legacy'){
       const payment=this.db.prepare('SELECT * FROM payments WHERE id=?').get(receipt)
       if(!payment||day<String(payment.date)||this.db.prepare('SELECT 1 FROM legacy_reversals WHERE payment_id=?').get(receipt))throw Error('Payment cannot be reversed on this date.')
       const item=this.store.get(payment.invoice_id)
       this.db.prepare('INSERT INTO legacy_reversals VALUES(?,?,?)').run(receipt,day,reason)
       this.audit(item.customer.id,'Payment reversed',receipt,{day,reason,legacy:true})
       return
     }
     const row=this.db.prepare('SELECT * FROM receipts WHERE id=?').get(receipt)
     if(!row||day<String(row.date))throw Error('Payment not found or action date precedes the payment.')
     const company=num(row.company_id)
     if(action==='clear'&&row.state==='pending') {
       this.db.prepare("UPDATE receipts SET state='confirmed' WHERE id=?").run(receipt)
       const result=this.plan(company,day,num(row.amount),x.mode??'advance',x.allocations)
       this.postAllocations(receipt,day,result.plan)
       this.audit(company,'Cheque cleared',receipt,{day,reason,allocations:result.plan})
     } else if(action==='unallocate'&&row.state==='confirmed'){
       const allocation=id(x.allocation)
       if(!this.db.prepare('UPDATE allocations SET reversed_on=? WHERE id=? AND receipt_id=? AND reversed_on IS NULL AND date<=?').run(day,allocation,receipt,day).changes)
         throw Error('Allocation cannot be reversed on this date.')
       this.audit(company,'Allocation reversed',receipt,{day,reason,allocation})
     } else if(action==='bounce'&&row.method==='Cheque'&&['pending','confirmed'].includes(String(row.state))||action==='reverse'&&row.state==='confirmed') {
       if(this.db.prepare('SELECT 1 FROM allocations WHERE receipt_id=? AND reversed_on IS NULL AND date>?').get(receipt,day))
         throw Error('The reversal date cannot precede a payment allocation.')
       this.db.prepare('UPDATE allocations SET reversed_on=? WHERE receipt_id=? AND reversed_on IS NULL').run(day,receipt)
       this.db.prepare('UPDATE receipts SET state=? WHERE id=?').run(action==='bounce'?'bounced':'reversed',receipt)
       this.audit(company,action==='bounce'?'Cheque bounced':'Payment reversed',receipt,{day,reason})
     } else if(action==='allocate'&&row.state==='confirmed'){
       const used=num(this.db.prepare('SELECT SUM(amount) n FROM allocations WHERE receipt_id=? AND reversed_on IS NULL').get(receipt)?.n)
       const result=this.plan(company,day,num(row.amount)-used,x.mode,x.allocations)
       if(!result.plan.length)throw Error('There is no available allocation for this payment.')
       this.postAllocations(receipt,day,result.plan)
       this.audit(company,'Advance allocated',receipt,{day,reason,allocations:result.plan})
     } else throw Error('This action is unavailable for the payment.')
   })
 }
 snapshot(){
   return {
     receipts:this.db.prepare('SELECT * FROM receipts ORDER BY date DESC,id DESC').all(),
     allocations:this.db.prepare('SELECT * FROM allocations ORDER BY id').all(),
     credits:this.db.prepare('SELECT * FROM credit_allocations ORDER BY id').all(),
     openings:this.db.prepare('SELECT * FROM opening_balances ORDER BY date,id').all(),
     legacy:this.db.prepare(`SELECT p.*,r.date reversed_on,r.reason,CAST(json_extract(i.data,'$.customer.id') AS INTEGER) company_id
       FROM payments p JOIN invoices i ON i.id=p.invoice_id LEFT JOIN legacy_reversals r ON r.payment_id=p.id ORDER BY p.date DESC,p.id DESC`).all(),
     revisions:this.db.prepare('SELECT invoice_id,changed_at,data FROM revisions ORDER BY changed_at,id').all().map(r=>({...r,data:JSON.parse(String(r.data))})),
     events:this.db.prepare('SELECT * FROM ledger_events ORDER BY id DESC').all().map(row=>({...row,data:JSON.parse(String(row.data))}))
   }
 }
}

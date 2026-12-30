import {DatabaseSync} from 'node:sqlite'
import {defaults,decimal,minor,totals,numberLabel,parseInvoiceNumber} from './core'
import type {Invoice,Customer,Product,Settings} from './core'

const stringify=JSON.stringify
const parse=JSON.parse
export const text = (value:unknown,limit=250,required=false):string => {
  if(typeof value!=='string'||value.length>limit||(required&&!value.trim())) throw Error('A required field is missing or a text field is too long.')
  return value.trim()
}
const obj = (value:unknown):Record<string,unknown> => {
  if(!value||typeof value!=='object'||Array.isArray(value)) throw Error('Invalid record.')
  return value as Record<string,unknown>
}
export const id = (value:unknown):number => {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1) throw Error('Invalid record ID or number.')
  return value
}
export const date = (value:unknown,optional=false) => {
  const s=text(value,10,!optional)
  if(!s&&optional) return s
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s) throw Error('Enter a valid date.')
  return s
}
const gstin = (value:unknown) => {
  const s=text(value,15).toUpperCase()
  if(s&&!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(s)) throw Error('Enter a valid 15-character GSTIN.')
  return s
}
function customer(value:unknown,required:boolean):Customer {
  const x=obj(value)
  return {name:text(x.name,250,required),address:text(x.address,3000),gstin:gstin(x.gstin),...(x.id===undefined?{}:{id:id(x.id)})}
}
function product(value:unknown,required:boolean,applyGst=true):Product {
  const x=obj(value)
  const rate=text(x.rate,22), gst=text(x.gst,22)
  decimal(rate,'Rate',999999999,4,!required)
  if(applyGst) decimal(gst,'GST',100,2,!required)
  return {name:text(x.name,250),description:text(x.description,15000),part:text(x.part,100),hsn:text(x.hsn,30),rate,gst}
}
export const SCHEMA_VERSION=2
export type Stored = Invoice & {id:number; version:number; total:number; received:number}
export class Store {
  db:DatabaseSync
  constructor(path:string) {
    this.db=new DatabaseSync(path)
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE')
    const version=Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
    if(version>SCHEMA_VERSION) throw Error('This database requires a newer version of Invoice Studio.')
    if(version===0) this.db.exec(`BEGIN;
      CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      CREATE TABLE customers(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE products(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE invoices(id INTEGER PRIMARY KEY, number INTEGER UNIQUE, version INTEGER NOT NULL, data TEXT NOT NULL, total INTEGER NOT NULL);
      CREATE TABLE payments(id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), date TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0), note TEXT NOT NULL);
      CREATE INDEX payments_invoice ON payments(invoice_id);
      CREATE TABLE revisions(id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), changed_at TEXT NOT NULL, reason TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX revisions_invoice ON revisions(invoice_id);
      PRAGMA user_version=1; COMMIT;`)
    if(version<2) this.db.exec(`BEGIN;
      ALTER TABLE invoices ADD COLUMN removed_at TEXT;
      ALTER TABLE invoices ADD COLUMN void_reason TEXT;
      PRAGMA user_version=2; COMMIT;`)
  }
  tx<T>(fn:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE')
    try {const value=fn();this.db.exec('COMMIT');return value}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  settings():Settings {return {...defaults,...parse(String(this.db.prepare('SELECT data FROM settings WHERE id=1').get()?.data??'{}'))}}
  private writeSettings(s:Settings) {this.db.prepare('INSERT INTO settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(stringify(s))}
  saveSettings(value:unknown) {
    const x=obj(value)
    const s={...defaults}
    for(const k of Object.keys(defaults) as (keyof Settings)[]) {
      if(k==='next') continue
      s[k]=text(x[k],k==='logo'?3000000:3000,k==='company')
    }
    s.next=id(x.next)
    if(s.next>999999999) throw Error('Starting number is too large.')
    s.gstin=gstin(s.gstin)
    decimal(s.gst,'Default GST',100,2)
    if(s.logo&&!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s.logo)) throw Error('Choose a PNG, JPEG or WebP logo.')
    this.tx(()=>{
      const last=Number(this.db.prepare(`SELECT COALESCE(MAX(n),0) AS n FROM (
        SELECT number AS n FROM invoices UNION ALL
        SELECT json_extract(r.data,'$.number') AS n FROM revisions r JOIN invoices i ON i.id=r.invoice_id WHERE i.number IS NOT NULL
      )`).get()?.n)
      if(s.next<=last) throw Error('The next number must be higher than '+numberLabel(last)+'.')
      this.writeSettings(s)
    })
    return s
  }
  master(table:'customers'|'products', value?:unknown) {
    if(value===undefined) return this.db.prepare('SELECT id,data FROM '+table+' ORDER BY id DESC').all().map(row=>({...parse(String(row.data)),id:row.id}))
    const x=obj(value)
    const data=table==='customers'?customer(x,true):product(x,true)
    if(!data.name) throw Error('Enter a name.')
    if(x.id===undefined) return Number(this.db.prepare('INSERT INTO '+table+'(data) VALUES(?)').run(stringify(data)).lastInsertRowid)
    if(!this.db.prepare('UPDATE '+table+' SET data=? WHERE id=?').run(stringify(data),id(x.id)).changes) throw Error('Record no longer exists.')
    return x.id
  }
  list():Stored[] {
    return this.db.prepare(`SELECT i.*, COALESCE(p.received,0) received FROM invoices i
      LEFT JOIN (SELECT invoice_id,SUM(amount) received FROM payments GROUP BY invoice_id) p ON p.invoice_id=i.id WHERE i.removed_at IS NULL OR i.number IS NOT NULL ORDER BY i.id DESC`).all().map(r=>this.deserialize(r))
  }
  private deserialize(r:Record<string,unknown>):Stored {
    return {...parse(String(r.data)),id:Number(r.id),number:r.number===null?undefined:Number(r.number),version:Number(r.version),total:Number(r.total),received:Number(r.received??0),voidedAt:r.removed_at?String(r.removed_at):undefined,voidReason:r.void_reason?String(r.void_reason):undefined}
  }
  get(raw:unknown):Stored {
    const key=id(raw)
    const r=this.db.prepare('SELECT *, (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=?) received FROM invoices WHERE id=? AND (removed_at IS NULL OR number IS NOT NULL)').get(key,key)
    if(!r) throw Error('Invoice no longer exists.')
    return this.deserialize(r)
  }
  save(value:unknown,action:unknown,reason:unknown):Stored {
    if(action!=='draft'&&action!=='issue'&&action!=='revise') throw Error('Invalid save action.')
    const x=obj(value), final=action!=='draft'
    if(typeof x.igst!=='boolean'||!Array.isArray(x.items)||x.items.length>300||!x.items.length) throw Error('Enter between 1 and 300 invoice items.')
    if(x.nonTaxable!==undefined&&typeof x.nonTaxable!=='boolean') throw Error('Invalid tax treatment.')
    const nonTaxable=x.nonTaxable===true
    const i:Invoice={date:date(x.date),due:date(x.due,true),customer:customer(x.customer,final),po:text(x.po),dc:text(x.dc),terms:text(x.terms,1000),igst:!nonTaxable&&x.igst,...(nonTaxable?{nonTaxable:true}:{}),items:x.items.map(raw=>{
      const item=obj(raw)
      const p=product(item,final,!nonTaxable)
      const qty=text(item.qty,22)
      const units=decimal(qty,'Quantity',999999,4,!final)
      if(final&&(!p.name&&!p.description||units.lte(0))) throw Error('Every item needs a description and positive quantity.')
      return {...p,qty}
    })}
    if(i.due&&i.due<i.date) throw Error('Due date cannot precede the invoice date.')
    const numberText=x.numberText===undefined?'':text(x.numberText,20)
    const requested=parseInvoiceNumber(numberText)
    if(numberText&&!requested) throw Error('Enter an invoice number from 1 to 999999999, with an optional INV- prefix.')
    if(!final&&numberText) i.numberText=numberText
    const total=totals(i).total
    return this.tx(()=>{
      const old=x.id===undefined?undefined:this.get(x.id)
      if(old?.voidedAt) throw Error('Voided invoices cannot be changed.')
      if(old&&old.version!==x.version) throw Error('This invoice changed. Reopen it before saving.')
      if(Boolean(old?.number)!==(action==='revise')) throw Error('Issued invoices can only be changed with a recorded correction.')
      const s=this.settings()
      const number=final?(requested??(action==='issue'?s.next:old?.number)):undefined
      if(number!==undefined&&number!==old?.number) {
        if(number>999999999) throw Error('Enter an invoice number from 1 to 999999999.')
        const used=this.db.prepare(`SELECT 1 FROM invoices WHERE number=?
          UNION ALL SELECT 1 FROM revisions r JOIN invoices i ON i.id=r.invoice_id
          WHERE i.number IS NOT NULL AND json_extract(r.data,'$.number')=? LIMIT 1`).get(number,number)
        if(used) throw Error(numberLabel(number)+' has already been used.')
        if(number>=s.next) this.writeSettings({...s,next:number+1})
      }
      if(action==='issue') {
        const {next:_next,pdfFolder:_pdf,backupFolder:_backup,printer:_printer,...company}=s
        i.company={...defaults,...company}
      }
      if(action==='revise'&&old) {
        if(total<old.received) throw Error('Corrected total cannot be less than payments already received.')
        i.company=old.company
        this.db.prepare('INSERT INTO revisions(invoice_id,changed_at,reason,data) VALUES(?,?,?,?)')
          .run(old.id,new Date().toISOString(),text(reason,1000,true),stringify(old))
      }
      if(old) {
        this.db.prepare('UPDATE invoices SET number=?,version=version+1,data=?,total=? WHERE id=?').run(number??null,stringify(i),total,old.id)
        return this.get(old.id)
      }
      const r=this.db.prepare('INSERT INTO invoices(number,version,data,total) VALUES(?,1,?,?)').run(number??null,stringify(i),total)
      return this.get(Number(r.lastInsertRowid))
    })
  }
  remove(key:unknown,version:unknown) {
    this.tx(()=>{
      const invoice=this.get(key)
      if(invoice.version!==version) throw Error('This invoice changed. Reopen it before continuing.')
      const when=new Date().toISOString()
      if(invoice.number){
        // Retain the number metadata for deletion history without reserving it.
        this.db.prepare(`UPDATE revisions SET data=json_object('number',json_extract(data,'$.number')),
          reason='Invoice deleted' WHERE invoice_id=?`).run(invoice.id)
        this.db.prepare('INSERT INTO revisions(invoice_id,changed_at,reason,data) VALUES(?,?,?,?)')
          .run(invoice.id,when,'Invoice deleted',stringify({number:invoice.number}))
        this.db.prepare('DELETE FROM payments WHERE invoice_id=?').run(invoice.id)
      }
      this.db.prepare("UPDATE invoices SET number=NULL,data='{}',total=0,removed_at=?,void_reason=NULL,version=version+1 WHERE id=?").run(when,invoice.id)
      if(invoice.number){
        const settings=this.settings()
        if(settings.next===invoice.number+1)this.writeSettings({...settings,next:invoice.number})
      }
    })
  }
  payment(key:unknown,value:unknown) {
    const x=obj(value)
    const paid=minor(decimal(x.amount,'Payment amount',999999999,2))
    const day=date(x.date)
    const note=text(x.note,1000)
    return this.tx(()=>{
      const i=this.get(key)
      if(i.voidedAt) throw Error('Payments cannot be added to a voided invoice.')
      if(!i.number||paid<=0||paid>i.total-i.received) throw Error('Enter a positive payment up to the outstanding amount on an issued invoice.')
      this.db.prepare('INSERT INTO payments(invoice_id,date,amount,note) VALUES(?,?,?,?)').run(i.id,day,paid,note)
      return this.get(i.id)
    })
  }
  details(key:unknown) {
    const invoice=this.get(key)
    return {payments:this.db.prepare('SELECT date,amount,note FROM payments WHERE invoice_id=? ORDER BY date DESC,id DESC').all(invoice.id),
      revisions:this.db.prepare('SELECT changed_at,reason,data FROM revisions WHERE invoice_id=? ORDER BY id DESC').all(invoice.id).map(r=>({...r,data:parse(String(r.data))}))}
  }
}

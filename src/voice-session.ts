import {randomUUID} from 'node:crypto'
import {amount,blankItem,decimal,minor,numberLabel,parseInvoiceNumber,today,totals} from './core'
import type {Customer,Invoice,Product} from './core'
import {date} from './db'
import type {Store,Stored} from './db'
import {invoiceItems,itemParts,matches,normalize,normalizeCommand,quantities,requestedDate} from './voice-parser'

const money=(paise:number)=>'₹'+amount(paise)
type Effect = {refresh?:boolean;route?:string;invoice?:Stored;draft?:Invoice;preview?:Invoice;query?:string;report?:string;from?:string;to?:string}
export type VoiceReply = {state:'Clarification'|'Confirmation'|'Completed';message:string;details?:string[];token?:string;effect?:Effect;retry?:boolean}
type Output=(mode:'pdf'|'print'|'preview',id:number)=>Promise<unknown>
const response=(message:string,details?:string[],effect?:Effect):VoiceReply=>({state:'Completed',message,details,effect})
const clarify=(message:string,details?:string[]):VoiceReply=>({state:'Clarification',message,details})

export class VoiceSession {
  private draft?:Invoice
  private history:Invoice[]=[]
  private awaiting?: (value:string)=>VoiceReply|Promise<VoiceReply>
  private pending?:{token:string;title:string;details:string[];execute:()=>Promise<VoiceReply>}
  private last?:VoiceReply
  private active=false
  private generation=0
  private tamil=false
  private lastPayment?:{key:string;at:number}
  private correction?:{reason:string;original:Stored}
  private selected?:number

  constructor(private store:Store,private output:Output,
    private confirm:(title:string,details:string[])=>Promise<boolean>,private changed:()=>void){}

  cancel(){
    this.generation++
    this.draft=undefined;this.history=[];this.awaiting=undefined;this.pending=undefined;this.last=undefined;this.correction=undefined;this.selected=undefined
  }
  async approve(token:unknown){
    if(this.active||typeof token!=='string'||this.pending?.token!==token)throw Error('This confirmation has expired.')
    const pending=this.pending
    this.pending=undefined
    this.active=true
    const generation=this.generation
    try{
      if(!await this.confirm(pending.title,pending.details)||this.generation!==generation){
        return response('Operation cancelled.')
      }
      return this.last=await pending.execute()
    }finally{this.active=false}
  }
  private ask(title:string,details:string[],execute:()=>Promise<VoiceReply>):VoiceReply{
    const token=randomUUID()
    this.pending={token,title,details,execute}
    return {state:'Confirmation',message:title,details,token}
  }
  async submit(raw:string,language:'auto'|'en'|'ta',selected?:unknown,acoustic?:unknown):Promise<VoiceReply>{
    if(this.active)throw Error('Another operation is in progress.')
    this.active=true
    try{
      const input=normalizeCommand(raw)
      this.selected=typeof selected==='number'&&Number.isSafeInteger(selected)&&selected>0?selected:undefined
      this.tamil=language==='ta'||language==='auto'&&/\p{Script=Tamil}/u.test(raw)
      if(/^(cancel|cancel this operation|stop)$/.test(input)){
        this.cancel();return response(this.tamil?'செயல் ரத்து செய்யப்பட்டது.':'Operation cancelled.')
      }
      if(/^repeat(?: the last response)?$/.test(input))return this.last?response(this.last.message,this.last.details):response('No previous response.')
      this.pending=undefined
      if(/(?:^|\s)-\d|\b(?:minus|negative)\s+(?:\d|one|two|three|four|five|six|seven|eight|nine|ten)/.test(input)){
        return {...clarify('Check the sign before entering this amount.'),retry:true}
      }
      if(typeof acoustic==='number'&&acoustic<0.65&&/^(save draft|draft save)$/.test(input)){
        return {...clarify('Check the transcript, then select Run command to save the draft.'),retry:true}
      }
      if(!input||/^\[?(?:music|silence|blank audio)\]?$/.test(input))return clarify('Please repeat the command.')
      const previous=this.awaiting
      this.awaiting=undefined
      return this.last=await (previous&&!/^(?:open|create|cancel|show|save|issue)\b/.test(input)?previous(input):this.handle(input,raw))
    }finally{this.active=false}
  }
  private companies(){return this.store.master('customers') as (Customer&{id:number})[]}
  private choose<T extends {name:string}>(query:string,rows:T[],work:(row:T)=>VoiceReply|Promise<VoiceReply>){
    const found=matches(query,rows)
    if(found.length===1&&found[0].score===1)return work(found[0].row)
    if(found.length){
      this.awaiting=input=>{
        const index=Number(quantities(input)[0]?.value)-1
        if(Number.isInteger(index)&&index<8&&found[index])return work(found[index].row)
        return this.choose(input,rows,work)
      }
      return clarify(this.tamil?'சரியான பதிவின் வரிசை எண்ணை உள்ளிடவும்.':'Choose a match by its list position or enter the exact name.',
        found.slice(0,8).map((x,i)=>String(i+1)+'. '+x.row.name+('id' in x.row?' · #'+x.row.id:'')))
    }
    this.awaiting=input=>this.choose(input,rows,work)
    return clarify(this.tamil?'பதிவின் சரியான பெயரை உள்ளிடவும்.':'No match. Enter the exact name from your records.',[query])
  }
  private remember(){
    if(this.draft){this.history.push(structuredClone(this.draft));if(this.history.length>30)this.history.shift()}
  }
  private summary():VoiceReply{
    const draft=this.draft!
    const tally=totals(draft)
    return response(this.tamil?'வரைவு மொத்தம் '+money(tally.total):'Draft total '+money(tally.total),[
      draft.customer.name,draft.date,...draft.items.map(i=>i.qty+' × '+i.name+' · ₹'+i.rate+(draft.nonTaxable?'':' · GST '+i.gst+'%')),
      'Subtotal '+money(tally.base),'CGST '+money(tally.cgst)+' · SGST '+money(tally.sgst)+' · IGST '+money(tally.igst)],this.correction?undefined:{preview:structuredClone(draft)})
  }
  private addItems(parts:string[],gst?:string):VoiceReply|Promise<VoiceReply>{
    if(!parts.length)return this.summary()
    const {name,qty,rate,gst:itemGst}=itemParts(parts[0])
    const products=this.store.master('products') as Product[]
    return this.choose(name,products,product=>{
      const values={qty,rate,gst:itemGst??gst}
      const fill=():VoiceReply|Promise<VoiceReply>=>{
        const field=(['qty','rate','gst'] as const).find(k=>values[k]===undefined&&!(k==='gst'&&this.draft?.nonTaxable))
        if(field){
          this.awaiting=input=>{
            const found=quantities(input)
            if(found.length===1)values[field]=found[0].value
            return fill()
          }
          const prompts={qty:['What quantity?','எத்தனை வேண்டும்?'],rate:['What is the rate per item?','ஒரு பொருளின் விலை என்ன?'],gst:['What is the GST rate?','ஜிஎஸ்டி விகிதம் என்ன?']}
          return clarify(prompts[field][Number(this.tamil)],[product.name])
        }
        if(decimal(values.qty,'Quantity',999999,4).lte(0))throw Error('Enter a positive quantity.')
        decimal(values.rate,'Rate',999999999,4)
        decimal(values.gst??'0','GST',100,2)
        this.remember()
        this.draft!.items.push({...product,qty:values.qty!,rate:values.rate!,gst:values.gst??'0'})
        return this.addItems(parts.slice(1),gst)
      }
      return fill()
    })
  }
  private add(input:string){
    const {parts,gst}=invoiceItems(input.replace(/^add\s+/,'').replace(/\s+add\b/,''))
    return this.addItems(parts,gst)
  }
  private lookup(input:string){
    const segment=input.match(/\binvoice(?: number)?\s+(.+)$/)?.[1]??''
    const reference=segment.split(' ')[0]
    const first=quantities(segment)[0]
    const num=parseInvoiceNumber(reference)||(first?.start===0?Number(first.value):undefined)
    const day=input.match(/\bdated (\d{4}-\d{2}-\d{2})\b/)?.[1]
    return this.store.list().filter(i=>i.number&&(!day||i.date===day)&&i.number===num)
  }
  private companyInvoices(company:Customer){
    return this.store.list().filter(i=>i.number&&!i.voidedAt&&(i.customer.id===company.id||
      !i.customer.id&&normalize(i.customer.name)===normalize(company.name)&&i.customer.gstin===company.gstin))
  }
  private payment(input:string,company?:Customer):VoiceReply{
    const tokens=input.split(' ')
    const nums=quantities(input)
    const amountValue=nums.find(n=>tokens[n.end]==='rupees'||tokens[n.start-1]==='rupees')?.value
    const day=date(requestedDate(input,today()))
    const method=input.match(/\bby (cash|upi|neft|rtgs|imps|cheque|bank transfer)\b/)?.[1]
    const note=method?.toUpperCase()??''
    if(!amountValue){
      this.awaiting=answer=>this.payment(input+' '+answer,company)
      return clarify('Enter the payment amount in rupees.')
    }
    const options=(company?this.companyInvoices(company):this.store.list()).filter(i=>i.number&&!i.voidedAt&&i.total>i.received)
    const explicit=/\binvoice(?: number)?\s+(?:inv-)?(?:\d|[a-z]+)/.test(input)
    const refs=explicit?this.lookup(input):[]
    const target=explicit?options.find(i=>refs.length===1&&i.id===refs[0].id):!company?options.find(i=>i.id===this.selected):undefined
    if(!target){
      this.awaiting=answer=>this.payment(input.replace(/\binvoice(?: number)?\s+.*$/,'')+' '+answer,company)
      return clarify('Which issued invoice should receive this payment? Say its invoice number.',options.slice(0,12).map(i=>numberLabel(i.number)+' · '+i.customer.name+' · '+money(i.total-i.received)))
    }
    const paise=minor(decimal(amountValue,'Payment amount',999999999,2))
    if(paise<=0||paise>target.total-target.received)throw Error('Enter a positive payment up to the outstanding amount.')
    const key=JSON.stringify([target.id,day,paise])
    if(this.lastPayment?.key===key&&Date.now()-this.lastPayment.at<90000)return clarify('An identical payment was just recorded. Review the invoice payment history.')
    return this.ask('Record this payment?',[target.customer.name,numberLabel(target.number),day,money(paise),'Current outstanding '+money(target.total-target.received),...(note?[note]:[])],async()=>{
      const current=this.store.get(target.id)
      if(current.version!==target.version||current.received!==target.received)throw Error('The invoice or its payments changed. Review the payment again.')
      const invoice=this.store.payment(target.id,{date:day,amount:amountValue,note})
      this.lastPayment={key,at:Date.now()};this.changed()
      return response(this.tamil?'பணம் பதிவு செய்யப்பட்டது.':'Payment recorded.',undefined,{invoice})
    })
  }
  private handle(input:string,raw:string):VoiceReply|Promise<VoiceReply>{
    const namedItems=raw.match(/^(.+?)\s+ku\s+(.+\badd\b.*)$/i)
    if(namedItems&&!this.draft)return this.handle('create invoice for '+normalize(namedItems[1])+' with '+normalize(namedItems[2]),'')
    if(/^(?:create (?:an? )?)?(?:new )?(?:gst )?invoice(?: create)?$/.test(input)){
      if(this.draft)return clarify('Save, open in editor, or cancel the current voice draft first.')
      this.awaiting=customer=>this.handle('create invoice for '+customer,'')
      return clarify(this.tamil?'எந்த வாடிக்கையாளருக்கு இன்வாய்ஸ் வேண்டும்?':'Which customer is this invoice for?')
    }
    const create=input.match(/^(?:create (?:an? )?(?:new )?(?:gst )?invoice (?:for )?|(?:new invoice) (?:for )?)(.+)$/)||
      input.match(/^(.+?)\s+(?:one )?(?:new )?invoice create(?: (.*))?$/)
    if(create){
      if(this.draft)return clarify('Save, open in editor, or cancel the current voice draft first.')
      const [customer,items]=create[1].split(/\s+with\s+/,2)
      return this.choose(customer,this.companies(),company=>{
        const settings=this.store.settings()
        const treatment=items?.match(/\s+(?:with |and )?(igst|cgst and sgst|no gst|non-taxable)$/)
        this.draft={date:today(),due:'',customer:company,po:'',dc:'',terms:settings.terms,igst:treatment?.[1]==='igst',
          nonTaxable: treatment?.[1]==='no gst'||treatment?.[1]==='non-taxable',items:[]}
        return items?this.add(treatment?items.slice(0,treatment.index):items):
          clarify(this.tamil?'எந்தப் பொருட்களைச் சேர்க்க வேண்டும்?':'Customer selected. What products would you like to add?',[company.name])
      })
    }
    const master=raw.match(/^\s*(?:create|add)\s+(?:a\s+)?new\s+(customer|product)\s+(.+)$/i)
    if(master){
      const customer=master[1].toLowerCase()==='customer'
      const item=customer?undefined:itemParts(normalize(master[2]))
      if(item&&(!item.name||item.rate===undefined||item.gst===undefined))return clarify('Include a default price and GST. Example: Create a new product steel rod at 250 rupees and 18 percent GST.')
      const name=item?master[2].split(/\s+at\s+/i)[0].trim():master[2].trim()
      if(item){decimal(item.rate,'Rate',999999999,4);decimal(item.gst,'GST',100,2)}
      const table=customer?'customers':'products'
      if(matches(name,this.store.master(table) as {name:string}[]).length)return clarify('A similar record already exists. Review it in the management screen.')
      return this.ask('Create this '+master[1].toLowerCase()+'?',item?[name,'Rate ₹'+item.rate,'GST '+item.gst+'%']:[name],async()=>{
        if(matches(name,this.store.master(table) as {name:string}[]).length)throw Error('A similar record already exists.')
        this.store.master(table,customer?{name,address:'',gstin:''}:{...blankItem(item!.gst),name,rate:item!.rate});this.changed()
        return response(this.tamil?'பதிவு உருவாக்கப்பட்டது.':'Record created.',undefined,{refresh:true})
      })
    }
    const routes:Record<string,string>={dashboard:'Dashboard',settings:'Settings','customer management':'Customers',customers:'Customers','product management':'Products',products:'Products',reports:'Reports','invoice history':'Invoice history'}
    const nav=input.match(/^(?:open|go to|show|on) (?:(?:the|a|an|my|our) )?(.+)$/)?.[1]??input
    if(Object.hasOwn(routes,nav))return response('Opening '+routes[nav]+'.',undefined,{route:routes[nav]})
    const findMaster=input.match(/^(?:find|search(?: for)?|look up|show) (?:a |the )?(customer|product) (.+)$/)
    if(findMaster){
      const customer=findMaster[1]==='customer'
      const route=customer?'Customers':'Products'
      const records:(Customer|Product)[]=customer?this.companies():this.store.master('products') as Product[]
      return this.choose(findMaster[2],records,record=>response(record.name,undefined,{route,query:record.name}))
    }
    if(/^(?:void invoice|reverse payment|.*(?:company ledger|opening balance|advance))\b/.test(input)){
      return clarify('This release records payments against issued invoices and supports invoice deletion. Company ledgers, advances, payment reversals and voiding are unavailable.')
    }
    if(/^(?:record|add) (?:a )?payment\b/.test(input))return this.payment(input)
    const pay=input.match(/^(.+?)\s+(?:paid|payment)\b/)
    const mixedPay=input.match(/^(.+?)\s+(?=today\b|yesterday\b|\d|[a-z]+ (?:thousand|lakh|crore)\b).+\bpayment paid\b/)
    if(pay||mixedPay)return this.choose((mixedPay??pay)![1].replace(/ has$/,''),this.companies(),c=>this.payment(input,c))
    const inquiry=input.match(/^(?:show (?:all )?)?(outstanding(?: balance)?|pending invoices|paid invoices|payment history) (?:for )?(.+)$/)
      ||input.match(/^how much (outstanding)(?: balance)? does (.+?) have$/)
    const suffix=input.match(/^(.+?) (pending amount|outstanding)(?: how much)?$/)
    if(inquiry||suffix){
      const company=inquiry?.[2]??suffix![1],kind=inquiry?.[1]??suffix![2]
      return this.choose(company,this.companies(),c=>{
        const invoices=this.companyInvoices(c)
        const rows=kind==='paid invoices'?invoices.filter(i=>i.total===i.received):invoices.filter(i=>i.total>i.received)
        const details=kind==='payment history'?invoices.flatMap(i=>this.store.details(i.id).payments.map(p=>numberLabel(i.number)+' · '+p.date+' · '+money(Number(p.amount)))):
          rows.map(i=>numberLabel(i.number)+' · '+money(kind==='paid invoices'?i.total:i.total-i.received))
        return response(c.name+' · Outstanding '+money(invoices.reduce((sum,i)=>sum+i.total-i.received,0)),details.slice(0,20))
      })
    }
    if(/^show total outstanding(?: payments)?$|^show all unpaid invoices$/.test(input)){
      return response('Opening outstanding payments.',undefined,{route:'Reports',report:'Outstanding payments',from:'',to:''})
    }
    if(/^show\b.*\b(?:sales|gst report)\b/.test(input)){
      const day=today()
      const last=input.includes('last month')
      const month=last?new Date(Date.UTC(Number(day.slice(0,4)),Number(day.slice(5,7))-2,1)).toISOString().slice(0,7):day.slice(0,7)
      const named='january february march april may june july august september october november december'.split(' ').findIndex(m=>input.endsWith(' '+m))
      const selected=named<0?month:day.slice(0,4)+'-'+String(named+1).padStart(2,'0')
      const daily=/today/.test(input)
      const from=daily?day:selected+'-01'
      const to=daily?day:new Date(Date.UTC(Number(selected.slice(0,4)),Number(selected.slice(5,7)),0)).toISOString().slice(0,10)
      return response('Opening the report for '+from+' through '+to+'.',undefined,{route:'Reports',report:input.includes('gst report')?'GST summary':daily?'Daily sales':'Monthly sales',from,to})
    }
    const correction=raw.match(/^\s*(correct) (invoice .+?) (?:because|reason) (\S.*)$/i)
    if(correction){
      const found=this.lookup(normalize(correction[2]))
      if(found.length!==1||found[0].voidedAt)return clarify('Specify one active invoice. If references repeat, include its date.')
      const i=found[0],reason=correction[3].trim()
      const details=[numberLabel(i.number),i.customer.name,i.date,'Total '+money(i.total),'Received '+money(i.received),reason]
      if(this.draft)return clarify('Finish the active voice draft first.')
      this.draft=structuredClone(i)
      this.correction={reason,original:i}
      return response('Correction opened. Make your changes, then say “save correction”.',details)
    }
    if(/^delete invoice\b/.test(input)){
      const found=this.lookup(input).filter(i=>!i.voidedAt)
      if(found.length!==1)return clarify('Specify the number of one active invoice to delete.')
      const i=found[0]
      return this.ask('Permanently delete this invoice?',[
        numberLabel(i.number),i.customer.name,i.date,'Total '+money(i.total),'Payments to delete '+money(i.received)
      ],async()=>{
        const current=this.store.get(i.id)
        if(current.received!==i.received)throw Error('Payments changed. Review the invoice again.')
        this.store.remove(i.id,i.version);this.changed()
        if(this.selected===i.id)this.selected=undefined
        return response('Invoice deleted.',undefined,{refresh:true,route:'Invoice history'})
      })
    }
    if(input==='print preview'){
      if(this.draft)return this.summary()
      if(!this.selected)return clarify('Specify the invoice number to preview.')
      const invoice=this.store.get(this.selected)
      return this.output('preview',invoice.id).then(opened=>response(opened?'Print preview opened.':'Preview cancelled.'))
    }
    if(/^(find|open|duplicate|print|print preview|export pdf)\b.*\binvoice\b/.test(input)){
      const found=this.lookup(input)
      if(found.length!==1)return clarify('Enter an unambiguous invoice reference.',found.map(i=>numberLabel(i.number)+' · '+i.date))
      const i=found[0]
      if(input.startsWith('duplicate')){
        if(this.draft)return clarify('Save or cancel the active voice draft first.')
        this.draft={date:today(),due:'',customer:i.customer,po:i.po,dc:i.dc,terms:i.terms,igst:i.igst,nonTaxable:i.nonTaxable,items:structuredClone(i.items)}
        return this.summary()
      }
      const mode=input.startsWith('print preview')?'preview':input.startsWith('print')?'print':input.startsWith('export')?'pdf':undefined
      if(!mode){this.selected=i.id;return response(numberLabel(i.number),undefined,{invoice:i})}
      const run=async()=>{
        if(this.store.get(i.id).version!==i.version)throw Error('The invoice changed. Review it again.')
        return response(await this.output(mode,i.id)?'Document ready.':'Operation cancelled.')
      }
      return mode==='print'?this.ask('Print this invoice?',[numberLabel(i.number),i.customer.name,money(i.total)],run):run()
    }
    const draft=this.draft
    if(!draft)return {...clarify(this.tamil?'இந்த வார்த்தைகளுக்கு பொருத்தமான கட்டளை கிடைக்கவில்லை. உரையைத் திருத்தவும்.':'I heard the words below. Which billing action did you want?',[
      this.tamil?'உதாரணம்: “முகப்பு திற” அல்லது “புதிய பில் போடு”.':'Try “Open dashboard”, “Create an invoice”, or “Show pending invoices for ABC Industries”.'
    ]),retry:true}
    if(/^(?:add another product|add another item)$/.test(input)){
      this.awaiting=answer=>this.add(answer)
      return clarify(this.tamil?'எந்தப் பொருளைச் சேர்க்க வேண்டும்?':'Which product would you like to add?')
    }
    if(/^(add |.+\badd\b)/.test(input))return this.add(input)
    if(/^undo(?: the last draft modification)?$/.test(input)){
      const prev=this.history.pop()
      if(!prev)return clarify('No draft change to undo.')
      this.draft=prev;return this.summary()
    }
    if(/^(?:read |show )?(?:the )?(?:invoice )?total$/.test(input))return this.summary()
    if(input==='open draft in editor'&&!this.correction)return response('Opening the voice draft in the invoice editor.',undefined,{draft:structuredClone(draft)})
    if(input==='save correction'&&this.correction){
      const {original,reason}=this.correction
      const summary=this.summary()
      return this.ask('Save this invoice correction?',[numberLabel(original.number),'Previously billed '+money(original.total),reason,...(summary.details??[]),summary.message],async()=>{
        const saved=this.store.save(draft,'revise',reason)
        this.changed();this.cancel()
        return response('Invoice correction saved.',undefined,{invoice:saved})
      })
    }
    if(/^(save draft|draft save|issue invoice)$/.test(input)){
      if(this.correction)return clarify('Say “save correction” to review the issued invoice changes.')
      if(!draft.items.length)return clarify('Add an invoice item first.')
      const issue=input==='issue invoice'
      const reference=parseInvoiceNumber(draft.numberText??'')??this.store.settings().next
      const details=this.summary()
      const execute=async()=>{
        const customer=this.companies().find(c=>c.id===draft.customer.id)
        if(!customer||customer.name!==draft.customer.name||customer.gstin!==draft.customer.gstin||customer.address!==draft.customer.address)throw Error('The customer record changed. Start a new voice draft.')
        const saved=this.store.save(issue?{...draft,numberText:String(reference)}:draft,issue?'issue':'draft','')
        this.changed();this.cancel()
        return response(issue?numberLabel(saved.number)+(this.tamil?' வெளியிடப்பட்டது.':' issued.'):(this.tamil?'வரைவு சேமிக்கப்பட்டது.':'Draft saved.'),undefined,{invoice:saved})
      }
      return issue?this.ask('Issue '+numberLabel(reference)+'?',[...(details.details??[]),details.message],execute):execute()
    }
    const quantity=input.match(/^change (quantity|rate|gst)(?: to)? (.+)$/)
    if(quantity&&draft.items.length){
      const n=quantities(quantity[2])
      if(n.length!==1)return clarify('Enter one value.')
      const key=quantity[1]==='quantity'?'qty':quantity[1] as 'gst'|'rate'
      const value=decimal(n[0].value,quantity[1],key==='gst'?100:key==='qty'?999999:999999999,key==='gst'?2:4)
      if(key==='qty'&&value.lte(0))throw Error('Enter a positive quantity.')
      this.remember()
      if(key==='gst')draft.items.forEach(i=>i.gst=n[0].value)
      else draft.items[draft.items.length-1][key]=n[0].value
      return this.summary()
    }
    if(input==='remove the last item'||input==='remove last item'){this.remember();draft.items.pop();return this.summary()}
    if(/^(?:set )?(?:igst|cgst and sgst|non-taxable|no gst)$/.test(input)){
      this.remember();draft.igst=input.endsWith('igst');draft.nonTaxable=/non-taxable|no gst/.test(input);return this.summary()
    }
    const field=input.match(/^(?:set )?(invoice date|invoice number|purchase order(?: number)?|delivery challan(?: number)?) (?:to )?(.+)$/)
    if(field){
      const [,key,value]=field
      if(key==='invoice date'&&!/^(today|yesterday|\d{4}-\d{2}-\d{2})$/.test(value))return clarify('Enter today, yesterday, or a date in YYYY-MM-DD format.')
      if(key==='invoice number'&&!parseInvoiceNumber(value))return clarify('Enter a valid invoice number.')
      this.remember()
      if(key==='invoice date')draft.date=date(requestedDate(value,today()))
      else if(key==='invoice number')draft.numberText=value
      else if(key.startsWith('purchase'))draft.po=value
      else draft.dc=value
      return this.summary()
    }
    return {...clarify('I could not match this to a draft action. Try “Add 50 steel rods”, “Read the invoice total”, or “Save draft”.'),retry:true}
  }
}

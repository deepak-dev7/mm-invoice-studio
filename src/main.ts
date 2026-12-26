import {app,BrowserWindow,dialog,ipcMain,protocol,session} from 'electron'
import {randomUUID} from 'node:crypto'
import {copyFileSync,existsSync,mkdirSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {backup,DatabaseSync} from 'node:sqlite'
import {SCHEMA_VERSION,Store,text} from './db'
import {statement,workbook} from './ledger-export'
import {companyLedger} from './ledger-model'
import type {Company,LedgerSnapshot} from './ledger-model'
import {id,obj,date} from './db'
import {fillInvoicePage,invoiceHtml,numberLabel,today} from './core'

app.setName('M.M INVOICE STUDIO')
app.commandLine.appendSwitch('disable-background-networking')
protocol.registerSchemesAsPrivileged([{scheme:'invoice-local',privileges:{standard:true,secure:true,stream:true}}])
const localDocuments=new Map<string,{type:string;bytes:Uint8Array}>()
function documentUrl(type:string,data:string|Buffer, suffix:string) {
  const path='/'+randomUUID()+'/'+suffix
  localDocuments.set(path,{type,bytes:Uint8Array.from(typeof data==='string'?Buffer.from(data):data)})
  return {url:'invoice-local://document'+path,clear:()=>localDocuments.delete(path)}
}
let autoBackupError=''
let databaseChanged=true
let window:BrowserWindow
let store:Store
let dbPath:string
let backupInProgress=false

async function createBackup(path:string) {
  if(backupInProgress) throw Error('A backup is already running.')
  if(resolve(path).toLowerCase()===resolve(dbPath).toLowerCase()) throw Error('Choose a separate backup file.')
  backupInProgress=true
  const scratch=path+'.'+process.pid+'.tmp'
  try {
    await backup(store.db,scratch)
    renameSync(scratch,path)
  } finally {
    backupInProgress=false
    rmSync(scratch,{force:true})
  }
}
async function autoBackup() {
  const folder=store.settings().backupFolder||join(dirname(dbPath),'backups')
  mkdirSync(folder,{recursive:true})
  const path=join(folder,'InvoiceStudio-'+today()+'.sqlite')
  if(databaseChanged||!existsSync(path)) {
    databaseChanged=false
    try {await createBackup(path)} catch(error) {databaseChanged=true;throw error}
  }
  const retention=Number(store.settings().backupRetention)
  if(retention>0){
    const cutoff=new Date(today()+'T00:00:00Z')
    cutoff.setUTCDate(cutoff.getUTCDate()-retention)
    const deadline=cutoff.toISOString().slice(0,10)
    for(const entry of readdirSync(folder,{withFileTypes:true})){
      const match=/^InvoiceStudio-(\d{4}-\d{2}-\d{2})\.sqlite$/.exec(entry.name)
      if(entry.isFile()&&match&&match[1]<deadline)rmSync(join(folder,entry.name))
    }
  }
  autoBackupError=''
}
function restore(path:string) {
  if(backupInProgress) throw Error('Wait for the current backup to finish.')
  if(resolve(path).toLowerCase()===resolve(dbPath).toLowerCase()) throw Error('Select a backup file.')
  const candidate=dbPath+'.restore'
  const previous=dbPath+'.before-restore'
  copyFileSync(path,candidate)
  try {
    const check=new DatabaseSync(candidate,{readOnly:true})
    try {
      const version=Number(check.prepare('PRAGMA user_version').get()?.user_version)
      if(check.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||
        ![1,2,SCHEMA_VERSION].includes(version)||
        check.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('invoices','customers','products','settings','payments','revisions')").get()?.n!==6||
        check.prepare('PRAGMA foreign_key_check').get()) throw Error('Select a valid Invoice Studio backup.')
      if(version===SCHEMA_VERSION){
        const expected=['receipts','opening_balances','allocations','credit_allocations','legacy_reversals','ledger_events']
        for(const table of expected)check.prepare('SELECT * FROM '+table+' LIMIT 0').columns()
        check.prepare('SELECT invoice_id,date,amount,note FROM effective_payments LIMIT 0').columns()
      }
      for(const table of ['settings','customers','products','invoices','revisions']) {
        for(const row of check.prepare('SELECT data FROM '+table).iterate()) JSON.parse(String(row.data))
      }
    } finally {check.close()}
    store.db.close()
    let moved=false
    try {
      copyFileSync(dbPath,previous)
      moved=true
      renameSync(candidate,dbPath)
      store=new Store(dbPath)
    } catch(error) {
      if(moved) copyFileSync(previous,dbPath)
      store=new Store(dbPath)
      throw error
    }
  } finally {rmSync(candidate,{force:true})}
}
function makeWindow(show:boolean,pdfViewer=false) {
  const win=new BrowserWindow({width:1440,height:940,minWidth:790,minHeight:600,show,backgroundColor:show?'#f6f7fa':'#fff',webPreferences:{plugins:pdfViewer,contextIsolation:true,nodeIntegration:false,sandbox:true,preload:show?join(__dirname,'preload.js'):undefined}})
  win.removeMenu()
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',event=>event.preventDefault())
  return win
}
async function documentOutput(key:unknown,mode:'pdf'|'print'|'preview') {
  const invoice=store.get(key)
  const s=store.settings()
  if(invoice.manualRef)throw Error('Historical records can be exported as part of a company statement.')
  const label=numberLabel(invoice.number)
  return outputDocument(invoiceHtml(invoice,invoice.company??s),label,mode,false,true)
}
async function outputDocument(html:string,label:string,mode:'pdf'|'print'|'preview',landscape:boolean,fillPage=false) {
  const s=store.settings()
  let filename:string|undefined
  if(mode==='pdf') {
    const result=await dialog.showSaveDialog(window,{title:'Export invoice PDF',defaultPath:join(s.pdfFolder||app.getPath('documents'),label+'.pdf'),filters:[{name:'PDF',extensions:['pdf']}]})
    if(result.canceled||!result.filePath) return false
    filename=result.filePath
  }
  const win=makeWindow(false)
  const document=documentUrl('text/html; charset=utf-8',html,label+'.html')
  try {
    await win.loadURL(document.url)
    if(fillPage)await win.webContents.executeJavaScript('('+fillInvoicePage.toString()+')(document.body)')
    if(mode==='preview'||filename) {
      const bytes=await win.webContents.printToPDF({pageSize:'A4',preferCSSPageSize:true,printBackground:true,landscape,displayHeaderFooter:landscape,headerTemplate:'<span></span>',footerTemplate:'<div style="font-size:8px;width:100%;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'})
      if(filename) writeFileSync(filename,bytes)
      else {
        const pdf=documentUrl('application/pdf',bytes,label+'.pdf')
        const viewer=makeWindow(false,true)
        viewer.once('closed',pdf.clear)
        try {
          await viewer.loadURL(pdf.url)
          viewer.setTitle(label+' | A4 print preview')
          viewer.show()
        } catch(error) {viewer.destroy();throw error}
      }
    } else {
      win.setTitle(label+' | Print preview')
      win.show()
      return await new Promise<boolean>((resolve,reject)=>{
        win.webContents.print({silent:false,printBackground:true,deviceName:s.printer||undefined,pageSize:'A4',landscape,margins:{marginType:'none'}},(success,reason)=>{
          if(success||reason?.toLowerCase().includes('cancel')) resolve(success)
          else reject(Error(reason||'Printing failed.'))
        })
      })
    }
    return true
  } finally {document.clear();if(!win.isDestroyed()) win.destroy()}
}
async function ledgerOutput(mode:unknown,key:unknown,rawPeriod:unknown,rawVariant:unknown){
  if(mode!=='xlsx'&&mode!=='pdf'&&mode!=='print'&&mode!=='preview')throw Error('Invalid output format.')
  const period=obj(rawPeriod), range={from:date(period.from,true),to:date(period.to,true)}
  if(range.from&&range.to&&range.from>range.to)throw Error('Check the statement period.')
  const variant=text(rawVariant,40,true)
  if(!['ledger','outstanding','payments'].includes(variant)&&!/^receipt:-?\d+$/.test(variant))throw Error('Invalid statement type.')
  const selection=key===null?undefined:id(key)
  const companies=store.master('customers') as Company[]
  const data={customers:companies,invoices:store.list(),ledger:store.ledger.snapshot() as unknown as LedgerSnapshot}
  const ledgers=companies.filter(c=>selection===undefined||c.id===selection).map(c=>companyLedger(data,c,range))
  const settings=store.settings()
  const name=(ledgers.length===1?ledgers[0].company.name:'All companies').replace(/[^a-zA-Z0-9]+/g,'-').slice(0,60)+'-'+variant.replace(':','-')
  if(mode==='xlsx'){
    const r=await dialog.showSaveDialog(window,{title:'Export company ledger',defaultPath:join(app.getPath('documents'),name+'.xlsx'),filters:[{name:'Excel workbook',extensions:['xlsx']}]})
    if(r.canceled||!r.filePath)return false
    const bytes=await workbook(ledgers,variant,settings)
    const temporary=r.filePath+'.'+randomUUID()+'.tmp'
    try {
      writeFileSync(temporary,bytes)
      renameSync(temporary,r.filePath)
    } catch(error) {
      if(['EBUSY','EACCES','EPERM'].includes((error as NodeJS.ErrnoException).code??''))throw Error('Close this workbook in Excel or select another destination, then retry export.')
      throw error
    } finally {rmSync(temporary,{force:true})}
    return true
  }
  if(ledgers.length!==1)throw Error('Choose a company before generating a statement.')
  return outputDocument(statement(ledgers[0],variant,settings),name,mode,true)
}
const handlers:Record<string,(...args:unknown[])=>unknown>={
  load:()=>({autoBackupError,settings:store.settings(),customers:store.master('customers'),products:store.master('products'),invoices:store.list(),ledger:store.ledger.snapshot()}),
  customer:v=>store.master('customers',v),
  product:v=>store.master('products',v),
  save:(v,mode,reason)=>store.save(v,mode,reason),
  remove:(key,v,action,reason)=>store.remove(key,v,action,reason),
  ledgerOutput:(mode,key,period,variant)=>ledgerOutput(mode,key,period,variant),
  opening:(key,v)=>store.ledger.opening(key,v),
  receipt:(key,v)=>store.ledger.receipt(key,v),
  allocationPreview:(key,v)=>store.ledger.receipt(key,v,true),
  paymentAction:(key,v)=>store.ledger.paymentAction(key,v),
  payment:(key,v)=>store.payment(key,v),
  details:key=>store.details(key),
  settings:v=>store.saveSettings(v),
  printers:async()=>(await window.webContents.getPrintersAsync()).map(p=>({name:p.name,label:p.displayName||p.name})),
  folder:async()=>{
    const r=await dialog.showOpenDialog(window,{properties:['openDirectory','createDirectory']})
    return r.filePaths[0]
  },
  pdf:key=>documentOutput(key,'pdf'),
  preview:key=>documentOutput(key,'preview'),
  print:key=>documentOutput(key,'print'),
  csv:async(name,data)=>{
    const filename=text(name,80,true)
    if(!/^[a-z0-9-]+\.csv$/i.test(filename)) throw Error('Invalid export name.')
    const csv=text(data,20000000,true)
    const r=await dialog.showSaveDialog(window,{defaultPath:join(app.getPath('documents'),filename),filters:[{name:'CSV',extensions:['csv']}]})
    if(r.canceled||!r.filePath) return false
    writeFileSync(r.filePath,'\uFEFF'+csv,'utf8')
    return true
  },
  backup:async()=>{
    const r=await dialog.showSaveDialog(window,{defaultPath:join(store.settings().backupFolder||app.getPath('documents'),'InvoiceStudio-manual-'+today()+'.sqlite'),filters:[{name:'SQLite backup',extensions:['sqlite']}]})
    if(r.canceled||!r.filePath) return false
    await createBackup(r.filePath)
    return true
  },
  backupNow:async()=>{databaseChanged=true;await autoBackup();return true},
  restore:async()=>{
    const r=await dialog.showOpenDialog(window,{properties:['openFile'],filters:[{name:'SQLite backup',extensions:['sqlite']}]})
    if(r.canceled||!r.filePaths[0]) return false
    const confirm=await dialog.showMessageBox(window,{type:'warning',buttons:['Cancel','Restore backup'],defaultId:0,cancelId:0,title:'Replace current data?',message:'Restore the selected backup?',detail:'Invoices, products, customers and settings will be replaced. A copy of the current database will be kept locally.'})
    if(confirm.response!==1) return false
    restore(r.filePaths[0])
    databaseChanged=true
    return true
  }
}

if(!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance',()=>{if(window&&!window.isDestroyed()){if(window.isMinimized())window.restore();window.focus()}})
  void app.whenReady().then(async()=>{
    protocol.handle('invoice-local',request=>{
      const url=new URL(request.url)
      const entry=localDocuments.get(url.pathname)
      return url.hostname==='document'&&entry?new Response(entry.bytes as Uint8Array<ArrayBuffer>,{headers:{'Content-Type':entry.type,'Cache-Control':'no-store'}}):new Response(null,{status:404})
    })
    session.defaultSession.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false))
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_details,cb)=>cb({cancel:true}))
    const folder=app.getPath('userData')
    mkdirSync(folder,{recursive:true})
    dbPath=join(folder,'invoice-studio.sqlite')
    if(existsSync(dbPath)){
      const prior=new DatabaseSync(dbPath,{readOnly:true})
      try {
        const version=Number(prior.prepare('PRAGMA user_version').get()?.user_version)
        const migrationBackup=dbPath+'.before-v'+SCHEMA_VERSION
        if(version>0&&version<SCHEMA_VERSION&&!existsSync(migrationBackup))await backup(prior,migrationBackup)
      } finally {prior.close()}
    }
    store=new Store(dbPath)
    ipcMain.handle('studio',async(event,action,args)=>{
      try {
        if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||typeof action!=='string'||!Object.hasOwn(handlers,action)||!Array.isArray(args)||args.length>4) throw Error('Invalid application request.')
        const value=await handlers[action](...args)
        if(['customer','product','save','remove','payment','settings','opening','receipt','paymentAction'].includes(action)) databaseChanged=true
        return {ok:true,value}
      } catch(error) {return {ok:false,error:error instanceof Error?error.message:'Operation failed.'}}
    })
    window=makeWindow(true)
    window.once('closed',()=>app.quit())
    await window.loadFile(join(__dirname,'index.html'))
    const runBackup=()=>void autoBackup().catch(e=>{autoBackupError=e instanceof Error?e.message:String(e)})
    runBackup()
    const timer=setInterval(runBackup,60*60*1000)
    timer.unref()
  }).catch(e=>{dialog.showErrorBox('Unable to open Invoice Studio',String(e));app.quit()})
}
app.on('window-all-closed',()=>app.quit())

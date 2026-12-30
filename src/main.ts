import {VoiceSession} from './voice-session'
import {SpeechRuntime,language} from './voice-runtime'
import {app,BrowserWindow,dialog,ipcMain,protocol,session} from 'electron'
import {randomUUID} from 'node:crypto'
import {copyFileSync,existsSync,mkdirSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {backup,DatabaseSync} from 'node:sqlite'
import {SCHEMA_VERSION,Store,text} from './db'
import {invoiceHtml,numberLabel,today} from './core'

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
      if(check.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok'||
        ![1,SCHEMA_VERSION].includes(Number(check.prepare('PRAGMA user_version').get()?.user_version))||
        check.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('invoices','customers','products','settings','payments','revisions')").get()?.n!==6||
        check.prepare('PRAGMA foreign_key_check').get()) throw Error('Select a valid Invoice Studio backup.')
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
  const label=numberLabel(invoice.number)
  let filename:string|undefined
  if(mode==='pdf') {
    const result=await dialog.showSaveDialog(window,{title:'Export invoice PDF',defaultPath:join(s.pdfFolder||app.getPath('documents'),label+'.pdf'),filters:[{name:'PDF',extensions:['pdf']}]})
    if(result.canceled||!result.filePath) return false
    filename=result.filePath
  }
  const win=makeWindow(false)
  const document=documentUrl('text/html; charset=utf-8',invoiceHtml(invoice,invoice.company??s),label+'.html')
  try {
    await win.loadURL(document.url)
    if(mode==='preview'||filename) {
      const bytes=await win.webContents.printToPDF({pageSize:'A4',preferCSSPageSize:true,printBackground:true})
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
        win.webContents.print({silent:false,printBackground:true,deviceName:s.printer||undefined,pageSize:'A4',margins:{marginType:'none'}},(success,reason)=>{
          if(success||reason?.toLowerCase().includes('cancel')) resolve(success)
          else reject(Error(reason||'Printing failed.'))
        })
      })
    }
    return true
  } finally {document.clear();if(!win.isDestroyed()) win.destroy()}
}
let voice:VoiceSession
let speech:SpeechRuntime
let speechPreview:SpeechRuntime
function billingVocabulary(lang:ReturnType<typeof language>){
  const recent=(table:'customers'|'products')=>(store.master(table) as {name:string}[]).slice(0,8)
    .map(row=>String(row.name??'').replace(/[^\p{L}\p{M}\p{N} .&-]/gu,' ').slice(0,40))
  const english='Invoice, GST, rupees, dashboard, payment'
  const tamil='இன்வாய்ஸ், ரூபாய், ஜிஎஸ்டி, நிலுவை'
  const terms=lang==='en'?english:lang==='ta'?tamil:english+', '+tamil
  return [terms,...recent('customers'),...recent('products')].join(', ').slice(0,450)
}
const handlers:Record<string,(...args:unknown[])=>unknown>={
  voiceTranscribe:(samples,model,lang,threads)=>speech.transcribe(samples,model,lang,threads,false,billingVocabulary(language(lang))),
  voicePreview:(samples,lang,threads)=>speechPreview.transcribe(samples,'base',lang,threads,true),
  voiceStopPreview:()=>speechPreview.cancel(),
  voiceProgress:()=>speech.partial.trim(),
  voiceSubmit:(input,lang,invoice,acoustic)=>voice.submit(text(input,1500,true),language(lang),invoice,acoustic),
  voiceApprove:token=>voice.approve(token),
  voiceCancel:()=>{speech.cancel();speechPreview.cancel();voice.cancel()},
  voiceSpeak:(message,lang,speed)=>speech.speak(message,lang,speed),
  load:()=>({autoBackupError,settings:store.settings(),customers:store.master('customers'),products:store.master('products'),invoices:store.list()}),
  customer:v=>store.master('customers',v),
  product:v=>store.master('products',v),
  save:(v,mode,reason)=>store.save(v,mode,reason),
  remove:(key,v)=>store.remove(key,v),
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
    const r=await dialog.showSaveDialog(window,{defaultPath:join(store.settings().backupFolder||app.getPath('documents'),'InvoiceStudio-'+today()+'.sqlite'),filters:[{name:'SQLite backup',extensions:['sqlite']}]})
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
    speech.cancel();speechPreview.cancel();voice.cancel()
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
    const isAssistant=(wc:Electron.WebContents|null,url:string)=>Boolean(window&&!window.isDestroyed()&&wc===window.webContents&&url.startsWith('file:')&&url===window.webContents.getURL())
    session.defaultSession.setPermissionCheckHandler((wc,permission,_origin,details)=>
      permission==='media'&&details.mediaType==='audio'&&isAssistant(wc,details.requestingUrl??''))
    session.defaultSession.setPermissionRequestHandler((wc,permission,cb,details)=>
      cb(permission==='media'&&'mediaTypes' in details&&details.mediaTypes?.length===1&&details.mediaTypes[0]==='audio'&&isAssistant(wc,details.requestingUrl)))
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},(_details,cb)=>cb({cancel:true}))
    const folder=app.getPath('userData')
    mkdirSync(folder,{recursive:true})
    dbPath=join(folder,'invoice-studio.sqlite')
    store=new Store(dbPath)
    const voiceRoot=app.isPackaged?join(process.resourcesPath,'voice'):join(__dirname,'..','voice-runtime')
    speech=new SpeechRuntime(voiceRoot)
    speechPreview=new SpeechRuntime(voiceRoot)
    voice=new VoiceSession(store,(mode,key)=>documentOutput(key,mode),
      async (title,details)=>(await dialog.showMessageBox(window,{type:'warning',title:'Voice assistant',message:title,detail:details.join('\n'),buttons:['Cancel','Confirm'],defaultId:0,cancelId:0})).response===1,
      ()=>{databaseChanged=true})
    ipcMain.handle('studio',async(event,action,args)=>{
      try {
        if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||typeof action!=='string'||!Object.hasOwn(handlers,action)||!Array.isArray(args)||args.length>4) throw Error('Invalid application request.')
        const value=await handlers[action](...args)
        if(['customer','product','save','remove','payment','settings'].includes(action)) databaseChanged=true
        return {ok:true,value}
      } catch(error) {return {ok:false,error:error instanceof Error?error.message:'Operation failed.'}}
    })
    window=makeWindow(true)
    window.once('closed',()=>{speech.cancel();speechPreview.cancel();voice.cancel();app.quit()})
    await window.loadFile(join(__dirname,'index.html'))
    const runBackup=()=>void autoBackup().catch(e=>{autoBackupError=e instanceof Error?e.message:String(e)})
    runBackup()
    const timer=setInterval(runBackup,60*60*1000)
    timer.unref()
  }).catch(e=>{dialog.showErrorBox('Unable to open Invoice Studio',String(e));app.quit()})
}
app.on('window-all-closed',()=>app.quit())

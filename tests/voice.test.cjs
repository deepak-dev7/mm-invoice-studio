const assert=require('node:assert/strict')
const {test}=require('node:test')
const {mkdtemp,rm,writeFile}=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join,resolve}=require('node:path')
const {normalize,quantities,itemParts,matches,requestedDate}=require('../dist/voice-parser')
const {VoiceSession}=require('../dist/voice-session')
const {SpeechRuntime,wav}=require('../dist/voice-runtime')
const {Store}=require('../dist/db')

async function fixture(t,confirm=async()=>true){
  const folder=await mkdtemp(join(tmpdir(),'invoice-voice-test-'))
  const store=new Store(join(folder,'test.sqlite'))
  store.master('customers',{name:'ABC Industries',address:'Chennai',gstin:''})
  store.master('products',{name:'Steel rods',description:'',part:'ST',hsn:'',rate:'250',gst:'18'})
  store.master('products',{name:'Brass nuts',description:'',part:'BR',hsn:'',rate:'20',gst:'12'})
  t.after(async()=>{store.db.close();await rm(folder,{recursive:true,force:true})})
  const voice=new VoiceSession(store,async()=>true,confirm,()=>{})
  return {voice,store,send:input=>voice.submit(input,'auto')}
}

test('English, Tamil and Tanglish normalization, spoken quantities, Indian currency, and dates',()=>{
  assert.deepEqual(quantities(normalize('twenty five thousand rupees')).map(n=>n.value),['25000'])
  assert.deepEqual(quantities(normalize('இரண்டு லட்சம் ஐம்பது ஆயிரம் ரூபாய்')).map(n=>n.value),['250000'])
  assert.equal(quantities(normalize('₹1,23,45,678.50'))[0].value,'12345678.5')
  assert.equal(quantities(normalize('two crore three lakh five thousand'))[0].value,'20305000')
  assert.deepEqual(itemParts(normalize('50 steel rods at 250 rupees and 18 percent GST')),
    {name:'steel rods',qty:'50',rate:'250',gst:'18'})
  assert.equal(normalize('ABC Industriesக்கு ஒரு புது இன்வாய்ஸ் உருவாக்கு.'),'abc industries one new invoice create')
  assert.equal(normalize('ABC company ku new invoice create pannu.'),'abc company new invoice create')
  assert.equal(requestedDate('yesterday','2026-01-01'),'2025-12-31')
})

test('ranked matching retains ambiguous customers, and fuzzy products need clarification',()=>{
  const records=[{name:'ABC Industries'},{name:'ABC Industrial'},{name:'XYZ Tools'}]
  assert.equal(matches('ABC',records).length,2)
  assert.equal(matches('ABC industries',records)[0].score,1)
  assert.equal(matches('steal rods',[{name:'Steel rods'}])[0].score<1,true)
})

test('navigation accepts a natural spoken article',async t=>{
  const {send}=await fixture(t)
  assert.equal((await send('Open the dashboard.')).effect.route,'Dashboard')
})

test('one-shot invoice uses existing GST engine, confirmation is one-use, and duplicate save cannot issue twice',async t=>{
  const {send,voice,store}=await fixture(t)
  const draft=await send('Create an invoice for ABC Industries with 50 steel rods at 250 rupees each and 18 percent GST.')
  assert.match(draft.message,/14,750\.00/)
  assert.ok(draft.details.some(line=>line.includes('12,500.00')))
  const issue=await send('Issue invoice')
  assert.equal(issue.state,'Confirmation')
  assert.equal(store.list().length,0)
  const saved=await voice.approve(issue.token)
  assert.equal(saved.effect.invoice.total,1475000)
  await assert.rejects(()=>voice.approve(issue.token),/expired/)
  assert.equal((await send('Issue invoice')).state,'Clarification')
  assert.equal(store.list().length,1)
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
})

test('Tamil then mixed-language invoice, rate and GST follow-up, draft edits and undo',async t=>{
  const {send,store}=await fixture(t)
  assert.equal((await send('ABC Industriesக்கு ஒரு புது இன்வாய்ஸ் உருவாக்கு.')).state,'Clarification')
  assert.equal((await send('ஐம்பது steel rods add பண்ணு, ஒரு piece இருநூற்றி ஐம்பது ரூபாய்.')).state,'Clarification')
  assert.match((await send('பதினெட்டு சதவீதம்')).message,/14,750\.00/)
  assert.match((await send('Change quantity to 75')).message,/22,125\.00/)
  assert.match((await send('Undo the last draft modification')).message,/14,750\.00/)
  await send('Save draft')
  assert.equal(store.list()[0].total,1475000)
  assert.equal(store.list()[0].number,undefined)
})

test('multiple items in Tanglish flow and cancelled issue',async t=>{
  const {send,voice,store}=await fixture(t,async()=>false)
  assert.equal((await send('ABC company ku new invoice create pannu.')).state,'Clarification')
  await send('1')
  await send('Add 2 steel rods at 250 rupees and 18 percent GST')
  await send('Add 3 brass nuts at 20 rupees and 12 percent GST')
  const issue=await send('Issue invoice')
  assert.equal(issue.details.filter(d=>d.includes(' × ')).length,2)
  assert.equal((await voice.approve(issue.token)).message,'Operation cancelled.')
  assert.equal(store.list().length,0)
  assert.equal((await send('Save draft')).effect.invoice.total,65720)
})

test('payment requires allocation and native confirmation and can be cancelled',async t=>{
  const {send,voice,store}=await fixture(t)
  for(let n=0;n<2;n++){
    await send('Create invoice for ABC Industries with 50 steel rods at 250 rupees and 18 percent GST')
    await voice.approve((await send('Issue invoice')).token)
  }
  const request=await send('ABC Industries paid 1,000 rupees today by UPI')
  assert.equal(request.state,'Clarification')
  assert.equal(request.details.length,2)
  const payment=await send('Invoice number 40')
  assert.equal(payment.state,'Confirmation')
  assert.equal(store.list().reduce((sum,i)=>sum+i.received,0),0)
  await send('Cancel this operation')
  await assert.rejects(()=>voice.approve(payment.token),/expired/)
  await send('ABC Industries paid 1,000 rupees today by UPI')
  const allocation=await send('Invoice number 41')
  await voice.approve(allocation.token)
  assert.equal(store.list().find(i=>i.number===40).received,0)
  assert.equal(store.list().find(i=>i.number===41).received,100000)
  assert.equal(store.details(store.list().find(i=>i.number===41).id).payments.length,1)
})

test('mixed-language one-shot populates invoice preview and deleted numbers remain reusable',async t=>{
  const {send,voice,store}=await fixture(t)
  const result=await send('ABC Industries ku 50 steel rods add pannu, rate 250 rupees, GST 18 percent.')
  assert.equal(result.effect.preview.customer.name,'ABC Industries')
  assert.equal(result.effect.preview.items[0].qty,'50')
  assert.equal(result.effect.preview.items[0].rate,'250')
  assert.equal(result.effect.preview.items[0].gst,'18')
  const updated=await send('Quantity 100 ஆக்கு.')
  assert.equal(updated.effect.preview.items[0].qty,'100')
  await voice.approve((await send('Issue invoice')).token)
  const pending=await send('Delete invoice number 40')
  assert.equal(store.list()[0].number,40)
  await voice.approve(pending.token)
  assert.equal(store.settings().next,40)
  await send('Create invoice for ABC Industries with 1 steel rod at 250 rupees and 18 percent GST')
  const reused=await voice.approve((await send('Issue invoice')).token)
  assert.equal(reused.effect.invoice.number,40)
})

test('invalid audio, missing models and corrupt models fail before launching recognition',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'studio-voice-model-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const runtime=new SpeechRuntime(folder)
  await assert.rejects(()=>runtime.transcribe([], 'base','en',2),/Invalid microphone/)
  const audio=new Int16Array(3200)
  assert.equal(wav(audio).readUInt32LE(24),16000)
  await assert.rejects(()=>runtime.transcribe(audio,'base','en',2),/missing/)
  await writeFile(join(folder,'ggml-base-q5_1.bin'),'corrupt')
  await assert.rejects(()=>runtime.transcribe(audio,'base','en',2),/integrity/)
})

test('bundled synthesizer and CPU recognizer process audio through local pipes',{skip:!process.env.INVOICE_STUDIO_TEST_VOICE,timeout:120000},async ()=>{
  const engine=new SpeechRuntime(resolve(process.env.INVOICE_STUDIO_TEST_VOICE))
  for(const [lang,text] of [['en','Open the dashboard.'],['ta','இன்று மழை பெய்கிறது.']]){
    const audio=await engine.speak(text,lang,0.85)
    assert.equal(audio.readUInt32LE(40),audio.length-44)
    const count=Math.floor((audio.length-44)/2*16000/22050)
    const samples=new Int16Array(count+4800)
    for(let i=0;i<count;i++)samples[i+1600]=audio.readInt16LE(44+2*Math.floor(i*22050/16000))
    const result=await engine.transcribe(samples,'small',lang,2)
    assert.equal(result.language,lang)
    assert.ok(lang==='en'?/dashboard/i.test(result.text):/\p{Script=Tamil}/u.test(result.text),result.text)
    assert.ok(Number.isFinite(result.confidence))
  }
})

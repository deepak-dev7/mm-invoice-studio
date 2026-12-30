const assert = require('node:assert/strict')
const {mkdtemp, rm} = require('node:fs/promises')
const {tmpdir} = require('node:os')
const {resolve, join, dirname} = require('node:path')
const {_electron: electron} = require('playwright-core')
const {SpeechRuntime} = require('../dist/voice-runtime')

async function run(){
  const profile=await mkdtemp(join(tmpdir(),'invoice-voice-windows-'))
  const installed=process.env.INVOICE_STUDIO_TEST_EXE
  const runtime=installed?join(dirname(installed),'resources','voice'):resolve('voice-runtime')
  let app
  try{
    const source=await new SpeechRuntime(runtime).speak('Open the dashboard.', 'en', 0.85)
    const length=Math.floor((source.length-44)/2*16000/22050)
    const samples=new Int16Array(length+41600)
    for(let i=0;i<length;i++)samples[i+3200]=source.readInt16LE(44+Math.floor(i*22050/16000)*2)
    app=await electron.launch({
      executablePath:installed||require('electron'),
      args:[...(installed?[]:[resolve('.')]),'--user-data-dir='+profile,'--use-fake-device-for-media-stream'],
      timeout:30000
    })
    const page=await app.firstWindow()
    const call=(action,...args)=>page.evaluate(([verb,params])=>window.studio.call(verb,...params),[action,args])
    const type=async text=>{
      await page.getByRole('textbox',{name:'Command',exact:true}).fill(text)
      await page.getByRole('button',{name:'Run command',exact:true}).click()
    }
    const audioStream=async (samples,level)=>page.evaluate(({pcm,level})=>{
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
        const context=new AudioContext()
        await context.resume()
        const buffer=context.createBuffer(1,pcm.length,16000)
        buffer.copyToChannel(Float32Array.from(pcm,value=>value/32768*level),0)
        const source=context.createBufferSource(),destination=context.createMediaStreamDestination()
        source.buffer=buffer
        source.connect(destination)
        source.start(context.currentTime+0.65)
        source.onended=()=>setTimeout(()=>void context.close(),2500)
        return destination.stream
      }})
    },{pcm:Array.from(samples),level})
    await page.getByRole('heading',{name:'Dashboard',exact:true}).waitFor()
    await page.getByRole('button',{name:'Voice assistant',exact:true}).click()
    await type('Open settings')
    await page.getByRole('heading',{name:'Settings',exact:true}).waitFor()
    await page.getByText('Voice settings',{exact:true}).click()
    await page.getByLabel('Recognition language',{exact:true}).selectOption('en')
    await page.getByLabel('Model',{exact:true}).selectOption('base')
    await page.getByText('Voice settings',{exact:true}).click()
    await page.evaluate(async ()=>{
      // Assert that the app's permission handler permits an audio-only microphone stream.
      const device=await navigator.mediaDevices.getUserMedia({audio:true,video:false})
      if(device.getAudioTracks()[0]?.readyState!=='live')throw Error('No active microphone track.')
      device.getTracks().forEach(track=>track.stop())
    })
    // The audio-service sandbox can substitute silence for a file outside the app.
    await audioStream(samples,0.025)
    await page.getByRole('button',{name:'Start microphone',exact:true}).click()
    await page.getByRole('status').getByText('Listening',{exact:true}).waitFor({timeout:10000})
    await page.waitForFunction(()=>document.querySelector('#voice-panel [role=alert]')||
      document.querySelector('#voice-panel [role=status]')?.textContent==='Ready'&&document.querySelector('#voice-panel textarea')?.value,{},{timeout:90000})
    const heard=await page.getByRole('textbox',{name:'Command',exact:true}).inputValue()
    assert.match(heard,/dashboard/i,await page.locator('#voice-panel').innerText())
    await type('Open the dashboard.')
    await page.getByRole('heading',{name:'Dashboard',exact:true}).waitFor()
    await page.evaluate(()=>Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:()=>Promise.reject(new DOMException('Missing device','NotFoundError'))}))
    await page.getByRole('button',{name:'Start microphone',exact:true}).click()
    const microphoneError=page.locator('#voice-panel [role=alert]')
    await microphoneError.waitFor({timeout:10000})
    assert.match(await microphoneError.textContent(),/Microphone unavailable/)

    await type('Open settings')
    await page.getByRole('heading',{name:'Settings',exact:true}).waitFor()
    const assistantMode=page.getByRole('switch',{name:'Assistant mode',exact:true})
    await assistantMode.check()
    await page.getByText('Voice settings',{exact:true}).click()
    await page.getByRole('checkbox',{name:'Read responses aloud',exact:true}).uncheck()
    await page.getByText('Voice settings',{exact:true}).click()
    const phrase=samples.subarray(3200,3200+length)
    const repeats=Math.max(2,Math.floor(17*16000/(length+3200)))
    const extended=new Int16Array(repeats*(length+3200))
    for(let i=0;i<repeats;i++)extended.set(phrase,i*(length+3200))
    await audioStream(extended,0.35)
    await page.getByRole('button',{name:'Start microphone',exact:true}).click()
    try{
      await page.waitForFunction(()=>document.querySelector('#voice-panel [role=status]')?.textContent==='Listening'&&
        document.querySelector('#voice-panel textarea')?.value,{},{timeout:25000})
    }catch(error){
      throw Error(await page.locator('#voice-panel').innerText(),{cause:error})
    }
    await page.getByRole('button',{name:'Cancel',exact:true}).click()
    await audioStream(samples,0.35)
    await page.getByRole('button',{name:'Start microphone',exact:true}).click()
    try{
      await page.waitForFunction(()=>['Completed','Awaiting clarification','Error'].includes(document.querySelector('#voice-panel [role=status]')?.textContent),{},{timeout:60000})
    }catch(error){
      throw Error(await page.locator('#voice-panel').innerText(),{cause:error})
    }
    assert.equal(await page.getByRole('heading',{name:'Dashboard',exact:true}).count(),1,await page.locator('#voice-panel').innerText())
    await assistantMode.uncheck()

    assert.ok((await call('customer',{name:'ABC Industries',address:'Chennai',gstin:''})).ok)
    assert.ok((await call('product',{name:'Steel rods',description:'',part:'',hsn:'',rate:'250',gst:'18'})).ok)
    await type('Create invoice for ABC Industries with 50 steel rods at 250 rupees and 18 percent GST')
    await page.getByLabel('Assistant response').getByText('Draft total ₹14,750.00',{exact:true}).waitFor()
    await type('Issue invoice')
    const confirm=page.getByRole('button',{name:'Review and confirm',exact:true})
    await confirm.waitFor()
    assert.equal((await call('load')).value.invoices.length,0)
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:0,checkboxChecked:false})})
    await confirm.click()
    await page.getByLabel('Assistant response').getByText('Operation cancelled.',{exact:true}).waitFor()
    assert.equal((await call('load')).value.invoices.length,0)
    await type('Issue invoice')
    await confirm.waitFor()
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1,checkboxChecked:false})})
    await confirm.click()
    await page.getByRole('heading',{name:'INV-000040',exact:true}).waitFor()
    const invoices=(await call('load')).value.invoices
    assert.equal(invoices.length,1)
    assert.equal(invoices[0].total,1475000)
    await page.getByRole('button',{name:'Close voice assistant',exact:true}).click()
    assert.equal(await page.getByRole('complementary',{name:'Voice assistant'}).count(),0)
    console.log('Windows voice workflow passed: quiet input, live text during capture, automatic submission after a pause, device errors, and confirmation.')
  }finally{
    if(app)await app.close()
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300})
  }
}
run().catch(error=>{console.error(error);process.exitCode=1})

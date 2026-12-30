import {useEffect,useRef,useState} from 'react'
import type {VoiceReply} from './voice-session'
import type {VoiceLanguage} from './voice-runtime'

type Prefs={input:VoiceLanguage;response:VoiceLanguage;model:'small'|'base';threads:number;speed:number;volume:number;spoken:boolean;shortcut:string;device:string;microphone:boolean;assistant:boolean;noiseReduction:boolean}
const defaults:Prefs={input:'auto',response:'auto',model:'small',threads:4,speed:1,volume:0.75,spoken:false,shortcut:'F8',device:'',microphone:true,assistant:false,noiseReduction:true}
const storageKey='invoice-voice-settings'
function settings():Prefs{
  try{
    const value=JSON.parse(localStorage.getItem(storageKey)??'{}')
    const lang=(v:unknown):VoiceLanguage=>v==='ta'||v==='en'?v:'auto'
    return {input:lang(value.input),response:lang(value.response),model:value.model==='base'?'base':'small',
      threads:[1,2,4,8].includes(value.threads)?value.threads:4,speed:value.speed>=0.6&&value.speed<=1.5?value.speed:1,
      volume:value.volume>=0&&value.volume<=1?value.volume:0.75,spoken:value.spoken===true,
      shortcut:['F8','F9','F10','Off'].includes(value.shortcut)?value.shortcut:'F8',
      device:typeof value.device==='string'?value.device:'',microphone:value.microphone!==false,assistant:value.assistant===true,noiseReduction:value.noiseReduction!==false}
  }catch{return defaults}
}
type Capture={stream:MediaStream;context:AudioContext;frames:{pcm:Int16Array;energy:number}[];timer:number;node:AudioWorkletNode;heard:boolean;peak:number}
type Phase='Ready'|'Listening'|'Processing'|'Understanding'|'Executing'|'Error'|VoiceReply['state']
type Transcript={text:string;language:string;confidence:number}
type Props={call:<T>(action:string,...args:unknown[])=>Promise<T>;apply:(effect:NonNullable<VoiceReply['effect']>)=>Promise<void>;disabled:boolean;onCancel:()=>void;invoiceId?:number}
const emptyMeter=Array(24).fill(0) as number[]
function pcmSamples(frames:Capture['frames'],gain=1){
  const samples=new Int16Array(frames.reduce((n,frame)=>n+frame.pcm.length,0))
  let offset=0
  for(const {pcm} of frames){
    samples.set(gain===1?pcm:Int16Array.from(pcm,s=>Math.max(-32768,Math.min(32767,Math.round(s*gain)))),offset)
    offset+=pcm.length
  }
  return samples
}

export function VoiceAssistant({call,apply,disabled,invoiceId,onCancel}:Props){
  const [open,setOpen]=useState(false)
  const [prefs,setPrefs]=useState(settings)
  const [phase,setPhase]=useState<Phase>('Ready')
  const [meter,setMeter]=useState(emptyMeter)
  const [transcript,setTranscript]=useState('')
  const [recognition,setRecognition]=useState<Transcript>()
  const [reply,setReply]=useState<VoiceReply>()
  const [heard,setHeard]=useState('')
  const [error,setError]=useState('')
  const [history,setHistory]=useState<{user:string;assistant:string}[]>([])
  const [devices,setDevices]=useState<MediaDeviceInfo[]>([])
  const [inputName,setInputName]=useState('')
  const capture=useRef<Capture|undefined>(undefined)
  const generation=useRef(0)
  const busy=useRef(false)
  const playback=useRef<AudioContext|undefined>(undefined)
  const pendingStream=useRef<MediaStream|undefined>(undefined)
  const launch=useRef<HTMLButtonElement>(null)
  const command=useRef<HTMLTextAreaElement>(null)

  function stopSpeech(){
    window.speechSynthesis?.cancel()
    if(playback.current){void playback.current.close().catch(()=>{});playback.current=undefined}
  }
  function release(){
    pendingStream.current?.getTracks().forEach(track=>track.stop())
    pendingStream.current=undefined
    const active=capture.current
    capture.current=undefined
    if(!active)return
    clearTimeout(active.timer);active.node.port.onmessage=null
    active.stream.getTracks().forEach(track=>track.stop())
    void active.context.close().catch(()=>{})
    setMeter(emptyMeter)
    return active
  }
  function fail(cause:unknown){
    setError(cause instanceof Error?cause.message:'Voice operation failed.')
    setPhase('Error')
  }
  async function cancel(close=false){
    generation.current++
    release();stopSpeech();onCancel()
    setTranscript('');setRecognition(undefined);setReply(undefined);setHeard('');setHistory([]);setError('');setPhase('Ready')
    if(close){setOpen(false);launch.current?.focus()}
    try{await call('voiceCancel')}catch(cause){if(!close)fail(cause)}
  }
  async function speak(message:string,lang:'ta'|'en',version:number){
    if(!prefs.spoken||!prefs.volume||version!==generation.current)return
    const spoken=message.replace(/₹([0-9,.]+)/g,lang==='ta'?'$1 ரூபாய்':'$1 rupees')
    const voices=window.speechSynthesis?.getVoices()??[]
    const native=voices.find(v=>v.localService&&v.lang.toLowerCase().startsWith(lang))
    try{
      const data=await call<Uint8Array>('voiceSpeak',spoken.slice(0,600),lang,prefs.speed)
      if(version!==generation.current||capture.current)return
      const context=new AudioContext()
      playback.current=context
      const audio=await context.decodeAudioData(new Uint8Array(data).buffer)
      if(version!==generation.current||capture.current||context.state==='closed')return
      const source=context.createBufferSource(),gain=context.createGain()
      source.buffer=audio;gain.gain.value=prefs.volume
      source.connect(gain).connect(context.destination);source.start()
      source.onended=()=>{if(playback.current===context){playback.current=undefined;void context.close().catch(()=>{})}}
    }catch{
      if(version!==generation.current)return
      stopSpeech()
      if(native){
        const utterance=new SpeechSynthesisUtterance(spoken)
        utterance.voice=native;utterance.lang=native.lang;utterance.rate=prefs.speed;utterance.volume=prefs.volume
        window.speechSynthesis.speak(utterance)
      }else setError('Speech playback is unavailable. The response is shown below.')
    }
  }
  async function submit(token?:string,dictated?:Transcript){
    const input=dictated?.text??transcript
    if(disabled||busy.current||capture.current||(!token&&!input.trim()))return
    busy.current=true
    const version=++generation.current
    stopSpeech();setError('');setPhase(token?'Executing':'Understanding')
    try{
      const lang=prefs.response==='auto'?(/\p{Script=Tamil}/u.test(input)||(dictated??recognition)?.language==='ta'?'ta':'en'):prefs.response
      const next=token?await call<VoiceReply>('voiceApprove',token):await call<VoiceReply>('voiceSubmit',input,lang,invoiceId,dictated?.confidence)
      if(version!==generation.current)return
      if(next.effect)await apply(next.effect)
      if(version!==generation.current)return
      setReply(next);setPhase(next.state);setTranscript(next.retry?input:'');setRecognition(next.retry?dictated??recognition:undefined)
      if(!token)setHeard(input)
      setHistory(previous=>[...previous,{user:token?'Confirmation':input,assistant:next.message}].slice(-16))
      void speak(next.message,lang,version)
    }catch(cause){if(generation.current===version){setReply(undefined);fail(cause)}}
    finally{busy.current=false}
  }
  async function finish(){
    const active=release()
    if(!active)return
    void call('voiceStopPreview').catch(()=>{})
    if(!active.frames.length){fail(Error('The microphone delivered no audio. Check the selected Windows input device.'));return}
    if(active.peak<0.00018){fail(Error('The microphone is sending silence. Check the input device, its mute switch, and the Windows input level.'));return}
    const version=generation.current
    busy.current=true
    setPhase('Processing')
    const threshold=Math.max(0.00018,active.peak*0.06)
    const first=active.frames.findIndex(frame=>frame.energy>=threshold)
    let last=active.frames.length-1
    while(last>first&&active.frames[last].energy<threshold)last--
    const frames=active.frames.slice(Math.max(0,first-3),last+6)
    const gain=Math.min(12,Math.max(1,0.08/active.peak))
    const samples=pcmSamples(frames,gain)
    try{
      const result=await call<Transcript>('voiceTranscribe',samples,prefs.model,prefs.input,prefs.threads)
      if(generation.current!==version)return
      if(!result.text||/^\s*[[(].*[)\]]\s*$/.test(result.text))throw Error('No clear transcription. Try a shorter command.')
      setTranscript(result.text);setRecognition(result);setPhase('Ready');requestAnimationFrame(()=>command.current?.focus())
      if(prefs.assistant){
        busy.current=false
        await submit(undefined,result)
      }
    }catch(cause){if(generation.current===version)fail(cause)}
    finally{busy.current=false}
  }
  async function listen(){
    if(disabled||busy.current||!prefs.microphone)return
    if(capture.current){await finish();return}
    const version=++generation.current
    busy.current=true
    stopSpeech();setOpen(true);setError('');setTranscript('');setRecognition(undefined)
    let context:AudioContext|undefined
    try{
      const stream=await navigator.mediaDevices.getUserMedia({video:false,audio:{channelCount:1,echoCancellation:true,noiseSuppression:prefs.noiseReduction,autoGainControl:true,
        ...(prefs.device?{deviceId:{exact:prefs.device}}:{})}})
      if(generation.current!==version){stream.getTracks().forEach(track=>track.stop());return}
      pendingStream.current=stream
      setInputName(stream.getAudioTracks()[0]?.label??'')
      void navigator.mediaDevices.enumerateDevices().then(list=>setDevices(list.filter(item=>item.kind==='audioinput'&&item.deviceId&&item.deviceId!=='default'&&item.deviceId!=='communications'))).catch(()=>{})
      context=new AudioContext()
      await context.audioWorklet.addModule(new URL('voice-worklet.js',location.href).href)
      if(generation.current!==version){await context.close();return}
      const node=new AudioWorkletNode(context,'invoice-voice')
      const source=context.createMediaStreamSource(stream),silence=context.createGain()
      const highpass=context.createBiquadFilter(),lowpass=context.createBiquadFilter()
      highpass.type='highpass';highpass.frequency.value=80;highpass.Q.value=0.7
      lowpass.type='lowpass';lowpass.frequency.value=7400;lowpass.Q.value=0.7
      silence.gain.value=0
      source.connect(highpass).connect(lowpass).connect(node).connect(silence).connect(context.destination)
      const active:Capture={stream,context,frames:[],node,timer:window.setTimeout(()=>void finish(),20000),heard:false,peak:0}
      capture.current=active;pendingStream.current=undefined
      let quiet=0,loud=0,lastPreview=0,decoding=false,noiseFloor=0.002
      node.port.onmessage=(event:MessageEvent<Float32Array>)=>{
        if(capture.current!==active)return
        const frame=event.data
        const energy=Math.sqrt(frame.reduce((sum,sample)=>sum+sample*sample,0)/frame.length)
        active.peak=Math.max(active.peak,energy)
        const pcm=Int16Array.from(frame,sample=>Math.round(Math.max(-1,Math.min(1,sample))*32767))
        if(energy<noiseFloor)noiseFloor=Math.max(0.00008,noiseFloor*0.8+energy*0.2)
        if(energy>=Math.max(0.00035,active.peak*0.11,noiseFloor*2.1)){loud++;quiet=0;if(loud>=2)active.heard=true}else quiet++
        active.frames.push({pcm,energy})
        setMeter(values=>[...values.slice(1),Math.min(1,Math.sqrt(energy)*2)])
        if(active.frames.length>=312||active.heard&&quiet>=26){void finish();return}
        const frameCount=active.frames.length
        if(prefs.assistant&&active.heard&&!decoding&&quiet<4&&frameCount-lastPreview>=28){
          lastPreview=frameCount;decoding=true
          const first=active.frames.findIndex(frame=>frame.energy>=0.00018)
          const sample=pcmSamples(active.frames.slice(Math.max(0,first-3)),Math.min(12,Math.max(1,0.08/active.peak)))
          void call<Transcript>('voicePreview',sample,prefs.input,Math.min(prefs.threads,4)).then(result=>{
            if(capture.current===active&&result.text&&!/^\s*[[(].*[)\]]\s*$/.test(result.text))setTranscript(result.text)
          }).catch(()=>{}).finally(()=>{decoding=false})
        }
      }
      stream.getAudioTracks().forEach(track=>track.addEventListener('ended',()=>{
        if(capture.current===active){release();fail(Error('The microphone disconnected.'))}
      },{once:true}))
      await context.resume()
      if(generation.current===version)setPhase('Listening')
    }catch(cause){
      if(generation.current===version){
        release()
        const name=cause&&typeof cause==='object'&&'name' in cause?cause.name:''
        const setup=name==='OverconstrainedError'?'The selected microphone is unavailable. Choose Windows default in Voice settings.':
          name==='NotAllowedError'||name==='SecurityError'?'Microphone permission denied. Enable Windows microphone access for desktop apps.':
          name==='NotFoundError'||name==='NotReadableError'||!context?'Microphone unavailable. Check Windows microphone access or type a command.':
          'The microphone could not start recording. Try again or type a command.'
        fail(Error(setup))
      }
      if(context&&context.state!=='closed')void context.close().catch(()=>{})
    }finally{busy.current=false}
  }
  useEffect(()=>{
    const keyboard=(event:KeyboardEvent)=>{
      if(!event.repeat&&event.key===prefs.shortcut&&!event.altKey&&!event.ctrlKey&&!event.shiftKey&&!event.metaKey){
        event.preventDefault();void listen()
      }
      if(open&&event.key==='Escape'&&phase!=='Executing'){event.preventDefault();void cancel(true)}
    }
    const hide=()=>{if(document.hidden&&(capture.current||pendingStream.current))void cancel()}
    window.addEventListener('keydown',keyboard);document.addEventListener('visibilitychange',hide)
    return ()=>{window.removeEventListener('keydown',keyboard);document.removeEventListener('visibilitychange',hide)}
  })
  useEffect(()=>{if(open)command.current?.focus()},[open])
  useEffect(()=>{
    if(phase!=='Processing')return
    const version=generation.current
    let active=true
    const poll=window.setInterval(()=>{
      void call<string>('voiceProgress').then(partial=>{
        if(active&&partial&&generation.current===version)setTranscript(partial)
      }).catch(()=>{})
    },300)
    return ()=>{active=false;window.clearInterval(poll)}
  },[phase,call])
  function update<K extends keyof Prefs>(key:K,value:Prefs[K]){
    const next={...prefs,[key]:value,...(key==='assistant'&&value===true?{spoken:true}:{})}
    setPrefs(next);localStorage.setItem(storageKey,JSON.stringify(next))
    if(key==='spoken'&&!value||key==='volume'&&value===0){generation.current++;stopSpeech()}
  }
  const controlsBusy=['Listening','Processing','Understanding','Executing'].includes(phase)
  const languageSelect=(label:string,key:'input'|'response')=><label>{label}<select aria-label={label} value={prefs[key]} onChange={e=>update(key,e.target.value as VoiceLanguage)}><option value="auto">Automatic</option><option value="en">English</option><option value="ta">தமிழ்</option></select></label>
  const state=phase==='Clarification'?'Awaiting clarification':phase==='Confirmation'?'Awaiting confirmation':phase
  return <>
    <button ref={launch} className="voice-launch" aria-label="Voice assistant" aria-expanded={open} aria-controls="voice-panel" onClick={()=>open?void cancel(true):setOpen(true)}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3"/></svg>
      Voice assistant
    </button>
    {open&&<aside id="voice-panel" className="voice-panel" aria-labelledby="voice-title">
      <header className="voice-heading"><div><h2 id="voice-title">Voice assistant</h2><span>English · தமிழ் · Tanglish</span></div><button aria-label="Close voice assistant" disabled={phase==='Executing'} onClick={()=>void cancel(true)}>×</button></header>
      <div className="voice-capture">
        <button className={'voice-mic'+(phase==='Listening'?' listening':'')} disabled={disabled||!prefs.microphone||controlsBusy&&phase!=='Listening'} onClick={()=>void listen()}>{phase==='Listening'?'Stop listening':'Start microphone'}</button>
        <div className="voice-meter" aria-hidden="true">{meter.map((level,i)=><i key={i} style={{height:4+Math.round(level*24)}}/>)}</div>
        <strong role="status">{state}</strong>
      </div>
      <label className="voice-mode"><input type="checkbox" role="switch" checked={prefs.assistant} disabled={controlsBusy} onChange={e=>update('assistant',e.target.checked)}/>Assistant mode</label>
      {prefs.assistant&&<p className="voice-subtitle">Live text appears as audio is decoded. Commands run after you pause. Financial actions open a confirmation.</p>}
      {inputName&&phase==='Listening'&&<p className="voice-subtitle">{inputName}</p>}
      <form onSubmit={event=>{event.preventDefault();void submit()}}>
        <label>Command<textarea ref={command} value={transcript} onChange={e=>setTranscript(e.target.value)} placeholder="Create an invoice for…" rows={3} maxLength={1500} disabled={controlsBusy}/></label>
        {recognition&&<p className="voice-subtitle">Language: {recognition.language==='ta'?'தமிழ்':recognition.language==='en'?'English':recognition.language} · {recognition.confidence<0.6?'Low confidence. Check the transcript before submitting.':'Review the transcript before submitting.'}</p>}
        <div className="voice-actions"><button className="primary" disabled={disabled||controlsBusy||!transcript.trim()}>Run command</button><button type="button" disabled={disabled||!prefs.microphone||controlsBusy} onClick={()=>void listen()}>Retry microphone</button><button type="button" disabled={phase==='Executing'} onClick={()=>void cancel()}>Cancel</button></div>
      </form>
      {error&&<p role="alert" className="voice-error">{error}</p>}
      {reply&&<section className="voice-reply" aria-label="Assistant response" aria-live="polite">
        <p>{reply.message}</p>{reply.details?.length?<ul>{reply.details.map((entry,i)=><li key={i}>{entry}</li>)}</ul>:null}
        {reply.state==='Clarification'&&heard&&<p className="voice-subtitle">Heard “{heard}”</p>}
        {reply.token&&<button className="primary" disabled={disabled||controlsBusy} onClick={()=>void submit(reply.token)}>Review and confirm</button>}
      </section>}
      {history.length>0&&<details><summary>Conversation</summary><ol className="voice-history">{history.map((entry,i)=><li key={i}><strong>{entry.user}</strong><p>{entry.assistant}</p></li>)}</ol></details>}
      <details><summary>Voice settings</summary><fieldset className="voice-options" disabled={controlsBusy}>
        {languageSelect('Recognition language','input')}{languageSelect('Response language','response')}
        <label>Model<select aria-label="Model" value={prefs.model} onChange={e=>update('model',e.target.value as Prefs['model'])}><option value="small">Small multilingual</option><option value="base">Base multilingual (faster)</option></select></label>
        <label>CPU threads<select value={prefs.threads} onChange={e=>update('threads',Number(e.target.value))}>{[1,2,4,8].map(n=><option key={n}>{n}</option>)}</select></label>
        <label>Listen / stop shortcut<select value={prefs.shortcut} onChange={e=>update('shortcut',e.target.value)}>{['F8','F9','F10','Off'].map(key=><option key={key}>{key}</option>)}</select></label>
        <label>Microphone<select value={prefs.device} onChange={e=>update('device',e.target.value)}><option value="">Windows default</option>{prefs.device&&!devices.some(device=>device.deviceId===prefs.device)&&<option value={prefs.device}>Previously selected device</option>}{devices.map(device=><option key={device.deviceId} value={device.deviceId}>{device.label||'Audio input'}</option>)}</select></label>
        <label className="voice-check"><input type="checkbox" checked={prefs.microphone} onChange={e=>update('microphone',e.target.checked)}/>Enable microphone</label>
        <label className="voice-check"><input type="checkbox" checked={prefs.noiseReduction} onChange={e=>update('noiseReduction',e.target.checked)}/>Noise reduction</label>
        <label className="voice-check"><input type="checkbox" checked={prefs.spoken} onChange={e=>update('spoken',e.target.checked)}/>Read responses aloud</label>
        <label>Speed<input type="range" min="0.6" max="1.5" step=".1" value={prefs.speed} onChange={e=>update('speed',Number(e.target.value))}/></label>
        <label>Volume<input type="range" min="0" max="1" step=".05" value={prefs.volume} onChange={e=>update('volume',Number(e.target.value))}/></label>
      </fieldset></details>
    </aside>}
  </>
}

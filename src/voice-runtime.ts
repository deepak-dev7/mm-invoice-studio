import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises'
import {availableParallelism,tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {StringDecoder} from 'node:string_decoder'
import hashes from '../build/voice-models.json'

export type VoiceLanguage='auto'|'ta'|'en'
export function language(value:unknown):VoiceLanguage{
  if(value==='auto'||value==='ta'||value==='en')return value
  throw Error('Invalid speech language.')
}
export const maxSamples=16000*20
export function wav(samples:Int16Array){
  return waveFile(Buffer.from(samples.buffer,samples.byteOffset,samples.byteLength),16000)
}
function waveFile(pcm:Buffer,sampleRate:number){
  const buffer=Buffer.alloc(44+pcm.length)
  buffer.write('RIFF',0);buffer.writeUInt32LE(buffer.length-8,4);buffer.write('WAVEfmt ',8)
  buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22)
  buffer.writeUInt32LE(sampleRate,24);buffer.writeUInt32LE(sampleRate*2,28)
  buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36)
  buffer.writeUInt32LE(pcm.length,40)
  pcm.copy(buffer,44)
  return buffer
}
function processAudio(exe:string,args:string[],input:Buffer,signal:AbortSignal,limit:number,onChunk?:(chunk:Buffer)=>void){
  return new Promise<Buffer>((resolve,reject)=>{
    const child=spawn(exe,args,{cwd:dirname(exe),windowsHide:true,signal,stdio:['pipe','pipe','ignore']})
    const chunks:Buffer[]=[]
    let bytes=0
    child.stdout.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length
      if(bytes>limit){child.kill();return}
      chunks.push(chunk)
      onChunk?.(chunk)
    })
    child.stdin.on('error',()=>{})
    child.once('error',reject)
    child.once('close',code=>code===0&&bytes<=limit?resolve(Buffer.concat(chunks)):reject(Error('The offline speech engine failed.')))
    child.stdin.end(input)
  })
}
function provisional(text:string){
  const words=text.split(/\s+/)
  const key=words.map(word=>word.toLowerCase().replace(/[.,!?]+$/,''))
  for(let length=1;length<=Math.min(32,Math.floor(words.length/2));length++){
    if(key.slice(0,length).every((word,i)=>word===key[i+length]))return words.slice(0,length).join(' ')
  }
  return text.slice(0,250)
}

export class SpeechRuntime {
  private task?:AbortController
  private checked=new Map<string,string>()
  partial=''
  constructor(private root:string){}
  cancel(){this.partial='';this.task?.abort()}
  private async model(file:keyof typeof hashes,signal:AbortSignal){
    const path=join(this.root,file)
    const info=await stat(path).catch(()=>{throw Error('The selected offline voice model is missing. Reinstall the voice-enabled application.')})
    const stamp=info.size+':'+info.mtimeMs
    if(this.checked.get(file)!==stamp){
      const hash=createHash('sha256')
      for await(const block of createReadStream(path,{signal}))hash.update(block)
      if(hash.digest('hex')!==hashes[file])throw Error('The offline voice model failed its integrity check.')
      this.checked.set(file,stamp)
    }
    return path
  }
  async transcribe(samples:unknown,mode:unknown,rawLanguage:unknown,threads:unknown,preview=false,prompt=''){
    if(Object.prototype.toString.call(samples)!=='[object Int16Array]'||!ArrayBuffer.isView(samples)||samples.byteLength<3200||samples.byteLength>maxSamples*2)throw Error('Invalid microphone recording.')
    if(mode!=='small'&&mode!=='base')throw Error('Invalid recognition model.')
    if(typeof threads!=='number'||!Number.isInteger(threads)||threads<1||threads>8)throw Error('Invalid recognition thread count.')
    const lang=language(rawLanguage)
    if(this.task)throw Error('Speech recognition is busy.')
    const task=new AbortController()
    this.task=task
    this.partial=''
    const signal=AbortSignal.any([task.signal,AbortSignal.timeout(120000)])
    let dir:string|undefined
    try{
      const model=await this.model(mode==='small'?'ggml-small-q5_1.bin':'ggml-base-q5_1.bin',signal)
      dir=await mkdtemp(join(tmpdir(),'invoice-studio-voice-'))
      const target=join(dir,'result')
      const decoder=new StringDecoder('utf8')
      const faster=preview?['-nf','-ac',String(Math.min(1500,Math.max(224,Math.ceil(samples.byteLength/640)+80))),'-mc','0','-bs','1','-bo','1']:[]
      const context=prompt?['--prompt',prompt]:[]
      await processAudio(join(this.root,'whisper-cli.exe'),['-ng','-nt','-sns','-t',String(Math.min(threads,availableParallelism())),
        ...faster,...context,'-m',model,'-l',lang,'-f','-','-ojf','-of',target],wav(samples as Int16Array),signal,1024*1024,
        chunk=>{if(!signal.aborted)this.partial=(this.partial+decoder.write(chunk)).slice(0,1500)})
      const json=JSON.parse(await readFile(target+'.json','utf8')) as {result?:{language?:string};transcription?:{text:string;tokens?:{text:string;p:number}[]}[]}
      const segments=json.transcription??[]
      const text=segments.map(x=>x.text).join(' ').trim()
      const tokens=segments.flatMap(x=>x.tokens??[]).filter(t=>Number.isFinite(t.p)&&t.text.trim()&&!t.text.startsWith('[_'))
      const confidence=tokens.length?tokens.reduce((sum,t)=>sum+t.p,0)/tokens.length:0
      return {text:preview?provisional(text):text.slice(0,1500),language:json.result?.language??lang,confidence}
    }finally{
      try{if(dir)await rm(dir,{recursive:true,force:true})}finally{this.task=undefined;this.partial=''}
    }
  }
  async speak(message:unknown,rawLanguage:unknown,speed:unknown){
    const lang=language(rawLanguage)
    if(typeof message!=='string'||!message.trim()||message.length>600||lang==='auto'||typeof speed!=='number'||!(speed>=0.6&&speed<=1.5))throw Error('Invalid speech response.')
    const piper=join(this.root,'piper')
    const voice=lang==='ta'?'ta_IN-rasa_female-medium.onnx':'lj-med.onnx'
    try{
      const raw=await processAudio(join(piper,'piper.exe'),['--model',join(piper,voice),'--espeak_data',join(piper,'espeak-ng-data'),'--output_raw','--length_scale',String(1/speed)],
        Buffer.from(message.replace(/[\r\n]+/g,' ')+'\n','utf8'),AbortSignal.timeout(20000),4*1024*1024)
      if(raw.length>=2048&&raw.length%2===0)return waveFile(raw,22050)
    }catch{/* Keep local speech available if a neural asset is missing or fails. */}
    const audio=await processAudio(join(this.root,'espeak','espeak-ng.exe'),
      ['--path=.','--stdin','--stdout','-b','1','-v',lang==='ta'?'ta':'en-in','-s',String(Math.round(speed*165))],
      Buffer.from(message,'utf8'),AbortSignal.timeout(10000),4*1024*1024)
    if(audio.length<44||audio.toString('ascii',0,4)!=='RIFF'||audio.toString('ascii',36,40)!=='data')throw Error('Invalid synthesized audio.')
    audio.writeUInt32LE(audio.length-8,4)
    audio.writeUInt32LE(audio.length-44,40)
    return audio
  }
}

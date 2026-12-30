class VoiceCapture extends AudioWorkletProcessor {
  constructor(){
    super()
    this.frame=new Float32Array(1024)
    this.used=0
    this.clock=0
    this.sum=0
    this.count=0
  }
  process(inputs){
    const channel=inputs[0]?.[0]
    if(!channel)return true
    for(const value of channel){
      this.sum+=value
      this.count++
      this.clock+=16000
      if(this.clock<sampleRate)continue
      this.clock-=sampleRate
      this.frame[this.used++]=this.sum/this.count
      this.sum=0
      this.count=0
      if(this.used===this.frame.length){
        this.port.postMessage(this.frame,[this.frame.buffer])
        this.frame=new Float32Array(1024)
        this.used=0
      }
    }
    return true
  }
}
registerProcessor('invoice-voice',VoiceCapture)

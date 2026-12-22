// Speech-only low pass, then sample at 16 kHz. Maintains phase across 128-frame
// render quanta. One post = 40 ms of mono signed little-endian PCM.
class MicPCM extends AudioWorkletProcessor {
  constructor(){
    super()
    this.phase=0
    this.idx=0
    this.seen=0
    this.frame=new DataView(new ArrayBuffer(1280))
    const N=47,fc=Math.min(7000/sampleRate,0.44)
    this.ring=new Float32Array(N)
    this.coef=new Float32Array(N)
    let norm=0
    for(let i=0;i<N;i++){
      const x=i-(N-1)/2
      const v=(x?Math.sin(2*Math.PI*fc*x)/(Math.PI*x):2*fc)*(.54-.46*Math.cos(2*Math.PI*i/(N-1)))
      this.coef[i]=v
      norm+=v
    }
    for(let i=0;i<N;i++)this.coef[i]/=norm
  }
  process(inputs,outputs) {
    const input=inputs[0]||[]
    const n=outputs[0]?.[0]?.length||input[0]?.length||128
    const N=this.ring.length
    for(let i=0;i<n;i++){
      let mono=0
      for(let c=0;c<input.length;c++) mono+=input[c][i]
      this.ring[this.idx]=mono/(input.length||1)
      this.idx=(this.idx+1)%N
      this.phase+=16000
      if(this.phase<sampleRate)continue
      this.phase-=sampleRate
      let v=0
      for(let j=0,k=this.idx;j<N;j++,k=(k+1)%N) v+=this.coef[j]*this.ring[k]
      this.frame.setInt16(this.seen,Math.max(-32768,Math.min(32767,Math.round(v*32768))),true)
      this.seen+=2
      if(this.seen===1280) {
        const buffer=this.frame.buffer
        this.port.postMessage(buffer,[buffer])
        this.frame=new DataView(new ArrayBuffer(1280))
        this.seen=0
      }
    }
    // Leave our graph output silent. Anam returns the synchronized voice.
    return true
  }
}
registerProcessor('mic-pcm',MicPCM)

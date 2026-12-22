import {createClient,AnamEvent} from '@anam-ai/js-sdk'

// Keep a short lead and tail for consonants. Only the synchronized WebRTC return is audible.
export function speaker(input){
  let active=false,lead=[],tail=0,timer
  function end(){
    clearTimeout(timer)
    if(active)input.endSequence()
    active=false;tail=0;lead=[]
  }
  return {
    push(bytes){
      const data=new Uint8Array(bytes)
      const samples=new DataView(bytes)
      let sum=0
      for(let k=0;k+1<bytes.byteLength;k+=2)sum+=(samples.getInt16(k,true)/32768)**2
      const loud=sum>(data.length/2)*.004**2
      if(!loud&&!active){
        lead.push(data)
        if(lead.length>2)lead.shift()
        return
      }
      if(!active){
        active=true
        for(const chunk of lead)input.sendAudioChunk(chunk)
        lead=[]
      }
      input.sendAudioChunk(data)
      tail=loud?0:tail+data.length
      clearTimeout(timer)
      if(tail>=10240)end()
      else timer=setTimeout(end,380)
    },end
  }
}
export function createCall(id,video,hooks){
  let mic,ctx,processor,client,ws,voice,closed=false,live=false,words='',last=0
  const fail=msg=>{if(!closed)hooks.finish(msg||'Call interrupted. Check your connection and pilot access.')}
  function cue(text){
    words=(words+text).slice(-100)
    const tag=/thank|makes sense|glad|helpful|谢谢|明白/i.test(words)?'warm':
      /worr|concern|delay|fell|missed|down|担心/i.test(words)?'concerned':/[?？]/.test(words)?'curious':null
    if(!tag||Date.now()-last<2300)return
    try{client.sendDataMessage(JSON.stringify({message_type:'director_note_cue',cue:{tag},in_seconds:0}))}catch{}
    words='';last=Date.now()
  }
  async function avatar(token){
    hooks.status('Connecting Liv')
    client=createClient(token,{disableInputAudio:true,metrics:{disableClientMetrics:true}})
    client.addListener(AnamEvent.CONNECTION_CLOSED,()=>fail('The avatar connection ended.'))
    const ready=new Promise(resolve=>client.addListener(AnamEvent.SESSION_READY,resolve))
    await Promise.all([ready,client.streamToVideoElement(video.id)])
    if(closed){client.stopStreaming();return}
    video.muted=false
    video.play().catch(()=>{if(!closed)hooks.play()})
    voice=speaker(client.createAgentAudioInputStream({encoding:'pcm_s16le',sampleRate:16000,channels:1}))
    hooks.status('Connecting voice')
    ws.send('ready')
  }
  async function begin(){
    try{
      ctx=new AudioContext()
      await ctx.resume()
      await ctx.audioWorklet.addModule('/pcm.js')
      if(closed)return
      mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false})
      if(closed){mic.getTracks().forEach(t=>t.stop());return}
      mic.getAudioTracks()[0].onended=()=>fail('Microphone disconnected.')
      processor=new AudioWorkletNode(ctx,'mic-pcm')
      ctx.createMediaStreamSource(mic).connect(processor).connect(ctx.destination)
      processor.port.onmessage=({data})=>{
        if(live&&!closed&&ws.readyState===1&&ws.bufferedAmount<48000)ws.send(data)
      }
      const url=new URL('/api/live',location.href)
      url.protocol=location.protocol==='https:'?'wss:':'ws:'
      url.searchParams.set('case',id)
      ws=new WebSocket(url)
      ws.binaryType='arraybuffer'
      ws.onclose=()=>fail()
      ws.onerror=()=>fail()
      ws.onmessage=async({data})=>{
        if(closed)return
        try{
          if(data instanceof ArrayBuffer){voice.push(data);return}
          const e=JSON.parse(data)
          if(e.type==='avatar')await avatar(e.token)
          if(e.type==='live'){live=true;hooks.live(e.seconds)}
          if(e.type==='caption'){hooks.caption(e);if(e.who==='Liv')cue(e.text)}
          if(e.type==='error')fail(e.message)
          if(e.type==='end')hooks.finish()
        }catch{fail('Liv could not connect. Check avatar access and playback permissions.')}
      }
    }catch{fail('Microphone unavailable. Check browser permissions and try again.')}
  }
  function stop(){
    if(closed)return
    closed=true
    if(ws?.readyState===1)ws.send('end')
    ws?.close()
    mic?.getTracks().forEach(t=>t.stop())
    processor?.disconnect()
    ctx?.close().catch(()=>{})
    try{voice?.end()}catch{}
    try{Promise.resolve(client?.stopStreaming()).catch(()=>{})}catch{}
    video.srcObject=null
  }
  return {begin,stop,mute(){
    const t=mic.getAudioTracks()[0]
    t.enabled=!t.enabled
    return !t.enabled
  }}
}

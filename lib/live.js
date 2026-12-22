import WebSocket,{WebSocketServer} from 'ws'
import {Gate,settings,plan,requireAccess} from './config.js'
import {instructions} from './actor.js'
import {scenarios} from './scenarios.js'
import {database,finish,reserve,member,digest,validKey} from './db.js'
import {cookieKey,entitlement} from './service.js'

export async function avatar(fetcher=fetch){
  const r=await fetcher('https://api.anam.ai/v1/auth/session-token',{
    method:'POST',signal:AbortSignal.timeout(8000),redirect:'error',
    headers:{Authorization:'Bearer '+process.env.ANAM_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({expiresInSeconds:120,personaConfig:{
      avatarId:'071b0286-4cce-4808-bee2-e642f1062de3',avatarModel:'cara-4.1-express',
      enableAudioPassthrough:true,maxSessionLengthSeconds:plan.providerSeconds,
      directorNotes:{expressivity:0.58,
        customStylePrompt:'A concerned executive. Subtle changes to eyes, cheeks and brow follow emphasis. Relax when reassured. Small, purposeful head movements.',
        customIdlingStylePrompt:'Listen with steady eye contact, lips relaxed, occasional small nods and natural blinking.'}
    }})
  })
  requireAccess(r.ok,502,'The avatar could not start.')
  const {sessionToken}=await r.json()
  requireAccess(typeof sessionToken==='string'&&sessionToken,502,'The avatar is unavailable.')
  return sessionToken
}
function connect(user){
  return new WebSocket('wss://api.openai.com/v1/live/sessions',{
    headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'OpenAI-Safety-Identifier':digest(user.id)},
    handshakeTimeout:7000, maxPayload:1024*1024,perMessageDeflate:false
  })
}
export function sessionConfig(scenario){
  return {type:'session.start',event_id:'event_start',session:{
    model:'gpt-live-1.2',instructions:instructions(scenario),speech_eagerness:'low',
    audio:{format:{type:'audio/pcm',rate:16000},output:{voice:'marin'}}
  }}
}
export async function serve(ws,{db,cfg,key,scenario},provider={avatar,connect}){
  let upstream,run,user,closed=false,phase='admit',start,deadline,timer,burst=0,frames=0,clock
  const send=value=>{if(ws.readyState===1)ws.send(JSON.stringify(value))}
  function stop(state='ended',reason=''){
    if(closed)return
    closed=true
    clearTimeout(timer)
    clearTimeout(deadline)
    if(upstream){
      if(upstream.readyState===1)upstream.send('{"type":"session.close"}')
      upstream.close()
      const cutoff=setTimeout(()=>upstream.terminate(),1000)
      cutoff.unref()
    }
    if(reason)send({type:'error',message:reason})
    else send({type:'end'})
    ws.close()
    if(run)void finish(db,run.id,state).catch(()=>{})
  }
  const failed=()=>stop('failed','Connection lost. Check with your pilot host before trying again.')
  ws.on('error',failed)
  ws.on('close',()=>stop('disconnected'))
  ws.on('message',(data,binary)=>{
    if(closed)return
    try{
      if(!binary&&data.toString()==='end')return stop()
      if(!binary&&data.toString()==='ready'&&phase==='avatar'){
        phase='starting'
        upstream=provider.connect(user)
        upstream.on('error',failed)
        upstream.on('close',()=>{if(!closed)failed()})
        upstream.on('open',()=>{if(!closed)upstream.send(JSON.stringify(sessionConfig(scenario)))})
        upstream.on('message',payload=>{
          if(closed)return
          try{
            const e=JSON.parse(payload.toString())
            if(e.type==='session.started'&&phase==='starting'){
              phase='live'
              clock=start=performance.now()
              clearTimeout(timer)
              timer=setTimeout(()=>stop('complete'),plan.seconds*1000)
              send({type:'live',seconds:plan.seconds})
            }else if(e.type==='session.output_audio.delta'&&phase==='live'){
              if(ws.bufferedAmount>192000)return failed()
              ws.send(Buffer.from(e.delta,'base64'))
            }else if(['session.input_transcript.delta','session.output_transcript.delta'].includes(e.type)&&typeof e.delta==='string'){
              send({type:'caption',who:e.type.includes('input_')?'You':'Liv',text:e.delta.slice(0,1600)})
            }else if(e.type==='session.closed')stop('complete')
            else if(e.type==='error'||e.type==='session.error')failed()
          }catch{failed()}
        })
        return
      }
      if(!binary||phase!=='live'||data.length!==1280)return stop('invalid','Unexpected audio format.')
      const now=performance.now()
      if(now-start>=plan.seconds*1000)return stop('complete')
      burst=Math.max(0,burst-(now-clock)/40)+1
      clock=now
      if(++frames>25*plan.seconds||burst>20||upstream.bufferedAmount>128000)return stop('invalid','Audio stream too fast.')
      upstream.send(JSON.stringify({type:'session.input_audio.append',audio:data.toString('base64')}))
    }catch{failed()}
  })
  try{
    requireAccess(cfg.calls,503,'Live rehearsals are paused.')
    user=await member(db,key)
    const grant=await entitlement(db,user,cfg,false)
    requireAccess(grant,402,'A practice credit is required.')
    if(closed)return
    run=await reserve(db,key,scenario.id,cfg,grant.grant_key)
    if(closed){await finish(db,run.id,'disconnected');return}
    deadline=setTimeout(()=>stop('timeout'),plan.providerSeconds*1000)
    timer=setTimeout(()=>stop('timeout','Connection timed out.'),25000)
    const token=await provider.avatar()
    if(!closed){phase='avatar';send({type:'avatar',token,remaining:run.remaining})}
  }catch(e){stop('failed',e instanceof Gate?e.message:'Unable to start a call. Contact your host.')}
}

export function attach(server,config=settings,pool=database,provider){
  const hub=new WebSocketServer({noServer:true,maxPayload:2048,perMessageDeflate:false})
  server.on('upgrade',(req,socket,head)=>{
    const deny=()=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    const cfg=config(),key=cookieKey(req)
    if(!cfg.calls||!validKey(key)||req.headers.origin!==cfg.origin)return deny()
    let url
    try{url=new URL(req.url,'http://local')}catch{return deny()}
    const scenario=scenarios.find(s=>s.id===url.searchParams.get('case'))
    if(!scenario||url.pathname!=='/api/live')return deny()
    hub.handleUpgrade(req,socket,head,ws=>void serve(ws,{db:pool(),cfg,key,scenario},provider))
  })
  return server
}

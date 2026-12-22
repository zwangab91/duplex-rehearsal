import {test,before,after,beforeEach} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {once,EventEmitter} from 'node:events'
import {PGlite} from '@electric-sql/pglite'
import WebSocket from 'ws'
import Stripe from 'stripe'
import {settings,plan} from '../lib/config.js'
import {handle} from '../lib/service.js'
import {attach,avatar,serve,sessionConfig} from '../lib/live.js'
import {period,webhook,syncBilling,redirect} from '../lib/billing.js'
import {one,invite,claim,member,reserve,balance,finish} from '../lib/db.js'
import {scenarios} from '../lib/scenarios.js'

const pg=new PGlite()
let last=Promise.resolve()
// One embedded PostgreSQL connection. Lease it to a single transaction at a time.
const db={query:pg.query.bind(pg),async connect(){
  let release
  const ready=last
  last=new Promise(ok=>release=ok)
  await ready
  return {query:db.query,release}
}}
const cfg={calls:true,cap:5000,ready:true,billing:false,test:false,origin:'https://pilot.example'}
const schema=await readFile(new URL('../lib/schema.sql',import.meta.url),'utf8')
before(()=>pg.exec(schema))
beforeEach(async()=>{
  await pg.exec('TRUNCATE rehearsal.runs,rehearsal.grants,rehearsal.budgets,rehearsal.members,rehearsal.events')
  await db.query("INSERT INTO rehearsal.budgets (month,ceiling,enabled) VALUES(to_char(now() AT TIME ZONE 'UTC','YYYY-MM'),5000,true)")
})
after(()=>pg.close())
async function pilot(credits=3){
  const {id,code}=await invite(db)
  const key=await claim(db,code)
  await db.query("INSERT INTO rehearsal.grants VALUES($1,'free','pilot',now()+interval '2 days',$2,0,true)",[id,credits])
  return {id,key,code}
}
async function server(t,config=cfg,provider){
  const srv=attach(createServer((req,res)=>handle(req,res,config,()=>db)),()=>config,()=>db,provider)
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>srv.close())
  return 'http://127.0.0.1:'+srv.address().port
}
test('unconfigured, preview, zero, missing permissions and fractional caps fail closed',()=>{
  const env={APP_ORIGIN:'https://example.org',DATABASE_URL:'db',OPENAI_API_KEY:'k',ANAM_API_KEY:'key',LIVE_CALLS_ENABLED:'true',PROVIDER_LIMITS_VERIFIED:'true',MAX_MONTH_CENTS:'5000'}
  assert.equal(settings(env).calls,true)
  for(const changes of [{PROVIDER_LIMITS_VERIFIED:'false'},{ANAM_API_KEY:''},{OPENAI_API_KEY:''},{LIVE_CALLS_ENABLED:'false'},{MAX_MONTH_CENTS:'0'},{MAX_MONTH_CENTS:'.7'},{VERCEL:'1',VERCEL_ENV:'preview'}])
    assert.equal(settings({...env,...changes}).calls,false)
  assert.equal(settings({}).billing,false)
})
test('one-use, expiring invitations, single browser sessions and revocation',async()=>{
  const {id,code,key}=await pilot()
  assert.equal((await member(db,key)).id,id)
  await assert.rejects(claim(db,code),{status:403})
  const reissued=await invite(db,id)
  await assert.rejects(member(db,key),{status:401})
  await db.query("UPDATE rehearsal.members SET invite_expires=now()-interval '5 minutes'")
  await assert.rejects(claim(db,reissued.code),{status:403})
  const next=await claim(db,(await invite(db,id)).code)
  await db.query('UPDATE rehearsal.members SET disabled=true')
  await assert.rejects(member(db,next),{status:401})
})
test('HTTP invitation and session cookie, no cross-site changes or unauthenticated checkout',async t=>{
  const url=(await server(t))+'/api/studio?op='
  const {code}=await invite(db)
  const post=(op,origin,cookie='')=>fetch(url+op,{method:'POST',headers:{origin,cookie,'Content-Type':'application/json'},body:JSON.stringify({code})})
  assert.equal((await post('claim','https://wrong.test')).status,403)
  assert.equal((await post('checkout',cfg.origin)).status,401)
  const result=await post('claim',cfg.origin)
  const cookie=result.headers.get('set-cookie')
  assert.equal(result.status,200)
  assert.match(cookie,/__Host-duplex=.*Secure; HttpOnly/)
  const get=async()=>await (await fetch(url+'state',{headers:{cookie}})).json()
  assert.equal((await get()).signedIn,true)
  assert.equal((await post('claim',cfg.origin)).status,403)
  assert.equal((await post('logout',cfg.origin,cookie)).status,200)
  assert.equal((await get()).signedIn,false)
})
test('two members contend for the final reservation, no overshoot or refund on disconnect',async()=>{
  const a=await pilot(),b=await pilot()
  await db.query('UPDATE rehearsal.budgets SET spent=4940')
  const outcomes=await Promise.allSettled([a,b].map(u=>reserve(db,u.key,'quality',cfg,'free')))
  assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1)
  assert.equal(outcomes[1].reason.status,429)
  await finish(db,outcomes[0].value.id,'disconnected')
  const {spent}=await one(db,'SELECT spent FROM rehearsal.budgets')
  assert.equal(spent,5000)
  assert.equal((await balance(db,b.id,false)).used,0)
  await assert.rejects(reserve(db,b.key,'quality',cfg,'free'),{status:429})
})
test('monthly database ceiling, deployment ceiling, paused or absent month and exhausted credit',async()=>{
  const a=await pilot(1)
  const start=(conf=cfg)=>reserve(db,a.key,'quality',conf,'free')
  await assert.rejects(start({...cfg,cap:59}),{status:429})
  await db.query('UPDATE rehearsal.budgets SET enabled=false')
  await assert.rejects(start(),{status:429})
  await db.query('UPDATE rehearsal.budgets SET enabled=true,ceiling=59')
  await assert.rejects(start(),{status:429})
  await db.query('UPDATE rehearsal.budgets SET ceiling=60')
  assert.equal((await start()).remaining,0)
  await assert.rejects(start(),{status:402})
  assert.equal((await one(db,'SELECT spent FROM rehearsal.budgets')).spent,60)
  await db.query("UPDATE rehearsal.budgets SET enabled=false")
})
test('one active slot per invite and two total, abandoned reconnect cannot re-spend',async()=>{
  const [a,b,c]=[await pilot(),await pilot(),await pilot()]
  const run=u=>reserve(db,u.key,'delay',cfg,'free')
  await run(a)
  await assert.rejects(run(a),{status:409})
  await run(b)
  await assert.rejects(run(c),{status:429})
  assert.equal((await one(db,'SELECT spent FROM rehearsal.budgets')).spent,2*plan.reserve)
})
test('provider configuration bounds time, model, format and external audio',async()=>{
  let sent
  assert.equal(await avatar(async(url,init)=>{
    assert.equal(url,'https://api.anam.ai/v1/auth/session-token')
    sent=JSON.parse(init.body)
    return Response.json({sessionToken:'ephemeral'})
  }),'ephemeral')
  assert.equal(sent.expiresInSeconds,120)
  assert.equal(sent.personaConfig.maxSessionLengthSeconds,150)
  assert.equal(sent.personaConfig.enableAudioPassthrough,true)
  const {session}=sessionConfig(scenarios[0])
  assert.equal(session.model,'gpt-live-1.2')
  assert.equal(session.audio.format.rate,16000)
  assert.equal(session.delegation,undefined)
  assert.ok(plan.reserve>=plan.providerSeconds/60*(16+7))
})
test('WebSocket transport gates paid endpoints, bridges only PCM and tears down on invalid control',async t=>{
  const {key}=await pilot()
  const upstream=new EventEmitter(),sent=[]
  let issued=0
  Object.assign(upstream,{send:s=>sent.push(JSON.parse(s)),close:()=>{upstream.readyState=3},terminate:()=>{},readyState:1})
  const url=(await server(t,cfg,{avatar:async()=>{issued++;return 'short'},connect:()=>{setImmediate(()=>upstream.emit('open'));return upstream}})).replace('http','ws')+'/api/live?case=quality'
  const open=(k,origin=cfg.origin)=>new WebSocket(url,{origin,headers:{cookie:'__Host-duplex='+k}})
  const rejected=open(key,'https://wrong.test')
  assert.match((await once(rejected,'error'))[0].message,/403/)
  const bad=open('x'.repeat(43))
  assert.equal(JSON.parse((await once(bad,'message'))[0]).type,'error')
  assert.equal(issued,0)
  const socket=open(key)
  const next=async()=>JSON.parse((await once(socket,'message'))[0])
  assert.equal((await next()).type,'avatar')
  assert.equal(issued,1)
  const wait=once(upstream,'open')
  socket.send('ready')
  await wait
  assert.equal(sent[0].type,'session.start')
  const started=next()
  upstream.emit('message','{"type":"session.started"}')
  assert.equal((await started).seconds,120)
  socket.send(Buffer.alloc(1280))
  socket.send('{"type":"session.update"}')
  assert.equal((await next()).type,'error')
  assert.deepEqual(sent.map(s=>s.type),['session.start','session.input_audio.append','session.close'])
})
const paid={...cfg,billing:true,price:'price_test'}
function subscription(){
  const now=Math.floor(Date.now()/1000)
  return {id:'sub_0',status:'active',latest_invoice:{status:'paid',amount_paid:14900,currency:'usd'},
    items:{data:[{quantity:1,current_period_start:now-1000,current_period_end:now+90000,
      price:{id:paid.price,livemode:true,currency:'usd',unit_amount:14900,recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}}]}}
}
test('signed webhook, redelivery, revoked access, paid period does not refill on resync',async()=>{
  const {id}=await invite(db)
  const sub=subscription()
  const stripe=new Stripe('sk_test_mock')
  stripe.subscriptions.list=async()=>({data:[sub]})
  await db.query("UPDATE rehearsal.members SET stripe_customer='live:cus_0'")
  process.env.STRIPE_WEBHOOK_SECRET='mock_webhook_only'
  const raw=JSON.stringify({id:'evt_0',livemode:true,type:'invoice.paid',data:{object:{customer:'cus_0'}}})
  const sig=stripe.webhooks.generateTestHeaderString({payload:raw,secret:process.env.STRIPE_WEBHOOK_SECRET})
  await assert.rejects(webhook(db,paid,raw+' ',sig,stripe),{status:400})
  await webhook(db,paid,raw,sig,stripe)
  assert.equal((await balance(db,id,true)).credits,plan.credits)
  await db.query('UPDATE rehearsal.grants SET used=2')
  await webhook(db,paid,raw,sig,stripe)
  await syncBilling(db,id,paid,stripe)
  assert.equal((await balance(db,id,true)).used,2)
  sub.status='past_due'
  await syncBilling(db,id,paid,stripe)
  assert.equal(await balance(db,id,true),undefined)
})
test('free or mismatched invoice denied, sandbox payments never mint credits',async()=>{
  const {id}=await invite(db)
  const sub=subscription()
  sub.latest_invoice.amount_paid=0
  assert.equal(period(sub,paid),null)
  sub.latest_invoice.amount_paid=14900
  sub.items.data[0].price.livemode=false
  assert.equal(period(sub,paid),null)
  await db.query("UPDATE rehearsal.members SET stripe_customer='test:cus_0'")
  await syncBilling(db,id,{...paid,test:true},{subscriptions:{list:async()=>({data:[sub]})}})
  assert.equal(await balance(db,id,true),undefined)
  await assert.rejects(redirect(db,id,{...paid,calls:false},'checkout',{}),{status:409})
})

test('missing budget or no credit prevents token issuance, including after retries',async()=>{
  const {key}=await pilot()
  await db.query('DELETE FROM rehearsal.budgets')
  let issued=0
  const attempt=async()=>{
    const socket=Object.assign(new EventEmitter(),{readyState:1,close(){},send(){}})
    await serve(socket,{db,cfg,key,scenario:scenarios[0]},{
      avatar:async()=>{issued++;return 'mock'},
      connect(){throw Error('unexpected vendor connection')}
    })
  }
  await attempt()
  await db.query('UPDATE rehearsal.grants SET used=credits')
  await attempt()
  assert.equal(issued,0)
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM rehearsal.runs')).n,0)
})

test('uncertain token issuance keeps exactly one debit and rejects a repeat',async()=>{
  const {id,key}=await pilot()
  let issued=0
  for(let i=0;i<2;i++){
    const socket=Object.assign(new EventEmitter(),{readyState:1,close(){},send(){}})
    await serve(socket,{db,cfg,key,scenario:scenarios[0]},{
      avatar:async()=>{issued++;throw Error('upstream unavailable')}
    })
  }
  assert.equal(issued,1)
  assert.equal((await balance(db,id,false)).used,1)
  assert.equal((await one(db,'SELECT spent FROM rehearsal.budgets')).spent,plan.reserve)
})

test('real checkout requires the operator-selected buyer and a full unused block of budget',async()=>{
  const {id}=await invite(db)
  await assert.rejects(redirect(db,id,paid,'checkout',{}),{status:409})
  await db.query('UPDATE rehearsal.budgets SET spent=1500')
  await assert.rejects(redirect(db,id,{...paid,paidMember:id},'checkout',{}),{status:409})
})

test('disabled deployments always reject upgraded sockets before requesting a database',async t=>{
  const url=(await server(t,{...cfg,calls:false})).replace('http','ws')+'/api/live?case=quality'
  const rejected=new WebSocket(url,{origin:cfg.origin,headers:{cookie:'__Host-duplex='+'a'.repeat(43)}})
  assert.match((await once(rejected,'error'))[0].message,/403/)
})

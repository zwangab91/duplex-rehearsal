import {settings,Gate,requireAccess,plan} from './config.js'
import {member,claim,digest,one,database,balance,validKey} from './db.js'
import {syncBilling,stripeClient,redirect,webhook} from './billing.js'

export function cookieKey(req){
  return (req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith('__Host-duplex='))?.slice('__Host-duplex='.length)
}
function cookie(value){
  return '__Host-duplex='+value+'; Path=/; SameSite=Lax; Secure; HttpOnly; Max-Age='+(value?2592000:0)
}
async function read(req,limit){
  const chunks=[]
  let total=0
  for await(const bytes of req){
    total+=bytes.length
    requireAccess(total<=limit,413,'Request too large.')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}
export async function entitlement(db,user,cfg,refresh){
  const paid=cfg.billing&&!cfg.test
  let grant=await balance(db,user.id,paid)
  if(paid&&user.stripe_customer&&(refresh||!grant||grant.kind==='subscription'||grant.used===grant.credits)){
    await syncBilling(db,user.id,cfg,stripeClient())
    grant=await balance(db,user.id,paid)
  }
  return grant
}
export async function handle(req,res,cfg=settings(),pool=database){
  res.setHeader('Content-Type','application/json')
  res.setHeader('Cache-Control','private, no-store')
  const json=(data,status=200)=>{res.statusCode=status;res.end(JSON.stringify(data))}
  try{
    const op=new URL(req.url,'http://local').searchParams.get('op')
    const key=cookieKey(req)
    const state=op==='state'
    requireAccess(state?req.method==='GET':req.method==='POST',405,'Method unavailable.')
    if(!state&&op!=='webhook'){
      requireAccess(cfg.ready,503,'This pilot is not configured.')
      requireAccess(cfg.origin&&req.headers.origin===cfg.origin,403,'Use the official invitation link.')
      requireAccess(req.headers['content-type']==='application/json',415,'Send JSON.')
    }
    if(op==='logout'){
      if(cfg.ready&&validKey(key))await pool().query('UPDATE rehearsal.members SET session_hash=NULL WHERE session_hash=$1',[digest(key)])
      res.setHeader('Set-Cookie',cookie(''))
      return json({ok:true})
    }
    const visitor={signedIn:false,configured:cfg.ready}
    if(state&&(!cfg.ready||!validKey(key)))return json(visitor)
    requireAccess(cfg.ready,503,'The host is setting up this pilot. Please try again later.')
    const db=pool()
    if(op==='webhook'){
      requireAccess(cfg.billing,503,'Billing is paused.')
      await webhook(db,cfg,await read(req,256000),req.headers['stripe-signature'])
      return json({received:true})
    }
    if(op==='claim'){
      let data
      try{data=JSON.parse((await read(req,512)).toString())}catch{throw new Gate(400,'Check your invitation code.')}
      res.setHeader('Set-Cookie',cookie(await claim(db,data?.code)))
      return json({ok:true})
    }
    let user
    try{user=await member(db,key)}catch(e){if(state&&e.status===401)return json(visitor);throw e}
    if(state){
      const grant=await balance(db,user.id,cfg.billing&&!cfg.test)
      const slot=cfg.calls&&await one(db,`SELECT 1 FROM rehearsal.budgets WHERE enabled
        AND month=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM') AND spent+$1<=least(ceiling,$2)`,[plan.reserve,cfg.cap])
      const customer=!!user.stripe_customer?.startsWith(cfg.test?'test:':'live:')
      return json({signedIn:true,configured:true,live:!!slot,remaining:grant?grant.credits-grant.used:0,
        expires:grant?.expires,kind:grant?.kind,seconds:plan.seconds,plan:{cents:plan.cents,credits:plan.credits},
        checkout:!!(cfg.billing&&(cfg.test||(slot&&cfg.paidMember===user.id))&&grant?.kind!=='subscription'),
        billing:cfg.billing&&customer,test:cfg.test})
    }
    requireAccess(cfg.billing,503,'Billing is paused.')
    if(op==='sync'){
      await entitlement(db,user,cfg,true)
      return json({ok:true})
    }
    requireAccess(op==='checkout'||op==='portal',404,'Unknown operation.')
    return json({url:await redirect(db,user.id,cfg,op)})
  }catch(e){
    if(e instanceof Gate)return json({error:e.message},e.status)
    return json({error:'The service is unavailable. Please retry later.'},503)
  }
}

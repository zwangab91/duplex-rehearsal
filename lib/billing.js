import Stripe from 'stripe'
import {one,transaction} from './db.js'
import {plan,requireAccess} from './config.js'

export function stripeClient(){
  return new Stripe(process.env.STRIPE_SECRET_KEY,{maxNetworkRetries:1,timeout:5500})
}
const matches=(p,cfg)=>p?.id===cfg.price&&p.unit_amount===plan.cents&&p.currency==='usd'&&
  p.recurring?.interval==='month'&&p.recurring.interval_count===1&&p.recurring.usage_type==='licensed'&&
  p.livemode===!cfg.test
const verified=(customer,cfg)=>customer&&customer.startsWith(cfg.test?'test:':'live:')?customer.slice(5):null

export function period(sub,cfg,now=Date.now()/1000){
  const items=sub?.items?.data||[], i=items[0]
  const invoice=sub?.latest_invoice
  if(sub?.status!=='active'||sub.pause_collection||items.length!==1||!matches(i.price,cfg)||i.quantity!==1||
    invoice?.status!=='paid'||!(invoice.amount_paid>=plan.cents)||invoice.currency!=='usd')return null
  const start=i.current_period_start??sub.current_period_start
  const end=i.current_period_end??sub.current_period_end
  if(!(start<=now && end>now))return null
  return {key:sub.id+'-'+start,end}
}
// Re-fetch authoritative state inside a member lock. Event delivery order is immaterial.
export async function syncBilling(db,id,cfg,stripe,eventId){
  return transaction(db,async c=>{
    const rec=await one(c,'SELECT stripe_customer FROM rehearsal.members WHERE id=$1 FOR UPDATE',[id])
    const customer=verified(rec?.stripe_customer,cfg)
    if(!customer)return false
    if(eventId){
      const fresh=await one(c,'INSERT INTO rehearsal.events(event_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING event_id',[eventId])
      if(!fresh)return false
    }
    const {data}=await stripe.subscriptions.list({customer,status:'active',limit:2,expand:['data.latest_invoice']})
    const paid=data.length===1&&period(data[0],cfg)
    await c.query("UPDATE rehearsal.grants SET active=false WHERE member_id=$1 AND kind='subscription' AND active",[id])
    if(paid&&!cfg.test){
      await c.query(`INSERT INTO rehearsal.grants(member_id,grant_key,kind,expires,credits)
        VALUES($1,$2,'subscription',to_timestamp($3),$4)
        ON CONFLICT(member_id,grant_key) DO UPDATE SET active=true,expires=excluded.expires`,
        [id,paid.key,paid.end,plan.credits])
    }
    return !!paid
  })
}

export async function webhook(db,cfg,raw,signature,stripe=stripeClient()){
  let event
  try{event=stripe.webhooks.constructEvent(raw,signature,process.env.STRIPE_WEBHOOK_SECRET)}
  catch{requireAccess(false,400,'Invalid signature.')}
  requireAccess(event.livemode===!cfg.test,400,'Wrong Stripe mode.')
  if(!/^(customer\.subscription\.|invoice\.|checkout\.session\.completed)/.test(event.type))return
  const customer=event.data.object.customer
  if(typeof customer!=='string')return
  const rec=await one(db,'SELECT id FROM rehearsal.members WHERE stripe_customer=$1',[(cfg.test?'test:':'live:')+customer])
  if(rec)await syncBilling(db,rec.id,cfg,stripe,event.id)
}

export async function redirect(db,id,cfg,op,stripe=stripeClient()){
  const back=cfg.origin+'/'
  return transaction(db,async c=>{
    const row=await one(c,'SELECT stripe_customer FROM rehearsal.members WHERE id=$1 AND NOT disabled FOR UPDATE',[id])
    requireAccess(row,401,'Invitation required.')
    let customer=verified(row.stripe_customer,cfg)
    if(op==='portal'){
      requireAccess(customer,403,'No subscription account yet.')
      return (await stripe.billingPortal.sessions.create({customer,return_url:back})).url
    }
    if(!cfg.test){
      const budget=await one(c,`SELECT 1 FROM rehearsal.budgets WHERE enabled AND
        month=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM') AND least(ceiling,$1)-spent>=$2`,
        [cfg.cap,plan.credits*plan.reserve])
      requireAccess(budget&&cfg.calls&&cfg.paidMember===id,409,'Paid signups paused until there is enough call capacity.')
    }
    const price=await stripe.prices.retrieve(cfg.price)
    requireAccess(price.active&&matches(price,cfg),503,'Plan price is unavailable.')
    if(!customer){
      requireAccess(!cfg.test||!row.stripe_customer,409,'Switch to your original billing environment.')
      customer=(await stripe.customers.create({metadata:{member_id:id}},{idempotencyKey:'member-'+id})).id
      await c.query('UPDATE rehearsal.members SET stripe_customer=$2 WHERE id=$1',[id,(cfg.test?'test:':'live:')+customer])
    }
    const subscriptions=await stripe.subscriptions.list({customer,status:'all',limit:10})
    requireAccess(!subscriptions.data.some(s=>!['canceled','incomplete_expired'].includes(s.status)),409,'Manage the existing subscription in Billing.')
    const existing=await stripe.checkout.sessions.list({customer,status:'open',limit:1})
    if(existing.data[0])return existing.data[0].url
    const session=await stripe.checkout.sessions.create({
      mode:'subscription',customer,client_reference_id:id,line_items:[{price:cfg.price,quantity:1}],
      success_url:back+'?billing=success',cancel_url:back+'?billing=cancel'
    },{idempotencyKey:'subscribe-'+id+'-'+Math.floor(Date.now()/120000)})
    return session.url
  })
}

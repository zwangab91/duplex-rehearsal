import pg from 'pg'
import {randomBytes,createHash,randomUUID} from 'node:crypto'
import {plan,requireAccess} from './config.js'

let pool
export const opaque = ()=>randomBytes(32).toString('base64url')
export const digest = s=>createHash('sha256').update(s).digest('hex')
export const validKey = v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)
export function database(){
  if(!process.env.DATABASE_URL)throw new Error('Database is not configured')
  return pool??=new pg.Pool({connectionString:process.env.DATABASE_URL,max:3,
    connectionTimeoutMillis:5000, idleTimeoutMillis:8000,allowExitOnIdle:true})
}
export async function transaction(db,fn){
  const client=await db.connect()
  try{
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='5s'")
    const result=await fn(client)
    await client.query('COMMIT')
    return result
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e}
  finally{client.release()}
}
export async function one(db,sql,args=[]){
  return (await db.query(sql,args)).rows[0]
}
export async function invite(db,existing){
  const id=existing||randomUUID(),code=opaque()
  const row=await one(db,existing?
    "UPDATE rehearsal.members SET invite_hash=$2,invite_expires=now()+interval '48 hours',session_hash=NULL WHERE id=$1 AND NOT disabled RETURNING id":
    "INSERT INTO rehearsal.members(id,invite_hash,invite_expires) VALUES ($1,$2,now()+interval '48 hours') RETURNING id",
    [id,digest(code)])
  requireAccess(row,404,'Unknown or disabled member.')
  return {id,code}
}
export async function claim(db,code){
  const message='This invite is invalid, expired or already used. Ask the host for a fresh link.'
  requireAccess(validKey(code),403,message)
  const session=opaque()
  const result=await one(db,`UPDATE rehearsal.members SET invite_hash=NULL,invite_expires=NULL,
    session_hash=$2,session_expires=now()+interval '30 days'
    WHERE invite_hash=$1 AND invite_expires>now() AND NOT disabled RETURNING id`,[digest(code),digest(session)])
  requireAccess(result,403,message)
  return session
}
export async function member(db,key,lock=false){
  const msg='Sign in with a current invitation.'
  requireAccess(validKey(key),401,msg)
  const rec=await one(db,`SELECT id,stripe_customer FROM rehearsal.members
    WHERE session_hash=$1 AND session_expires>now() AND NOT disabled`+(lock?' FOR UPDATE':''),[digest(key)])
  requireAccess(rec,401,msg)
  return rec
}
export async function balance(db,id,paid){
  return one(db,`SELECT grant_key,kind,expires,credits,used FROM rehearsal.grants
    WHERE member_id=$1 AND active AND expires>now() AND (kind='pilot' OR $2)
    ORDER BY (used<credits) DESC,expires LIMIT 1`,[id,paid])
}
// Keep the full reservation, including failed, abandoned and uncertain starts.
// No browser-supplied duration or close event can recover a budget reservation.
export async function reserve(db,key,scenario,config,expectedGrant){
  requireAccess(config.calls,503,'Live calls are paused.')
  return transaction(db,async c=>{
    const user=await member(c,key,true)
    const grant=await balance(c,user.id,config.billing&&!config.test)
    requireAccess(grant&&grant.grant_key===expectedGrant&&grant.used<grant.credits,402,'No rehearsal credits remaining.')
    const budget=await one(c,`SELECT month FROM rehearsal.budgets
      WHERE month=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM') AND enabled FOR UPDATE`)
    requireAccess(budget,429,'The pilot budget is closed for this month.')
    const load=await one(c,`SELECT count(*)::int AS n,bool_or(member_id=$1) AS mine
      FROM rehearsal.runs WHERE lease_until>clock_timestamp()`,[user.id])
    requireAccess(!load.mine,409,'One rehearsal at a time. Wait for your existing slot to finish.')
    requireAccess(load.n<plan.parallel,429,'Both rehearsal rooms are occupied. Try again shortly.')
    const debit=await one(c,`UPDATE rehearsal.budgets SET spent=spent+$2
      WHERE month=$1 AND enabled AND spent+$2<=least(ceiling,$3)
      AND month=to_char((clock_timestamp()+interval '5 minutes') AT TIME ZONE 'UTC','YYYY-MM')
      RETURNING spent`,[budget.month,plan.reserve,config.cap])
    requireAccess(debit,429,'Monthly service cap reached or billing month is closing. No credit used.')
    const stamp=await one(c,`UPDATE rehearsal.grants SET used=used+1
      WHERE member_id=$1 AND grant_key=$2 AND active AND used<credits AND expires>clock_timestamp()
      RETURNING used`,[user.id,grant.grant_key])
    requireAccess(stamp,403,'Your practice period ended.')
    const id=randomUUID()
    await c.query(`INSERT INTO rehearsal.runs(id,member_id,grant_key,scenario,month,cost,lease_until)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '180 seconds')`,
      [id,user.id,grant.grant_key,scenario,budget.month,plan.reserve])
    return {id,remaining:grant.credits-stamp.used}
  })
}
export async function finish(db,id,state){
  await db.query('UPDATE rehearsal.runs SET state=$2,finished_at=now() WHERE id=$1 AND finished_at IS NULL',[id,state])
}

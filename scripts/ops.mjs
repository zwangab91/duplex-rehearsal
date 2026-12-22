import {database,one} from '../lib/db.js'
import {randomUUID} from 'node:crypto'
const [op,id,n,period]=process.argv.slice(2)
const db=database()
const integer=(s,max)=>/^\d+$/.test(s)&&Number(s)<=max
try{
  let row
  if(op==='budget' && /^\d{4}-(0[1-9]|1[012])$/.test(id)&&integer(n,100000000)){
    row=await one(db,`INSERT INTO rehearsal.budgets(month,ceiling,enabled) VALUES($1,$2,$2::int>0)
      ON CONFLICT(month) DO UPDATE SET ceiling=greatest(rehearsal.budgets.spent,$2),
      enabled=($2::int>rehearsal.budgets.spent) RETURNING *`,[id,n])
  }else if(op==='pilot' && integer(n,1000)&&+n>0&&integer(period,365)&&+period>0){
    row=await one(db,`INSERT INTO rehearsal.grants(member_id,grant_key,kind,expires,credits)
      SELECT id,$2,'pilot',now()+$4::int * interval '1 day',$3 FROM rehearsal.members
      WHERE id=$1 AND NOT disabled RETURNING member_id,kind,credits,expires`,[id,randomUUID(),n,period])
  }else if(op==='revoke'){
    row=await one(db,`UPDATE rehearsal.members SET disabled=true,invite_hash=NULL,session_hash=NULL
      WHERE id=$1 RETURNING id,disabled`,[id])
  }else if(op==='status'){
    row=(await db.query('SELECT * FROM rehearsal.budgets ORDER BY month DESC LIMIT 6')).rows
  }else throw new Error('Use budget YYYY-MM cents | status | pilot member-id starts days | revoke member-id')
  if(!row)throw new Error('No such member')
  console.table(row)
}finally{await db.end()}

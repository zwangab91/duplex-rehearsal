import {database,invite} from '../lib/db.js'
const origin=new URL(process.env.APP_ORIGIN)
if(origin.protocol!=='https:'&&origin.hostname!=='127.0.0.1')throw Error('Set APP_ORIGIN to the HTTPS deployment.')
const db=database()
const {id,code}=await invite(db,process.argv[2])
await db.end()
console.log('Member',id,'\nPrivate one-use link, valid for 48 hours. Share only with its intended recipient.\n'+origin.origin+'/#invite='+code)

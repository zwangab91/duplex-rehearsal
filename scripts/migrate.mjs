import {readFile} from 'node:fs/promises'
import {database} from '../lib/db.js'
const db=database()
await db.query(await readFile(new URL('../lib/schema.sql',import.meta.url),'utf8'))
await db.end()
console.log('Schema ready. No budget or invite was created.')

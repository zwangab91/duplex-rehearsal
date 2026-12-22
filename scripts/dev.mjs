import './build.mjs'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {handle} from '../lib/service.js'
import {attach} from '../lib/live.js'
const port=Number(process.env.PORT||4151)
process.env.APP_ORIGIN='http://127.0.0.1:'+port
const types={html:'text/html',css:'text/css',js:'application/javascript',woff2:'font/woff2',svg:'image/svg+xml'}
const server=attach(createServer(async(req,res)=>{
  const pathname=new URL(req.url,process.env.APP_ORIGIN).pathname
  if(pathname==='/api/studio')return handle(req,res)
  const name=pathname==='/'?'index.html':pathname.slice(1)
  if(/^[a-z0-9_.-]+$/i.test(name)&&!name.startsWith('.')){
    try{
      const input=await readFile('dist/'+name)
      res.setHeader('Content-Type',types[name.split('.').pop()]||'text/plain')
      return res.end(input)
    }catch{}
  }
  res.writeHead(404).end()
}))
server.listen(port,'127.0.0.1',()=>console.log(process.env.APP_ORIGIN))

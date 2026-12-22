import http from 'node:http'
import {attach} from '../lib/live.js'
export default attach(http.createServer((_,res)=>{res.writeHead(426);res.end('WebSocket required.')}))

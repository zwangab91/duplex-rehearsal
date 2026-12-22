import http from 'node:http'
import {handle} from '../lib/service.js'
export default http.createServer((req,res)=>void handle(req,res))

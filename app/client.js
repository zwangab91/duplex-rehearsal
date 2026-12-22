import {scenarios} from '../lib/scenarios.js'
const $=id=>document.getElementById(id)
const form=$('signin'),modal=$('modal'),content=$('content')
const invite=new URLSearchParams(location.hash.slice(1)).get('invite')
const billing=new URLSearchParams(location.search).get('billing')
if(location.hash||location.search)history.replaceState({},'',location.pathname)
if(invite)$('code').value=invite
let state={},selected=scenarios[0],running=false,session,timer,currentAttempt
const msg=(t='')=>{$('notice').textContent=t}
function show(id,on=true){$(id).hidden=!on}
function node(tag,txt,cls){
  const el=document.createElement(tag)
  if(txt)el.textContent=txt
  if(cls)el.className=cls
  return el
}
function action(label,fn,cls='primary'){
  const el=node('button',label,cls)
  el.onclick=fn
  content.append(el)
}
function dialog(title,...lines){
  $('dialogTitle').textContent=title
  content.replaceChildren(...lines.map(t=>node('p',t)))
  if(!modal.open)modal.showModal()
}
modal.querySelector('.close').onclick=()=>modal.close()
modal.onclick=e=>{if(e.target===modal&&e.offsetX<0)modal.close()}
$('guide').onclick=()=>dialog('How it works',
  '1. Open a private invite and pick a fictional client brief.',
  '2. Practice aloud on your own, or use one credit for up to two minutes with Liv, an AI client powered by GPT-Live-1.2 and Anam.',
  '3. Review the conversation against a short checklist. Try a different approach next time.')
$('privacy').onclick=()=>dialog('Privacy & data',
  'Use fictional details only. Keep customer names and confidential information out of your rehearsal.',
  'A live call sends microphone audio through our server to OpenAI. Anam receives the AI’s voice to animate Liv. Providers may retain data under their own policies. Camera and screen sharing are off.',
  'We store your invitation status, an account identifier, billing references, scenario, timing, costs and credit usage. We do not save recordings or transcripts. Captions stay in this tab. Solo practice uses no microphone.',
  'A secure cookie keeps this browser signed in for 30 days. Ask your host for a fresh invitation if you sign out or change browsers.')
function brief(s){
  const div=node('div')
  for(const [label,t] of [['The client',s.role+' at '+s.company],['The situation',s.facts],['Your goal',s.goal]])div.append(node('h3',label),node('p',t))
  return div
}
$('preview').onclick=()=>{
  const s=scenarios[0]
  dialog(s.title,'“'+s.quote+'”')
  content.append(brief(s))
  action('See a possible opening',()=>{
    dialog('An opening to try','“You’re right to ask. We spent the same amount and closed eight fewer deals. I’d like to compare conversion by channel and follow-up time before we move budget. Can I bring that breakdown to you on Thursday?”',
      'Try saying it in your own words. What would you say if Liv pushed back on waiting until Thursday?')
    action('Back to the brief',$('preview').onclick)
  })
}
async function api(op,body={}){
  const options=op==='state'?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}
  const r=await fetch('/api/studio?op='+op,{...options,cache:'no-store',signal:AbortSignal.timeout(23000)})
  const data=await r.json().catch(()=>({}))
  if(!r.ok||!Object.keys(data).length)throw new Error(data.error||'The service is temporarily unavailable.')
  return data
}
function view(){
  const auth=!!state.signedIn
  show('room',auth);show('entry',!auth);show('account',auth);show('badge',!auth)
  if(!auth)return
  $('credits').textContent=state.remaining+' credit'+(state.remaining===1?'':'s')
  $('start').disabled=!state.live||!state.remaining
  $('info').textContent=!state.live?'Live calls are paused. Solo practice is available without a microphone.':
    !state.remaining?'You have no live credits. Open Account for details or practice solo.':'One credit per start · Up to 2 minutes · Microphone only'
}
async function refresh(){
  state=await api('state')
  view()
}
form.onsubmit=async e=>{
  e.preventDefault()
  msg()
  const code=$('code').value.trim().split('#invite=').pop()
  if(!/^[A-Za-z0-9_-]{43}$/.test(code))return msg('Paste the complete one-use invitation from your host.')
  $('enter').disabled=true
  try{
    await api('claim',{code})
    $('code').value=''
    await refresh()
    if(state.signedIn)window.scrollTo(0,0)
    if(!state.signedIn)msg('Allow first-party cookies, then ask the host to reissue your link.')
  }catch(e){msg(e.message)}
  finally{$('enter').disabled=false}
}
async function billingPage(op){
  content.querySelectorAll('button').forEach(el=>el.disabled=true)
  try{
    const {url}=await api(op)
    location.assign(url)
  }catch(e){dialog('Billing unavailable',e.message)}
}
$('account').onclick=()=>{
  const details=state.expires?'This credit block expires on '+new Date(state.expires).toLocaleDateString()+'.':'No active credits.'
  dialog('Your account',state.remaining+' live credits remaining. '+details)
  if(state.checkout){
    content.append(node('h3',state.test?'Stripe test mode':'Monthly plan'),
      node('p','$'+state.plan.cents/100+' per month for '+state.plan.credits+' starts of up to two minutes each. Renews monthly until canceled. Unused starts expire each period.'),
      node('p',state.test?'Test payments do not charge a card or unlock paid live calls. Use Stripe test data only.':'One user per subscription. Cancel in Billing. Live access is subject to the shared pilot budget.'))
    action(state.test?'Test checkout':'Subscribe',()=>billingPage('checkout'))
  }else if(!state.billing)content.append(node('p','Billing is closed during this pilot. Contact your host for access.'))
  if(state.billing)action('Manage billing',()=>billingPage('portal'),'wide')
  action('Sign out',()=>{
    dialog('Sign out?','This will end your session. You’ll need a fresh one-use invitation from the host to sign back in.')
    action('Sign out of this browser',async()=>{
      try{await api('logout');location.replace('/')}catch(e){dialog('Sign out failed',e.message)}
    })
  },'wide')
}
for(const s of scenarios)$('select').add(new Option(s.label,s.id))
function setup(){
  selected=scenarios[$('select').selectedIndex]
  $('heading').textContent=selected.title
  $('brief').replaceChildren(brief(selected))
  $('clientname').textContent='Liv · '+selected.role
  $('checks').replaceChildren(...selected.checks.map(t=>{
    const check=node('input');check.type='checkbox'
    const label=node('label');label.append(check,t);return label
  }))
  show('reflection',false);show('captions',false)
  $('lines').replaceChildren()
  $('status').textContent='AI client · Preview'
  $('time').textContent='02:00'
}
$('select').onchange=()=>{setup();view()}
setup()
function lock(on){
  if(!on)currentAttempt=null
  running=on
  $('select').disabled=on
  $('account').disabled=on
  show('start',!on);show('end',on);show('solo',!on)
  if(on&&matchMedia('(max-width:780px)').matches)$('heading').scrollIntoView({block:'start'})
  $('end').textContent='End call'
  show('mic',false);show('play',false)
}
function finish(reason){
  if(!running)return
  lock(false)
  clearInterval(timer)
  session?.stop();session=null
  show('liv',false)
  $('status').textContent='Practice ended'
  show('reflection')
  if(!reason&&matchMedia('(max-width:780px)').matches)$('reflection').scrollIntoView({block:'center'})
  $('info').textContent=reason||'Review your approach with the checklist before trying again.'
  const message=$('info').textContent
  refresh().then(()=>{if(!running)$('info').textContent=message}).catch(()=>{})
}
function count(seconds){
  const stopAt=Date.now()+seconds*1000
  function tick(){
    const n=Math.max(0,Math.ceil((stopAt-Date.now())/1000))
    $('time').textContent=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0')
    if(!n)finish()
  }
  timer=setInterval(tick,250);tick()
}
$('solo').onclick=()=>{
  setup();lock(true)
  $('status').textContent='Solo · No mic'
  $('end').textContent='Finish practice'
  $('clientname').textContent='“'+selected.quote+'”'
  $('info').textContent='Respond aloud to Liv’s question. This timer uses no credit or microphone.'
  count(120)
}
function caption({who,text}){
  show('captions')
  const log=$('lines')
  let p=log.lastElementChild
  if(p?.dataset.who!==who){
    p=node('p');p.dataset.who=who;p.append(node('b',who+' '));log.append(p)
  }
  p.append(text);log.scrollTop=log.scrollHeight
}
$('start').onclick=()=>{
  dialog('Start a live rehearsal?',
    'One credit is reserved when the server accepts a start, even if you disconnect or a provider fails. Each call lasts up to two minutes.',
    'Your microphone audio goes to OpenAI. Anam animates Liv using the AI voice. Use fictional details only. Your camera and screen stay off.')
  action('Allow mic & start · 1 credit',async()=>{
    modal.close()
    setup();lock(true)
    $('status').textContent='Connecting'
    $('info').textContent='Allow microphone access to continue.'
    const attempt=Symbol()
    currentAttempt=attempt
    try{
      const {createCall}=await import('./media.js')
      if(!running||attempt!==currentAttempt)return
      session=createCall(selected.id,$('liv'),{
        status:t=>{$('status').textContent=t},caption,finish,
        play:()=>show('play'),
        live:n=>{
          show('liv');show('mic');$('mic').textContent='Mute'
          $('status').textContent='Live · AI client'
          $('info').textContent='Say hello to start the meeting. Headphones work best.'
          count(n)
        }
      })
      await session.begin()
    }catch{finish('Unable to connect. Check microphone access and your network.')}
  })
}
$('play').onclick=()=>{$('liv').play().then(()=>show('play',false)).catch(()=>{})}
$('mic').onclick=()=>{$('mic').textContent=session.mute()?'Unmute':'Mute'}
$('end').onclick=()=>finish()
window.addEventListener('pagehide',()=>{session?.stop()})
async function boot(){
  try{
    if(billing==='success')await api('sync').catch(()=>{})
    await refresh()
    if(billing==='success'&&state.signedIn)dialog('Back from checkout',state.test?'This is a test environment. No payment was taken and no live credit was issued.':'Open Account to check your monthly credits.')
    if(!state.configured)msg('Invitations are paused while the host sets up this pilot.')
  }catch(e){msg(e.message)}
}
boot()

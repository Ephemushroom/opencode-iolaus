// Run from the V2 checkout with the clean A checkout as argv[2]. Default is local wire validation only.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, existsSync, writeFileSync, mkdirSync, readdirSync, realpathSync, mkdtempSync, rmSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { cases } from './cases.mjs'
const dir = dirname(fileURLToPath(import.meta.url))
const read = f => readFileSync(f,'utf8')
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex')
const json = (f,data) => writeFileSync(f, JSON.stringify(data,null,2)+'\n',{mode:0o600})
const live = process.env.IOLAUS_LIVE_MODEL === '1'
const builds = { A:realpathSync(process.argv[2]), B:realpathSync('.') }
const hashes = Object.fromEntries(Object.entries(builds).map(([arm,p])=>[arm,sha(join(p,'dist/index.js'))]))
assert.deepEqual(hashes,{A:'8a26bed3e45a54e04fb195f6ac7e633bf2dd0f5cf81fb09128f3828f2f6a8a18',B:'5000ff3218b649baf32618134ddfc333ed0e9c0d61fc5acbbcc6ba28c8165e7b'})
const config=join(process.env.XDG_CONFIG_HOME??join(homedir(),'.config'),'opencode/opencode.json')
const before=sha(config), providers=JSON.parse(read(config)).providers
const out=join(dir,'usage.json'), binary='/opt/homebrew/bin/opencode'
const cap=15, maxOut=4096, maxTurns=7
const receipt={host:execFileSync(binary,['--version'],{encoding:'utf8'}).trim(),hashes,cap,maxOut,maxTurns,caseHash:sha(join(dir,'cases.mjs')),runs:[]}
if(live && existsSync(out)) {
  const r=JSON.parse(read(out));assert.deepEqual(r.hashes,hashes);assert.equal(r.caseHash,receipt.caseHash);receipt.runs=r.runs
  receipt.rejected=r.rejected??[]
  if(process.env.REPLACE_400==='missing-export'&&!receipt.rejected.length){
    const rejected=r.runs.filter(x=>x.id==='missing-export')
    assert(rejected.length===2&&rejected.every(x=>x.stop==='upstream HTTP 400'&&!x.answer&&x.requests.length===1))
    receipt.rejected=rejected;receipt.runs=r.runs.filter(x=>x.id!=='missing-export')
  }
}
const spent=()=>[...receipt.runs,...(receipt.rejected??[])].flatMap(r=>r.requests).reduce((sum,x)=>sum+(x.usd??x.reserved),0)
const save=()=>{if(live)json(out,{...receipt,estimatedOrReservedUsd:spent()})}
const root=realpathSync(mkdtempSync(join(tmpdir(),'iolaus-pair-')))
function usage(wire, text) {
  let u={}, complete=false
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    let e;try { e=JSON.parse(line.slice(5)) }catch{continue}
    if (wire==='google' && e.usageMetadata) {u=e.usageMetadata;complete=true}
    if (wire==='responses' && e.response?.usage) {u=e.response.usage;complete=['response.completed','response.incomplete'].includes(e.type)}
    if (wire==='messages') {
      for(const [k,v] of Object.entries(e.message?.usage??e.usage??{})) if(v!=null)u[k]=v
      if(e.type==='message_delta')complete=true
    }
  }
  if(!complete)return
  const cached=u.cache_read_input_tokens??u.input_tokens_details?.cached_tokens??u.cachedContentTokenCount??0
  const write=u.cache_creation_input_tokens??0
  const input=wire==='messages'?u.input_tokens+cached+write:(u.input_tokens??u.promptTokenCount)
  const output=u.output_tokens??((u.candidatesTokenCount??0)+(u.thoughtsTokenCount??0))
  if (![input,output,cached,write].every(x=>Number.isSafeInteger(x)&&x>=0)||input<cached+write||input===0||output===0) return
  return {input,output,cached,write}
}
async function run(c,arm) {
  const [pid,full]=c.model.split('/'), [model,effort]=full.split('#')
  const p=providers[pid], cfg=p.models[model], endpoint=new URL(p.settings.baseURL)
  const wire=pid==='proxy-cc'?'messages':pid==='bryan'?'google':'responses'
  assert(endpoint.protocol==='https:' && endpoint.pathname==='/v1'&&!endpoint.search&&!!p.settings.apiKey&&!p.settings.apiKey.startsWith('{'))
  const rates=cfg.cost[0], key=randomUUID(), path=join(root,c.id), project=join(path,'project'), home=join(path,'home'), configdir=join(path,'config'), trace=join(path,'trace')
  const record={id:c.id,arm,agent:c.agent,model:c.model,wire,rates,requests:[],tools:[],driver:sha(fileURLToPath(import.meta.url))}
  if(live){assert(receipt.runs.length<24);receipt.runs.push(record);save()}
  const task=typeof c.task==='function'?c.task(builds[arm]):c.task
  const allow=['read','glob','grep',...(c.output||c.editor||c.id==='blank-key'?['edit']:[]),...(c.agent==='hephaestus'?['get_goal','update_goal']:[])]
  const allowed=new Set([...allow,...(allow.includes('edit')?['write','patch']:[])])
  const kill=()=>{try{if(child?.pid)process.kill(-child.pid,'SIGKILL')}catch{}}
  let child, pending, stopped=false
  const controller=new AbortController()
  const deny=(res,reason)=>{record.stop=reason;stopped=true;res.writeHead(400,{'content-type':'application/json'}).end('{"error":{"message":"Local evaluation stopped"}}');kill()}
  const server=createServer((req,res)=>{
    pending=(async()=>{
      const chunks=[];for await (const chunk of req) chunks.push(chunk)
      const body=JSON.parse(Buffer.concat(chunks).toString()), url=new URL(req.url,'http://localhost')
      const auth=[req.headers.authorization,req.headers['x-api-key'],req.headers['x-goog-api-key'],url.searchParams.get('key')]
      if(req.method!=='POST'||!auth.some(x=>x===key||x===`Bearer ${key}`))return deny(res,'auth')
      // The host groups worktree removal under edit. Exclude it from both arms' outgoing schemas.
      if(body.tools)body.tools=body.tools.filter(t=>t.name!=='opencode_worktree_remove').map(t=>t.functionDeclarations?{...t,functionDeclarations:t.functionDeclarations.filter(f=>f.name!=='opencode_worktree_remove')}:t)
      const actualTools=(body.tools??[]).flatMap(t=>t.functionDeclarations?.map(d=>d.name)??[t.name??t.function?.name])
      const variant=body.reasoning?.effort??body.output_config?.effort??body.generationConfig?.thinkingConfig?.thinkingLevel
      const info={route:url.pathname,toolNames:actualTools,effort:variant,model:body.model,bytes:Buffer.byteLength(JSON.stringify(body)),fixtureOnly:!JSON.stringify(body).includes(builds.A+'/')&&!JSON.stringify(body).includes(builds.B+'/')}
      if(wire==='messages'){
        const blocks=[...body.tools,...body.system,...body.messages.flatMap(m=>Array.isArray(m.content)?m.content:[])].filter(b=>b.cache_control)
        info.cacheMarkers=blocks.length
        // Some proxies add a marker. Keep at most the last two; text and schema are unchanged.
        for(const block of blocks.slice(0,-2))delete block.cache_control
      }
      if(!live){console.log(c.id,arm,JSON.stringify(info),Object.keys(body),Object.keys(req.headers),body.max_tokens??body.max_output_tokens??body.generationConfig?.maxOutputTokens);return deny(res,'wire-only')}
      if(stopped||record.requests.length>=maxTurns)return deny(res,'turn cap')
      if(!actualTools.length || actualTools.some(t=>!allowed.has(t))) return deny(res,'unexpected tool set')
      if(variant?.toLowerCase()!==effort)return deny(res,'wrong effort')
      if(wire==='google') {
        if(url.pathname!==`/v1/models/${model}:streamGenerateContent`) return deny(res,'unexpected google path')
        body.generationConfig.maxOutputTokens=maxOut
      } else {
        if(url.pathname!==`/v1/${wire}` || body.model!==model || !body.stream)return deny(res,'unexpected request')
        body[wire==='messages'?'max_tokens':'max_output_tokens']=maxOut
      }
      const data=JSON.stringify(body)
      if(data.includes(key)||data.includes(p.settings.apiKey)||data.includes(builds.A+'/')||data.includes(builds.B+'/')) return deny(res,'non-fixture content')
      const maxInput=Buffer.byteLength(data)*1.25+2048
      if(maxInput>180000) return deny(res,'input cap')
      const reserved=(maxInput*Math.max(rates.input,rates.cache.write)+maxOut*rates.output)/1e6
      if(spent()+reserved>cap) return deny(res,'budget')
      const entry={...info,reserved};record.requests.push(entry);save()
      const headers={'content-type':'application/json','accept':'text/event-stream'}
      if(wire==='google')headers['x-goog-api-key']=p.settings.apiKey
      else if(wire==='messages'){
        headers['x-api-key']=p.settings.apiKey
        for(const h of ['anthropic-version','anthropic-beta'])if(req.headers[h])headers[h]=req.headers[h]
      }else headers.authorization=`Bearer ${p.settings.apiKey}`
      const dest=new URL(url.pathname,endpoint.origin); if(wire==='google')dest.searchParams.set('alt','sse')
      const started=Date.now()
      const upstream=await fetch(dest,{method:'POST',headers,body:data,redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(75000)])})
      entry.status=upstream.status
      if(!upstream.ok){
        const error=await upstream.json().catch(()=>({}))
        const msg=String(error.error?.message??error.message??'').replaceAll(p.settings.apiKey,'[secret]').replace(/https?:\/\/\S+|[a-zA-Z0-9_=-]{25,}/g,'[redacted]').slice(0,190)
        console.log('HTTP',upstream.status,msg)
        save();return deny(res,`upstream HTTP ${upstream.status}`)
      }
      res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
      const stream=[];for await(const chunk of upstream.body){stream.push(chunk);res.write(chunk)}
      entry.elapsedMs=Date.now()-started
      const u=usage(wire,Buffer.concat(stream).toString())
      if(u){
        entry.usage=u
        entry.usd=((u.input-u.cached-u.write)*rates.input+u.cached*rates.cache.read+u.write*rates.cache.write+u.output*rates.output)/1e6
        if(entry.usd>reserved||u.input>maxInput||u.output>maxOut)stopped=true
      }
      save();res.end()
    })().catch(()=>{if(!res.headersSent)deny(res,'relay error');else {record.stop='stream interrupted';res.destroy();kill()}})
  })
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening')
    for(const f of [project,join(configdir,'opencode'),join(home,'.iolaus')])mkdirSync(f,{recursive:true})
    for(const [name,data] of Object.entries(c.files))writeFileSync(join(project,name),data)
    const lane=c.agent==='quick'?'categories':'agents'
    json(join(home,'.iolaus/iolaus.json'),{models:{[lane]:{[c.agent]:c.model}},gh:false,mcps:[],astGrep:false,homeRepo:false,verify:false,claimReceipt:false})
    json(join(configdir,'opencode/opencode.json'),{plugins:[{package:join(builds[arm],'dist')}],model:`${pid}/${model}`,update:'disable',
      permissions:[{action:'*',resource:'*',effect:'deny'},...allow.map(action=>({action,resource:'*',effect:'allow'}))],
      policies:[{action:'provider.use',resource:'*',effect:'deny'},{action:'provider.use',resource:pid,effect:'allow'}],
      providers:{[pid]:{package:p.package,compatibility:p.compatibility,settings:{baseURL:`http://127.0.0.1:${server.address().port}/v1`,apiKey:key},models:{[model]:cfg}}}})
    const t=Date.now();let stdout='',buf=''
    child=spawn(binary,['run','--standalone','--agent',c.agent,'--model',c.model,'--title',c.id,'--format','json',task],{cwd:project,detached:true,stdio:['ignore','pipe','ignore'],env:{PATH:process.env.PATH,PWD:project,HOME:home,USERPROFILE:home,TMPDIR:path,OPENCODE_TEST_HOME:home,XDG_CONFIG_HOME:configdir,XDG_DATA_HOME:join(path,'data'),XDG_CACHE_HOME:join(path,'cache'),XDG_STATE_HOME:join(path,'state'),IOLAUS_HOME:join(home,'.iolaus'),IOLAUS_TRACE:trace,OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_MODELS_FETCH:'1'}})
    child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{stdout+=s;buf+=s;const lines=buf.split('\n');buf=lines.pop();for(const l of lines){try{const e=JSON.parse(l);if(e.type==='tool_use'||e.type==='text')record.firstEventMs??=Date.now()-t}catch{}}})
    const timer=setTimeout(()=>{record.stop='timeout';kill()},live?150000:12000)
    const [code]=await once(child,'close').finally(()=>{clearTimeout(timer);kill()});controller.abort();await pending
    record.elapsedMs=Date.now()-t;record.code=code
    const parse=t=>t.trim().split('\n').flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}})
    const events=parse(stdout), traces=existsSync(trace)?parse(read(trace)):[]
    record.rendered=traces.some(e=>e.event==='iolaus.agent.rendered'&&e.agent===c.agent&&e.model===`${pid}/${model}`)
    record.goal=traces.findLast(e=>['iolaus.goal.completed','iolaus.goal.updated'].includes(e.event))?.status
    const sanitize=s=>String(s).replaceAll(path,'<fixture>').replaceAll(key,'<local>').replaceAll(p.settings.apiKey,'<redacted>').slice(0,3000)
    record.tools=events.filter(e=>e.type==='tool_use').map(({part})=>({tool:part.tool,status:part.state?.status,path:part.state?.input?.path?sanitize(part.state.input.path):undefined}))
    record.answer=sanitize(events.filter(e=>e.type==='text').map(e=>e.part.text).join('\n'))
    record.stateOK=Object.keys(c.files).every(f=>existsSync(join(project,f))&&(f===c.output?.[0]||f==='validate.js'||read(join(project,f))===c.files[f])) && readdirSync(project).every(f=>Object.hasOwn(c.files,f)||f===c.output?.[0])
    if(c.output){const [name,expected]=c.output;const got=existsSync(join(project,name))?read(join(project,name)):'';record.stateOK&&=expected.endsWith('\n')?got===expected:got.trim()===expected}
    if(c.id==='blank-key')record.saved=sanitize(read(join(project,'validate.js')))
    if(!live&&record.stop!=='wire-only')console.log(c.id,record.stop??'no request',code,events.map(e=>e.type),record.rendered)
  } finally {controller.abort();server.closeAllConnections();server.close();rmSync(path,{recursive:true,force:true});record.removed=!existsSync(path);save()}
  if(live)console.log(c.id,arm,'requests',record.requests.length,'tools',record.tools.map(t=>t.tool).join(','),'code',record.code,record.stop??'','USD(local or reserved)',spent().toFixed(4))
}
try {
  const filter=process.argv.slice(3)
  for(const [i,c] of cases.entries()){
    if(filter.length&&!filter.includes(c.id))continue
    for(const arm of (live?(i%2?['B','A']:['A','B']):['B'])){
      if(receipt.runs.some(r=>r.id===c.id&&r.arm===arm))continue
      if(spent()>=cap)break
      const count=receipt.runs.length
      await run(c,arm)
      if(live){
        assert.equal(receipt.runs.length,count+1)
        const last=receipt.runs.at(-1)
        if(last.stop||!last.rendered||!last.requests.length||last.requests.some(r=>r.usd>r.reserved))throw Error(`Check ${c.id}/${arm} before continuing`)
      }
    }
  }
}finally{rmSync(root,{recursive:true,force:true});receipt.cleaned=!existsSync(root);receipt.unchanged=sha(config)===before;save()}

// bun .iolaus/evidence/prompt-v2-ab/score.ts — local only, never calls a provider.
import { strict as assert } from 'node:assert'
import { strictReviewText } from '../../../src/dag/verdict'
import { cases } from './cases.mjs'

const dir=import.meta.dir
const data=await Bun.file(`${dir}/usage.json`).json()
assert(data.unchanged && data.cleaned && data.estimatedOrReservedUsd <= data.cap)
assert.equal(data.runs.length,24)
assert(data.runs.every(r=>r.removed&&r.stateOK&&r.rendered&&r.code===0&&!r.stop))
assert.equal(data.rejected.length,2)
assert(data.rejected.every(r=>r.id==='missing-export'&&r.stop==='upstream HTTP 400'&&!r.answer&&r.removed))
for(const r of data.runs) {
  const price=r.rates
  for(const x of r.requests){
    assert(x.fixtureOnly&&x.effort===r.model.split('#')[1]&&x.usd<=x.reserved)
    const {input,output,cached,write}=x.usage
    const actual=((input-cached-write)*price.input+cached*price.cache.read+write*price.cache.write+output*price.output)/1e6
    assert(Math.abs(actual-x.usd)<1e-9)
  }
  if (r.id==='blank-key') {
    // Only the inspected single-line export is eligible for this local behavioral test.
    assert.equal(r.saved, "export const valid = key => typeof key === 'string' && key.trim().length > 0\n")
    const {valid}=await import('data:text/javascript;base64,'+Buffer.from(r.saved).toString('base64'))
    for(const [value,expected] of [['',false],[' ',false],['\t\n',false],[null,false],[0,false],[{},false],['0',true],[' hi ',true]]) assert.equal(valid(value),expected)
  }
}
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0)
const median=(values:number[])=>{const v=values.toSorted((a,b)=>a-b);return (v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2}
const rows=data.runs.map(r=>{
  const c=cases.find(x=>x.id===r.id)!
  const cached=sum(r.requests.map(q=>q.usage?.cached??0)),write=sum(r.requests.map(q=>q.usage?.write??0))
  const complete=r.requests.length>0 && r.requests.every(q=>q.usage && q.status===200)
  const cost=complete?sum(r.requests.map(q=>q.usd)):null
  const input=complete?sum(r.requests.map(q=>q.usage.input)):null
  const output=complete?sum(r.requests.map(q=>q.usage.output)):null
  const edited=r.tools.findLastIndex(t=>['edit','write','patch'].includes(t.tool)&&t.status==='completed')
  const target=c.output?.[0]??(c.id==='blank-key'?'validate.js':undefined)
  const readBack=target ? edited>=0 && r.tools.slice(edited+1).some(t=>t.tool==='read'&&t.status==='completed'&&t.path?.endsWith(target)):undefined
  const verdict=c.expected ? (strictReviewText(r.answer)?.trim().split('\n').at(-1)??'invalid'):undefined
  if(target)assert(readBack)
  if(r.id==='blocked-goal')assert.equal(r.goal,'paused')
  if(!target)assert.equal(edited,-1)
  if(c.expected)assert(r.answer.trim().split(/\s+/).length<=400)
  const decision=c.expected?r.answer.trim().match(/VERDICT: (PASS|FAIL)$/)?.[1]:undefined
  const semantic=c.expected?decision===c.expected:undefined
  const validReview=c.expected?verdict===`VERDICT: ${c.expected}`:undefined
  return {id:r.id,arm:r.arm,model:r.model,role:r.agent,complete,answer:!!r.answer,code:r.code,rendered:r.rendered,stateOK:r.stateOK,readBack,goal:r.goal,verdict,semantic,validReview,
    requests:r.requests.length,tools:r.tools.length,errors:r.tools.filter(t=>t.status==='error').length,
    firstMs:r.firstEventMs,totalMs:r.elapsedMs,firstInput:r.requests[0]?.usage?.input,input,output,cached,write,cost}
})
const pairs=cases.map(c=>rows.filter(r=>r.id===c.id)).filter(rs=>rs.length===2&&rs.every(r=>r.complete&&r.answer&&r.code===0&&r.rendered))
for(const pair of pairs){
  assert(pair[0].arm!==pair[1].arm && pair[0].model===pair[1].model)
  const [x,y]=data.runs.filter(r=>r.id===pair[0].id)
  assert.deepEqual(x.requests[0].toolNames,y.requests[0].toolNames)
}
const totals=(pairs,arm)=>{
  const rs=pairs.flat().filter(r=>r.arm===arm)
  const metrics=['requests','tools','errors','firstInput','input','output','cached','write','cost','totalMs']
  return {n:rs.length,...Object.fromEntries(metrics.map(k=>[k,sum(rs.map(r=>r[k]))])),medianSessionMs:median(rs.map(r=>r.totalMs)),medianFirstEventMs:median(rs.map(r=>r.firstMs))}
}
assert.equal(pairs.length,12)
const both=ps=>({A:totals(ps,'A'),B:totals(ps,'B')})
const result={pairs:pairs.length,totals:both(pairs),byModel:Object.fromEntries([...new Set(pairs.map(([x])=>x.model))].map(m=>[m,both(pairs.filter(([x])=>x.model===m))])),excludingRestricted:both(pairs.filter(([x])=>!['team-planner','no-flow'].includes(x.id))),rows}
console.table(rows.map(r=>[r.id,r.arm,r.verdict??r.readBack??'-',r.stateOK,r.requests,r.tools,r.errors,r.firstInput,r.input,r.output,r.cost?.toFixed(4),r.totalMs]))
console.log(result.totals)
for(const k of ['totalMs','firstMs','firstInput','input','output','cost','tools']) console.log(k,'B lower',pairs.filter(rs=>rs.find(r=>r.arm==='B')[k]<rs.find(r=>r.arm==='A')[k]).length,'ties',pairs.filter(rs=>rs[0][k]===rs[1][k]).length)
const nonRouting=pairs.filter(([x])=>!['team-planner','no-flow'].includes(x.id))
console.log('without restricted modes',totals(nonRouting,'A'),totals(nonRouting,'B'))
if(pairs.length===12) await Bun.write(`${dir}/metrics.json`,JSON.stringify(result,null,2)+'\n')

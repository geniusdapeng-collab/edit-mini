import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { processShot } from './dispatch.mjs'
import { Ledger } from './ledger.mjs'
import { measureTask } from './motion-report.mjs'
import { expand, fingerprint, plan, sha } from './plan.mjs'
import { currentDraft, currentEdit, immutable } from './revisions.mjs'

const digest = file => sha(readFileSync(file))
const cli = fileURLToPath(new URL('./motion-report.mjs',import.meta.url))

function synthetic(file,seconds,texture) {
  const video='color=size=480x854:duration='+seconds+':rate=24:color=black'+
    (texture?',drawgrid=width=46:height=40:thickness=6:color=white':'')
  execFileSync('ffmpeg',['-v','error','-nostdin','-xerror','-f','lavfi','-i',video,
    '-f','lavfi','-i','sine=duration='+seconds+':frequency=440',
    '-c:v','libx264','-preset','ultrafast','-c:a','aac',file],
  {env:{PATH:process.env.PATH},timeout:30000})
  chmodSync(file,0o600)
}

// Build a completely isolated review, dispatch signature and settlement chain. The
// dispatch callback only returns an invented ID inside this fixture's private ledger.
async function fixture(t,scenario='normal') {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'mini 复盘 # ')))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const task=join(home,'task'), ledger=join(home,'.workloom','edit-mini','ledger.sqlite')
  mkdirSync(join(task,'private'),{recursive:true,mode:0o700})
  const projectId='measurement-fixture'
  const raw={seconds:6,style:'自然光',beats:[
    {subject:'茶杯',cast:false,scene:'窗边',action:'水面平静',line:null},
    {subject:'茶壶',cast:false,scene:'窗边',action:'水汽升起',line:'茶香伴随晨风。'}
  ],motion:{version:1,shots:{
    S01:{mode:'hold',opening:'杯口纹理',landing:'圆形杯沿'},
    S02:{mode:'hold',opening:'茶壶轮廓',match:'圆形边缘'}
  }}}
  if(scenario==='legacy') delete raw.motion
  const files={}
  for(const [key,value] of Object.entries({'brief.json':raw,'route.json':{},'facts.json':{},
    'private/authority.json':{projectId}})) {
    immutable(join(task,key),value)
    files[key]=digest(join(task,key))
  }
  immutable(join(task,'private/input-pin.json'),{schema:'edit-mini/input-v1',editRevision:currentEdit,files})
  const draft=currentDraft(task), result=plan(draft.raw)
  assert.equal(result.ready,true)
  const shots=result.shots.map(s=>{
    const fields=expand(s,raw.style,null,null,raw)
    return {shotId:s.id,start:s.start,seconds:s.seconds,line:s.card.line,fields,
      text:s.prompt,motion:s.motion,payloadHash:fingerprint(s)}
  })
  const candidate={schema:'edit-mini/review-v1',projectId,language:'zh',brief:{duration:raw.seconds},
    editRevision:currentEdit,draftRevision:draft.revision,draftHash:draft.previous,
    motion:result.motion,shots,summary:[],promptsSha256:fingerprint(shots)}
  // Seal these variations into otherwise internally consistent receipts so the test
  // reaches the independent plan and motion-review checks, past the G7 hash check.
  if(scenario==='stale') candidate.motion.digest='d'.repeat(64)
  if(scenario==='altered') candidate.shots[0].motion.landing='不同落幅'
  const pin=fingerprint(candidate)
  const approval={digest:pin,reviewer:'synthetic measurement fixture',
    shots:shots.map(({shotId,payloadHash,fields},i)=>({shotId,payloadHash,...(candidate.motion?{
      motion:{digest:candidate.motion.digest,pass:true,reason:'仅用于离线回归测试',evidence:fields.timeline,
        previousLanding:shots[i-1]?.motion?.landing??null,nextOpening:shots[i+1]?.motion?.opening??null}
    }:{})}))}
  if(scenario==='unreviewed') delete approval.shots[1].motion
  if(scenario==='badCut') approval.shots[1].motion.previousLanding='过期的落幅说明'
  if(scenario==='falseQuote') approval.shots[1].motion.evidence='不属于审稿时间轴的文字'
  for(const key of ['facts','theme','requirements','continuity','delivery'])
    approval[key]={pass:true,reason:'仅用于离线回归测试'}
  const source={projectId,promptsSha256:candidate.promptsSha256,
    shots:shots.map(({shotId,seconds,fields})=>({shotId,durationSec:seconds,fields}))}
  const g7={schema:'edit-mini/g7-v1',digest:pin,source,contracts:[],reviewer:approval.reviewer,
    reviewSha256:fingerprint(approval)}
  const permissions=shots.map(({shotId,payloadHash,seconds})=>({shotId,payloadHash,fen:seconds*30}))
  const binding={project:projectId,digest:fingerprint({evidence:fingerprint(g7),permissions}),
    capFen:300,otherFen:0,taskCapFen:300,expiresAt:new Date(Date.now()+300000).toISOString()}
  immutable(join(task,'candidate.'+pin+'.json'),candidate)
  immutable(join(task,'review.'+pin+'.json'),approval)
  immutable(join(task,'g7.json'),g7)
  immutable(join(task,'production-shots.json'),source)
  immutable(join(task,'authorization-receipt.json'),{binding,permissions})
  const clips=[]
  const db=new Ledger(ledger)
  try {
    db.bind(binding)
    for(const [i,permission] of permissions.entries()) {
      const {shotId,fen}=permission, {seconds}=shots[i]
      const file=join(task,shotId+'.mp4')
      await processShot(db,projectId,permission,async()=>({taskId:'synthetic-'+shotId}),task)
      synthetic(file,seconds,i===0)
      const sha256=digest(file)
      clips.push({shotId,file,seconds,sha256})
      if(scenario==='unsettled' && i===1) continue
      db.settle(projectId,shotId,fen,sha256)
      immutable(join(task,shotId+'.receipt.json'),{shotId,seconds,...db.get(projectId,shotId)})
    }
  } finally { db.close() }
  const spec={clips,captions:[{shotId:'S02',start:shots[1].start+.1,end:5.9,text:shots[1].line}]}
  const measure=input=>{
    const read=new Ledger(ledger,{readOnly:true})
    try { return measureTask(task,input??spec,read) }
    finally { read.close() }
  }
  return {home,task,spec,ledger,pin,g7,measure,candidate}
}

test('measures only the approved clip bytes and leaves the ledger unchanged via API and CLI', async t=>{
  const {home,spec,task,ledger,pin,g7,measure,candidate}=await fixture(t)
  const before=digest(ledger)
  const report=measure()
  assert.equal(report.source.digest,pin)
  assert.equal(report.source.reviewSha256,g7.reviewSha256)
  assert.equal(report.motionDigest,candidate.motion.digest)
  assert.deepEqual(report.shots.map(s=>s.sha256),spec.clips.map(c=>c.sha256))
  assert.deepEqual(report.shots.map(s=>s.status),['CONSISTENT','UNVERIFIED'])
  assert.deepEqual(report.cuts.map(c=>[c.from,c.to]),[['S01','S02']])
  assert.equal(report.review[0].nextOpening,'茶壶轮廓')
  assert.equal(report.review[1].nextOpening,null)
  assert.equal(report.review[1].match,'圆形边缘')
  assert.equal(report.visualReview,'required')
  assert.equal(report.paidCalls,0)
  assert.ok(!JSON.stringify(report).includes(home))
  const setup=join(home,'fixture-home.mjs'), input=join(home,'post.json')
  immutable(input,spec)
  // Keep the CLI child isolated from the operator's userInfo-based ledger path.
  writeFileSync(setup,"import os from 'node:os'\nimport {syncBuiltinESMExports} from 'node:module'\n"+
    "os.userInfo=()=>({homedir:import.meta.dirname})\nsyncBuiltinESMExports()\n",{mode:0o600,flag:'wx'})
  const run=()=>JSON.parse(execFileSync(process.execPath,['--import',pathToFileURL(setup).href,cli,input,'--task',task],
    {env:{PATH:process.env.PATH,HOME:home},timeout:60000,encoding:'utf8',stdio:'pipe'}))
  // Compare the persisted JSON representation, including normalization of negative zero.
  assert.deepEqual(run(),JSON.parse(JSON.stringify(report)))
  chmodSync(input,0o644)
  assert.throws(run,/unsafe project file/)
  assert.equal(digest(ledger),before)
})

test('rejects a different source, captions, stale receipts or changed media at the original path',async t=>{
  const {task,spec,pin,measure,ledger}=await fixture(t)
  const before=digest(ledger)
  const [a,b]=spec.clips
  for(const clips of [[a],[b,a],[a,{...b,file:'https://example.invalid/a.mp4'}],
    [a,{...b,file:a.file}],[a,{...b,sha256:a.sha256}],[a,{...b,shotId:'S03'}]]) {
    assert.throws(()=>measure({...spec,clips}),/Clip mismatch|Shot count/)
  }
  assert.throws(()=>measure({...spec,captions:[]}),/Caption source mismatch/)
  for(const [key,change] of [
    ['candidate.'+pin+'.json',v=>v.shots[1].motion.mode='push'],
    ['review.'+pin+'.json',v=>v.shots[0].motion.pass=false],
    ['private/S02.dispatch.json',v=>v.record.taskId='different'],
    ['S01.receipt.json',v=>v.sha256='b'.repeat(64)],
    ['g7.json',v=>v.reviewer='different']
  ]) {
    const path=join(task,key), bytes=readFileSync(path), data=JSON.parse(bytes)
    change(data)
    writeFileSync(path,JSON.stringify(data))
    assert.throws(()=>measure(),/review|signature|receipt|approval/i)
    writeFileSync(path,bytes)
  }
  const other=join(task,'other.mp4')
  renameSync(a.file,other)
  symlinkSync(other,a.file)
  assert.throws(()=>measure(),/Clip mismatch/)
  unlinkSync(a.file)
  linkSync(other,a.file)
  assert.throws(()=>measure(),/Unverified private media S01/)
  unlinkSync(other)
  chmodSync(a.file,0o644)
  assert.throws(()=>measure(),/Unverified private media S01/)
  chmodSync(a.file,0o600)
  assert.equal(a.seconds,b.seconds)
  writeFileSync(a.file,readFileSync(b.file))
  assert.throws(()=>measure(),/Unverified private media S01/)
  assert.equal(digest(ledger),before)
})

test('rejects unsettled clips, legacy drafts, mismatched plans and missing review evidence',async t=>{
  for(const [scenario,reason] of [['unsettled',/unsettled ledger entry S02/],
    ['legacy',/approved motion plan/],['stale',/approved motion plan/],
    ['altered',/Motion mismatch S01/],['unreviewed',/Motion and cut review.*S02/],
    ['badCut',/Motion and cut review.*S02/],['falseQuote',/Motion and cut review.*S02/]]) {
    const {measure,ledger}=await fixture(t,scenario)
    const before=digest(ledger)
    assert.throws(()=>measure(),reason,scenario)
    assert.equal(digest(ledger),before)
  }
})

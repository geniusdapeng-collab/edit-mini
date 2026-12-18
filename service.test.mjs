import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Ledger } from './ledger.mjs'
import { plan, sha, fingerprint } from './plan.mjs'
import { recover, processShot, savedRun, localStatus } from './service.mjs'
import { approve, immutable, read, reviewData, verifyFacts, validateRoute, versionFile } from './studio.mjs'

function root(t) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'mini-resume-')))
  mkdirSync(join(dir,'private'),{mode:0o700})
  t.after(()=>rmSync(dir,{recursive:true}))
  return dir
}
const project='offline-test'
const payloadHash=sha('fixture')
const permission={shotId:'S01',fen:90,payloadHash}
const sample=JSON.parse(readFileSync(new URL('./example.json',import.meta.url)))

test('round-trip optional properties, immutable pre-review revisions and stale reviews',async t=>{
  const dir=root(t)
  const candidate=reviewData({productAppearance:undefined,persona:undefined,shots:[{payloadHash}]})
  const digest=fingerprint(candidate)
  const file=versionFile(dir,digest)
  immutable(file,candidate)
  const next=reviewData({...candidate,style:'new'})
  immutable(versionFile(dir,fingerprint(next)),next)
  assert.deepEqual(read(file),candidate)
  immutable(join(dir,'review.json'),{digest:'obsolete'})
  await assert.rejects(approve({dir,candidate,digest}),/review missing/)
})

test('source quotes and files are verified, with a separate fiction case',t=>{
  const dir=root(t)
  const text='茶叶在清晨的微风中起伏。'
  writeFileSync(join(dir,'tea.txt'),text)
  symlinkSync(join(dir,'tea.txt'),join(dir,'link.txt'))
  const row={file:'tea.txt',sha256:sha(text),quote:'清晨的微风'}
  const validate=(data)=>verifyFacts(dir,{sources:[data],limits:'仅外观'},'tea')
  validate(row)
  for(const change of [{file:'../tea.txt'},{file:'link.txt'},{quote:'不存在的引文'},{sha256:sha('wrong')}]) {
    assert.throws(()=>validate({...row,...change}))
  }
  const empty={sources:[],limits:'虚构演示'}
  verifyFacts(dir,empty)
  assert.throws(()=>verifyFacts(dir,empty,'tea'),/missing evidence/)
})

test('reviewed intent, cast, lines and submission cap remain enforced outside write',()=>{
  const brief={...sample,intent:'茶'}
  const config={duration:14,videoModelId:'happywan',character:'none',aspectRatio:'9:16',audio:true,
    productionRequirements:{frameRate:24,nativeAudio:true,resolution:'480p',titleCard:false,openWithCover:true,subtitleMode:'burned'}}
  const route={state:'plan',input:{intent:'茶',metadata:{brief:config}}}
  assert.equal(validateRoute(route,brief),config)
  assert.throws(()=>validateRoute(route,{...brief,intent:'其他'}),/route/)
  assert.equal(plan({...brief,cast:[false,true]}).ready,false)
  assert.equal(plan({...brief,approvedLines:[]}).ready,false)
  assert.equal(plan({...brief,seconds:33}).budget.withinDefaultProjectCap,true)
  assert.equal(plan({...brief,seconds:34}).budget.withinDefaultProjectCap,false)
})

test('ledger loss with a durable reservation cannot trigger a second POST',async t=>{
  const dir=root(t)
  const binding={project,digest:sha('demo'),capFen:90,taskCapFen:90,otherFen:0,expiresAt:new Date(Date.now()+60000).toISOString()}
  const receipt={binding,permissions:[permission]}
  immutable(join(dir,'authorization-receipt.json'),receipt)
  const ctx=savedRun(dir)
  let calls=0
  const send=async()=>({taskId:'id'+(++calls)})
  for (const n of [1,2]) {
    const db=new Ledger(join(dir,'db'+n+'.sqlite'))
    try {
      db.bind(binding)
      if(n===1) {
        assert.equal(localStatus(ctx,db)[0].state,'not-submitted')
        await processShot(db,project,permission,send,dir)
        assert.equal(localStatus(ctx,db)[0].taskId,'id1')
        assert.throws(()=>localStatus({...ctx,wires:[{row:ctx.wires[0].row,wire:{payloadHash:sha('other')}}]},db))
      } else {
        assert.throws(()=>localStatus(ctx,db),/without ledger/)
        await assert.rejects(processShot(db,project,permission,send,dir),/EEXIST/)
      }
    } finally {db.close()}
  }
  assert.equal(calls,1)
  receipt.permissions=[{...permission,shotId:'../other'}]
  writeFileSync(join(dir,'authorization-receipt.json'),JSON.stringify(receipt))
  assert.throws(()=>savedRun(dir),/invalid saved shot/)
})

test('status separates unsubmitted, expired and project-wide pending orders without submitting',async t=>{
  const dir=root(t)
  const next={...permission,shotId:'S02'}
  const binding={project,digest:sha('scope'),capFen:180,taskCapFen:180,otherFen:0,expiresAt:new Date(Date.now()+60000).toISOString()}
  immutable(join(dir,'authorization-receipt.json'),{binding,permissions:[permission,next]})
  const ctx=savedRun(dir)
  assert.equal(localStatus(ctx,null)[0].authorizationExpired,false)
  assert.equal(localStatus({...ctx,binding:undefined,owner:binding},null)[0].authorizationExpired,false)
  const expired={...ctx,binding:{...binding,expiresAt:'2000-01-01T00:00:00Z'}}
  assert.equal(localStatus(expired,null)[1].nextAction,'authorization_expired')
  const db=new Ledger(join(dir,'db.sqlite'))
  try {
    db.bind(binding)
    await assert.rejects(processShot(db,project,permission,async()=>{throw Error('lost')},dir),/unknown submission/)
    const rows=localStatus(ctx,db)
    assert.equal(rows[0].dispatch,'unknown')
    assert.equal(rows[1].state,'not-submitted')
    assert.equal(rows[1].blockedBy,'S01')
    assert.equal(rows[1].nextAction,'reconcile_with_provider')
    assert.equal(db.get(project,'S02'),null)
  } finally { db.close() }
})

test('interrupted download requires identical bytes on the original task, detects wrong usage and bad media',async t=>{
  const dir=root(t)
  const file=join(dir,'shot.mp4')
  const temp=join(dir,'sample.mp4')
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=green:s=480x854:r=24:d=2',
    '-f','lavfi','-i','sine=d=2','-c:v','libx264','-c:a','aac',temp])
  const original=readFileSync(temp)
  const provider={async poll(id) {
    assert.equal(id,'task-1')
    return {status:'succeeded',actualUnits:2,uri:'https://example.invalid/media'}
  }}
  t.mock.method(globalThis,'fetch',async()=>new Response(original))
  await assert.rejects(recover(provider,'task-1',file,3),/usage/)
  await assert.rejects(recover({poll:async()=>({status:'failed'})},'task-1',file,2),/retained/)
  const first=await recover(provider,'task-1',file,2)
  assert.equal(first.frames,48)
  assert.deepEqual(await recover(provider,'task-1',file,2),first)
  writeFileSync(file,'changed')
  await assert.rejects(recover(provider,'task-1',file,2),/source digest conflict/)
  assert.equal(readFileSync(file,'utf8'),'changed')
})

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { processShot, dispatchStatus, recoverDispatch, productionStats } from './dispatch.mjs'
import { Ledger } from './ledger.mjs'
import { sha } from './plan.mjs'
import { currentEdit, immutable, readLocal } from './revisions.mjs'

const project='offline-test'
const task='order-original'
const permission={shotId:'S01',payloadHash:sha('draft'),requestHash:sha('request'),fen:90}
const second={...permission,shotId:'S02',payloadHash:sha('next'),fen:150}
const id='12345678-90ab-cdef-1234-567890abcdef'
const summary='ProviderError:not-accepted HappyWan HTTP 422 code_sha256='+sha('BadRequest')+' request_id='+id
const childEnv={PATH:process.env.PATH,TMPDIR:process.env.TMPDIR}

function setup(t,permissions=[permission]) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'mini-dispatch-')))
  mkdirSync(join(dir,'private'),{mode:0o700})
  const file=join(dir,'ledger.sqlite')
  const binding={project,digest:sha('review'),capFen:permissions.reduce((n,s)=>n+s.fen,0),
    otherFen:70,taskCapFen:310,expiresAt:new Date(Date.now()+600000).toISOString()}
  const authorization=join(dir,'authorization-receipt.json')
  immutable(authorization,{binding,permissions})
  const handles=[]
  t.after(()=>{
    for(const db of handles) db.close()
    rmSync(dir,{recursive:true})
  })
  const open=(readOnly=false,path=file)=>{
    const db=new Ledger(path,{readOnly})
    handles.push(db)
    return db
  }
  const db=open()
  db.bind(binding)
  return {dir,db,open,binding,file,authorization,receipt:join(dir,'private/S01.dispatch.json'),
    reservation:join(dir,'private/S01.reservation.json')}
}

function command(action,dir) {
  const body='import { Ledger } from '+JSON.stringify(new URL('./ledger.mjs',import.meta.url).href)+
    ';import { recoverDispatch, processShot } from '+JSON.stringify(new URL('./dispatch.mjs',import.meta.url).href)+
    ';const dir='+JSON.stringify(dir)+';const db=new Ledger(dir+"/ledger.sqlite");'+
    'await ('+action.toString()+')(db,dir,'+JSON.stringify(project)+','+JSON.stringify(permission)+',processShot,recoverDispatch)'
  return ['--input-type=module','-e',body]
}

function recoverInChild(dir) {
  const args=command((db,dir,project,permission,submit,recover)=>{
    const result=recover(db,dir,project,permission)
    db.close()
    process.stdout.write(JSON.stringify(result))
  },dir)
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,args,{env:childEnv,timeout:20000})
    let out='',err=''
    child.stdout.on('data',data=>{out+=data})
    child.stderr.on('data',data=>{err+=data})
    child.on('error',reject)
    child.on('close',code=>{if(code===0) resolve(out); else reject(Error('child '+code+' '+err))})
  })
}

test('actual process exit after durable ACK and two recovering processes reuse the original task',async t=>{
  const {dir,db,open,binding,file,receipt}=setup(t)
  db.close()
  const args=command(async(db,dir,project,permission,submit)=>{
    db.accept=()=>process.exit(71)
    await submit(db,project,permission,async()=>({taskId:'order-original'}),dir)
  },dir)
  const child=spawnSync(process.execPath,args,{env:childEnv,timeout:20000,encoding:'utf8'})
  assert.equal(child.status,71,child.stderr)
  const snapshot=readFileSync(file)
  assert.equal(statSync(receipt).mode&0o777,0o600)
  const reader=open(true)
  assert.equal(reader.get(project,'S01').state,'reserved')
  assert.equal(dispatchStatus(dir,project,'S01',reader.get(project,'S01')).dispatch,'awaiting-recovery')
  const pending=productionStats(dir,reader)
  assert.equal(pending.awaitingRecovery,1)
  assert.equal(pending.outcomeRecords,1)
  assert.equal(pending.duplicateProviderIds,0)
  assert.equal(pending.videoReservedFen,90)
  assert.equal(pending.elapsedMs,null)
  assert.deepEqual(snapshot,readFileSync(file))
  reader.close()
  const results=await Promise.all([recoverInChild(dir),recoverInChild(dir)])
  for(const raw of results) assert.equal(JSON.parse(raw).taskId,task)
  const resumed=open()
  assert.deepEqual(resumed.binding(project),binding)
  assert.equal(resumed.get(project,'S01').state,'accepted')
  let calls=0
  const item=await processShot(resumed,project,permission,async()=>{calls++;return {taskId:'repeat'}},dir)
  assert.equal(item.taskId,task)
  assert.equal(calls,0)
  assert.equal(productionStats(dir,resumed).accepted,1)
  resumed.settle(project,'S01',90,sha('media'))
  const done=productionStats(dir,resumed)
  assert.equal(done.videoSettledFen,90)
  assert.equal(done.videoReservedFen,0)
  assert.equal(done.elapsedMs,Date.parse(done.lastSettledAt)-Date.parse(done.firstSubmitAt))
  assert.equal(recoverDispatch(resumed,dir,project,permission).state,'settled')
})

test('process loss before a provider response or without any ACK keeps the full quote',async t=>{
  const {dir,db,open,receipt}=setup(t)
  db.close()
  const args=command(async(db,dir,project,permission,submit)=>{
    await submit(db,project,permission,async()=>process.exit(72),dir)
  },dir)
  assert.equal(spawnSync(process.execPath,args,{env:childEnv,timeout:20000}).status,72)
  assert.equal(existsSync(receipt),false)
  const resumed=open()
  assert.equal(recoverDispatch(resumed,dir,project,permission).state,'reserved')
  await assert.rejects(processShot(resumed,project,permission,()=>assert.fail('resubmitted'),dir),/unknown submission/)
  assert.equal(productionStats(dir,resumed).unknown,1)
  assert.equal(productionStats(dir,resumed).videoReservedFen,90)
  assert.throws(()=>resumed.accept(project,'S01',task),/signature/)
})

test('a forged exception, unrecognized summary, absent classifier or invalid task ID remains unknown',async t=>{
  const fake=Object.assign(Error(summary+' raw-private-error'),{status:422,acceptance:'not-accepted',fallbackAllowed:false})
  for(const classify of [undefined,()=>undefined,()=>{throw fake},()=>summary+' raw-private-error',()=>null]) {
    const {dir,db,receipt}=setup(t)
    let calls=0
    const send=async()=>{calls++;throw fake}
    await assert.rejects(processShot(db,project,permission,send,dir,classify),/unknown submission/)
    await assert.rejects(processShot(db,project,permission,send,dir,classify),/unknown submission/)
    assert.equal(calls,1)
    assert.doesNotMatch(readFileSync(receipt,'utf8'),/raw-private-error|HTTP|request_id/)
    const stats=productionStats(dir,db)
    assert.equal(stats.unknown,1)
    assert.equal(stats.rejected,0)
    assert.equal(stats.videoReservedFen,90)
  }
  for(const taskId of [undefined,'',0,'a'.repeat(129),'../evil','https://example.invalid']) {
    const {dir,db}=setup(t)
    await assert.rejects(processShot(db,project,permission,async()=>({taskId}),dir),/unknown submission/)
    assert.equal(db.get(project,'S01').state,'reserved')
  }
})

test('only the adapter summary is stored on rejection and no path releases or retries the slot',async t=>{
  const {dir,db,receipt}=setup(t)
  let calls=0
  const classified=Error('hidden response')
  const send=async()=>{calls++;throw classified}
  const classify=error=>error===classified?summary:undefined
  await assert.rejects(processShot(db,project,permission,send,dir,classify),/Submission rejected/)
  const item=db.get(project,'S01')
  assert.equal(item.state,'reserved')
  const status=dispatchStatus(dir,project,'S01',item)
  assert.equal(status.dispatch,'rejected')
  assert.equal(status.nextAction,'reconcile_rejection')
  assert.equal(status.summary,summary)
  assert.doesNotMatch(readFileSync(receipt,'utf8'),/hidden response/)
  assert.throws(()=>db.accept(project,'S01',task,readLocal(receipt)),/Unmatched/)
  assert.equal(recoverDispatch(db,dir,project,permission).state,'reserved')
  await assert.rejects(processShot(db,project,permission,send,dir,classify),/Submission rejected/)
  assert.equal(calls,1)
  const stats=productionStats(dir,db)
  assert.equal(stats.rejected,1)
  assert.equal(stats.unknown,0)
  assert.equal(stats.videoReservedFen,90)
  assert.equal(stats.remainingProjectFen,0)
})

test('tampering, wrong permissions, missing original key and unsafe evidence fail closed',async t=>{
  const {dir,db,open,receipt,reservation,binding,authorization}=setup(t)
  const stop=t.mock.method(db,'accept',()=>{throw Error('test interruption')})
  await assert.rejects(processShot(db,project,permission,async()=>({taskId:task}),dir),/interruption/)
  stop.mock.restore()
  const saved=readLocal(receipt)
  const recover=()=>recoverDispatch(db,dir,project,permission)
  const alter=value=>writeFileSync(receipt,JSON.stringify(value),{mode:0o600})
  for(const changes of [{taskId:'other'},{shot:'S02'},{project:'p'},{payloadHash:sha('unrelated')},
    {fen:89},{authorizationHash:sha('unknown')},{outcome:'rejected'},{started:0},{responded:0}]) {
    alter({...saved,record:{...saved.record,...changes}})
    assert.throws(recover,/signature/)
    assert.equal(db.get(project,'S01').state,'reserved')
  }
  alter({...saved,signature:'0'.repeat(128)})
  assert.throws(recover,/signature/)
  alter({...saved,extra:true})
  assert.throws(recover,/signature/)
  alter(saved)
  assert.throws(()=>recoverDispatch(db,dir,project,{...permission,requestHash:sha('other')}),/permission/)
  assert.throws(()=>db.accept(project,'S01','different',saved),/Unmatched/)
  writeFileSync(authorization,JSON.stringify({binding,permissions:[{...permission,approvalId:'changed'}]}))
  assert.throws(()=>productionStats(dir,db),/Changed dispatch authorization/)
  writeFileSync(authorization,JSON.stringify({binding,permissions:[permission]}))
  chmodSync(receipt,0o644)
  assert.throws(recover,/unsafe/)
  chmodSync(receipt,0o600)
  const foreign=open(false,join(dir,'different.sqlite'))
  foreign.bind(binding)
  assert.throws(()=>recoverDispatch(foreign,dir,project,permission),/Missing original/)
  assert.throws(()=>productionStats(dir,foreign),/without ledger/)
  await assert.rejects(processShot(foreign,project,permission,()=>assert.fail('resubmitted'),dir),/EEXIST/)
  assert.equal(foreign.get(project,'S01'),null)
  foreign.claim({project,shot:'S01',fen:90,payloadHash:permission.payloadHash})
  assert.throws(()=>recoverDispatch(foreign,dir,project,permission),/without original verification key/)
  rmSync(reservation)
  assert.throws(recover,/Missing dispatch reservation/)
  symlinkSync(receipt,reservation)
  assert.throws(recover,/unsafe/)
})

test('duplicates on two clients make only one call, and shots cannot reuse another provider ID or proof',async t=>{
  const {dir,db,open,receipt}=setup(t,[permission,second])
  const other=open()
  let calls=0
  const send=async()=>{
    calls++
    await assert.rejects(processShot(other,project,permission,send,dir),/unknown submission/)
    return {taskId:task}
  }
  await processShot(db,project,permission,send,dir)
  assert.equal(calls,1)
  await assert.rejects(processShot(other,project,second,async()=>({taskId:task}),dir),/UNIQUE/)
  assert.equal(db.get(project,'S02').state,'reserved')
  assert.equal(productionStats(dir,db).duplicateProviderIds,1)
  assert.throws(()=>recoverDispatch(db,dir,project,second),/UNIQUE/)
  writeFileSync(join(dir,'private/S02.dispatch.json'),readFileSync(receipt))
  assert.throws(()=>recoverDispatch(db,dir,project,second),/signature/)
})

test('an unresolved first shot prevents a second signed claim on another client',async t=>{
  const {dir,db,open}=setup(t,[permission,second])
  const other=open()
  let calls=0
  await assert.rejects(processShot(db,project,permission,async()=>{calls++;throw Error('lost')},dir),/unknown/)
  await assert.rejects(processShot(other,project,second,async()=>{calls++;return {taskId:task}},dir),/Unresolved/)
  assert.equal(calls,1)
  assert.equal(db.get(project,'S02'),null)
  assert.equal(productionStats(dir,db).unsubmittedVideoFen,150)
})

test('stats with no ledger, unfinished orders, old orders, and external costs counted once',async t=>{
  const {dir,db}=setup(t,[permission,second])
  let result=productionStats(dir,null)
  assert.equal(result.notSubmitted,2)
  assert.equal(result.unsubmittedVideoFen,240)
  assert.equal(result.firstSubmitAt,null)
  assert.equal(result.localTotalFen,70)
  assert.equal(result.remainingFen,240)
  await processShot(db,project,permission,async()=>({taskId:task}),dir)
  assert.throws(()=>productionStats(dir,null),/without ledger/)
  db.settle(project,'S01',90,sha('media'))
  result=productionStats(dir,db)
  assert.equal(result.unsubmittedVideoFen,150)
  assert.equal(result.remainingFen,150)
  assert.equal(result.elapsedMs,null)
  db.claim({project,shot:'S02',payloadHash:second.payloadHash,fen:150})
  assert.equal(productionStats(dir,db).unknown,1)
  db.accept(project,'S02','v1')
  assert.equal(recoverDispatch(db,dir,project,second).taskId,'v1')
  result=productionStats(dir,db)
  assert.equal(result.accepted,1)
  assert.equal(result.settled,1)
  assert.equal(result.videoReservedFen,150)
  assert.equal(result.remainingFen,0)
  assert.equal(result.localTotalFen,310)
  db.settle(project,'S02',150,sha('other media'))
  result=productionStats(dir,db)
  assert.equal(result.settled,2)
  assert.equal(result.videoSettledFen,240)
  assert.equal(result.videoReservedFen,0)
  assert.equal(result.firstSubmitAt,null)
  assert.equal(result.elapsedMs,null)
  // A new pinned project must not be able to pass an unsigned v1-style charge off as its own.
  immutable(join(dir,'private/input-pin.json'),{schema:'edit-mini/input-v1'})
  assert.throws(()=>productionStats(dir,db),/without original verification key/)
})

test('invalid paths, unauthorized shots and missing production directory cannot reach submit',async t=>{
  const {dir,db}=setup(t)
  let calls=0
  const send=async()=>{calls++}
  await assert.rejects(processShot(db,project,permission,send))
  await assert.rejects(processShot(db,project,{...permission,shotId:'../S01'},send,dir))
  await assert.rejects(processShot(db,project,{...permission,fen:60},send,dir))
  await assert.rejects(processShot(db,'other',permission,send,dir))
  assert.equal(calls,0)
  assert.equal(db.get(project,'S01'),null)
})

// Optional integration uses Edit's production adapter, offline fake responses and a disposable DB.
// The adapter's WeakMap necessarily lives in the same process as our error classifier.
const edit=resolve(process.env.EDIT_ROOT??join(import.meta.dirname,'../edit'))
test('Edit adapter marks 422 on current Edit only, never a 503 or forged 422',
  {skip:!existsSync(join(edit,'node_modules/tsx/package.json'))},t=>{
    const jobs=[422,503,0].map(status=>({status,dir:setup(t).dir}))
    const body=`
      import assert from 'node:assert/strict'
      import { readFileSync } from 'node:fs'
      import { join } from 'node:path'
      globalThis.fetch=async()=>assert.fail('unexpected network')
      const {Ledger}=await import(${JSON.stringify(new URL('./ledger.mjs',import.meta.url).href)})
      const {dispatchStatus,processShot}=await import(${JSON.stringify(new URL('./dispatch.mjs',import.meta.url).href)})
      const {verifyCheckout}=await import(${JSON.stringify(new URL('./studio.mjs',import.meta.url).href)})
      const trusted=verifyCheckout()==='${currentEdit}'
      const {buildVideoGenPool,happyWanRejectionSummary}=await import('./apps/server/src/video/gen/providers.ts')
      assert.equal(typeof happyWanRejectionSummary==='function',trusted)
      const provider=buildVideoGenPool({env:{HAPPYWAN_WORKSPACE_ID:'offline-test',DASHSCOPE_API_KEY:'synthetic-offline'}}).get('happywan')
      const req={prompt:'offline fixture',estimatedUnits:3,params:{
        durationSec:3,aspectRatio:'9:16',resolution:'480p',providerModel:'happywan'}}
      for(const {status,dir} of ${JSON.stringify(jobs)}) {
        const db=new Ledger(join(dir,'ledger.sqlite'))
        let calls=0
        try {
          globalThis.fetch=async(url,options)=>{
            calls++
            assert.equal(options.method,'POST')
            if(!status) throw Error(${JSON.stringify(summary)})
            return new Response(JSON.stringify({code:'BadRequest',request_id:'${id}',message:'private-body'}),{status})
          }
          const submit=()=>processShot(db,'${project}',${JSON.stringify(permission)},()=>provider.submit(req),dir,happyWanRejectionSummary)
          await assert.rejects(submit,trusted && status===422?/Submission rejected/:/unknown submission/)
          await assert.rejects(submit,trusted && status===422?/Submission rejected/:/unknown submission/)
          assert.equal(calls,1)
          const item=db.get('${project}','S01')
          assert.equal(item.state,'reserved')
          const info=dispatchStatus(dir,'${project}','S01',item)
          assert.equal(info.dispatch,trusted && status===422?'rejected':'unknown')
          assert.equal(info.summary,trusted && status===422?${JSON.stringify(summary)}:undefined)
          assert.doesNotMatch(readFileSync(join(dir,'private/S01.dispatch.json'),'utf8'),/BadRequest|private-body|synthetic-offline/)
        } finally { db.close() }
      }
    `
    const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',body],
      {cwd:edit,encoding:'utf8',timeout:45000,env:childEnv})
    if(child.error) throw child.error
    assert.equal(child.status,0,child.stderr)
  })

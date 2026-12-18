import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { appendRevision, assertUnlocked, checkBudget, currentDraft, currentEdit, immutable, progress, withTaskLock } from './revisions.mjs'
import { sha } from './plan.mjs'

const sample=JSON.parse(readFileSync(new URL('./example.json',import.meta.url)))
function fixture(t,extra={}) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'mini-revisions-')))
  t.after(()=>rmSync(dir,{recursive:true}))
  mkdirSync(join(dir,'private'),{mode:0o700})
  const files={}
  for(const [key,value] of Object.entries({'brief.json':{...sample,...extra},'route.json':{},'facts.json':{},'private/authority.json':{}})) {
    immutable(join(dir,key),value)
    files[key]=sha(readFileSync(join(dir,key)))
  }
  immutable(join(dir,'private/input-pin.json'),{schema:'edit-mini/input-v1',editRevision:currentEdit,files})
  return dir
}

test('a revision is a bounded delta against an immutable draft, never a replacement grant',t=>{
  const dir=fixture(t)
  const state=currentDraft(dir)
  const change={digest:state.previous,patch:{S02:{scene:'白瓷台面'}},reason:'换场地'}
  for(const patch of [{},{S03:{line:null}},{S02:{cast:true}},{S02:{action:''}},
    {S01:{taskCapFen:0}},{S01:{line:null}},{S02:{line:'过长'.repeat(100)}}]) {
    assert.throws(()=>appendRevision(dir,state,{...change,patch}))
  }
  assert.throws(()=>appendRevision(dir,state,{...change,project:'different'}))
  const row=appendRevision(dir,state,change)
  assert.throws(()=>appendRevision(dir,state,change),/stale/)
  const next=currentDraft(dir)
  assert.equal(next.raw.beats[1].scene,'白瓷台面')
  assert.equal(next.revision,1)
  assert.equal(next.previous,row.hash)
  assert.deepEqual(state.raw,sample)
  const log=join(dir,'private/revisions/00000001.json')
  writeFileSync(log,JSON.stringify({...row,reason:'changed'}))
  assert.throws(()=>currentDraft(dir),/chain/)
  rmSync(log)
  progress(dir,{revision:1,stage:'prepared'})
  assert.throws(()=>currentDraft(dir),/missing draft/)
})

test('product copy, original authority, fixed checkout, G7 and evidence are protected',t=>{
  const dir=fixture(t,{product:'test',approvedLines:[sample.beats[1].line,'另一条已核准台词']})
  const state=currentDraft(dir)
  assert.throws(()=>appendRevision(dir,state,{digest:state.previous,patch:{S02:{line:'另一条已核准台词'}},reason:'测试'}),/product line/)
  for(const f of ['g7.json','production-shots.json','authorization-receipt.json','private/S01.reservation.json']) {
    immutable(join(dir,f),{})
    assert.throws(()=>assertUnlocked(dir),/locked/)
    rmSync(join(dir,f))
  }
  writeFileSync(join(dir,'private/authority.json'),'{}')
  assert.throws(()=>currentDraft(dir),/changed project input/)
})

test('concurrent writers cannot both proceed, releasing a failed operation permits later recovery',async t=>{
  const dir=fixture(t)
  await assert.rejects(withTaskLock(dir,async()=>{
    await assert.rejects(withTaskLock(dir,async()=>assert.fail('double writer')),/busy/)
    throw Error('interrupted')
  }),/interrupted/)
  assert.equal(await withTaskLock(dir,async()=>7),7)
  symlinkSync(dir,join(dir,'private/revisions'))
  assert.throws(()=>currentDraft(dir),/private directory/)
})

test('the image allocation and pending external charges cannot also fund a video',()=>{
  const owner={capFen:900,imageCapFen:500,otherFen:1600,taskCapFen:3000}
  assert.equal(checkBudget(owner).imageCapFen,500)
  for(const patch of [{imageCapFen:501},{otherFen:-1},{taskCapFen:3001},{imageCapFen:null},{capFen:1001},{capFen:1.1}]) {
    assert.throws(()=>checkBudget({...owner,...patch}),/budget/)
  }
})

// Run only in a temporary project with a synthetic reviewer, fake workspace and no provider secrets.
// Each real Edit compilation is offline. The fixture never imports a client with live credentials.
async function exercise(mini,sample,assert,fs,path,os) {
  const {join}=path
  const {readFileSync,writeFileSync,existsSync}=fs
  const {main,savedRun,verifyRecoveryScope}=await import(mini+'/service.mjs')
  const {init}=await import(mini+'/init.mjs')
  const {currentEdit}=await import(mini+'/revisions.mjs')
  const {verifyCheckout}=await import(mini+'/studio.mjs')
  process.umask(0o077)
  globalThis.fetch=async()=>assert.fail('unexpected network')
  const root=fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(),'mini-native-revise-')))
  const dir=join(root,'job'),authority=join(root,'authority.json'),brief=join(root,'brief.json')
  const save=(p,v)=>writeFileSync(p,JSON.stringify(v),{mode:0o600})
  const read=p=>JSON.parse(readFileSync(p))
  const patch=join(root,'patch.json')
  const reviewed=(preview,bad)=>{
    const form=read(preview.form)
    const {shots}=read(preview.file)
    form.reviewer='synthetic-offline-unit-test'
    for(const key of ['facts','theme','requirements','continuity','delivery']) {
      form[key]={pass:true,reason:'仅用于离线验证交接行为的合成测试'}
    }
    for(const [i,row] of form.shots.entries()) {
      const fields=shots[i].fields
      row.commonSense=[{field:'action',evidence:fields.action,expectation:'模拟测试中水滴受重力向下落',verdict:'plausible'}]
      for(const c of row.checks) {
        c.field=form.questions[c.id].fields[0]
        c.evidence=fields[c.field]
        c.pass=true
        if(bad && i===1 && c.id==='SQ4_LIGHT_COLOR') {
          Object.assign(c,{pass:false,failureCode:'SYNTHETIC_BAD_LIGHT',repair:'修正测试中的光照描述。'})
        }
      }
    }
    save(preview.review,form)
  }
  try {
    const intent='仅做14秒虚构茶杯场景的离线合成测试。'
    save(authority,{uid:process.getuid(),projectId:'offline-revision-test',intent,authority:'仅离线测试，禁止真实生成',
      capFen:420,imageCapFen:30,otherFen:50,taskCapFen:500,expiresAt:new Date(Date.now()+600000).toISOString()})
    save(brief,{...sample,intent,...(verifyCheckout()===currentEdit ? {scene:'茶园和茶室',location:'虚构山村'} : {})})
    init({dir,authority,brief})
    assert.equal((await main('status',dir)).stage,'initialized')
    const a=await main('prepare',dir)
    assert.equal((await main('resume',dir,a.digest)).digest,a.digest)
    reviewed(a,true)
    await assert.rejects(main('check',dir),/G6 rejected/)
    const status=await main('status',dir)
    assert.equal(status.stage,'g6_rejected')
    assert.equal(status.last.report.shotOutcomes[1].shotId,'S02')
    assert.ok(status.last.report.shotOutcomes[1].findingCodes.length)
    assert.ok(!existsSync(join(dir,'g7.json')))
    save(patch,{digest:a.digest,patch:{S02:{scene:'窗边的白瓷台面'}},reason:'核对场景变化'})
    const b=await main('revise',dir,patch)
    assert.notEqual(a.digest,b.digest)
    assert.deepEqual(b.changedShots,['S02'])
    assert.equal(read(b.comparison).shots[0].advisory.from,a.digest)
    assert.ok(read(b.form).shots.every(s=>s.checks.every(c=>c.pass===null)))
    await assert.rejects(main('revise',dir,patch),/stale/)
    await assert.rejects(main('resume',dir,a.digest),/stale/)
    await assert.rejects(main('first',dir,a.digest),/exact reviewed digest/)
    save(patch,{digest:b.digest,patch:{S02:{line:'喝茶。'}},reason:'核对跨镜时长'})
    const c=await main('revise',dir,patch)
    assert.deepEqual(c.changedShots,['S01','S02'])
    assert.ok(read(c.comparison).shots[0].changes.includes('timing'))
    assert.deepEqual(read(c.file).shots.map(s=>s.seconds),[9,5])
    save(patch,{digest:c.digest,patch:{S02:{action:'茶汤落下，沿着杯壁泛起涟漪'}},reason:'核对动作连续性'})
    let d=await main('revise',dir,patch)
    assert.ok(read(d.comparison).shots[0].changes.includes('continuity'))
    const stats=(await main('stats',dir)).preparation
    assert.equal(stats.recordedRevisions,4)
    assert.equal(stats.preparedRevisions,4)
    assert.equal(stats.reviewRejections,1)
    assert.equal(stats.changedShotReviews,5)
    let rights, grant
    if(verifyCheckout()===currentEdit) {
      const {sceneCommand}=await import(mini+'/scene.mjs')
      const {root:inbox,shotIds,requestSha256}=await sceneCommand('init',dir)
      await assert.rejects(main('prepare',dir),/SCENE_APPROVAL_REQUIRED/)
      assert.equal((await main('status',dir)).stage,'scene_required')
      const {load}=await import(mini+'/studio.mjs')
      const {sceneInventoryFixture}=await load('packages/video-studio/src/scene-archive.fixture')
      const inventory=join(inbox,'inventory.json')
      const scope=read(inventory).scope
      const fixture=sceneInventoryFixture(root,{...scope,shotIds},['S02'])
      fs.copyFileSync(join(fixture.root,'source.png'),join(inbox,'source.png'))
      rights=join(inbox,'rights.json')
      grant=fixture.grant
      save(rights,grant)
      save(inventory,{...fixture.draft,requestSha256})
      const preview=await sceneCommand('preview',dir)
      assert.ok(preview.ready)
      await sceneCommand('lock',dir,'--expect',preview.selectionSha256)
      const prior=read(d.file)
      d=await main('prepare',dir)
      const current=read(d.file)
      assert.deepEqual(current.shots.map(s=>s.images.length),[0,1])
      assert.equal(current.shots[0].payloadHash,prior.shots[0].payloadHash)
      assert.notEqual(current.shots[1].payloadHash,prior.shots[1].payloadHash)
      assert.equal(current.sceneArchiveSha256,(await sceneCommand('verify',dir)).sha256)
    }
    reviewed(d,false)
    // Deny issuance after G7, then resume the exact original candidate without dispatch.
    process.env.HAPPYWAN_PROJECT_CAP_CNY='0'
    await assert.rejects(main('check',dir),e=>!e.message.includes('G6 rejected'))
    assert.equal((await main('status',dir)).stage,'g7_locked')
    assert.equal(existsSync(join(dir,'authorization-receipt.json')),false)
    const decision=read(join(dir,'g7.json'))
    fs.unlinkSync(join(dir,'production-shots.json'))
    delete process.env.HAPPYWAN_PROJECT_CAP_CNY
    await assert.rejects(main('revise',dir,patch),/locked/)
    await assert.rejects(main('resume',dir,c.digest),/stale/)
    const receipt=await main('resume',dir,d.digest)
    assert.equal(receipt.binding.otherFen,80)
    assert.equal(receipt.permissions.length,2)
    const scope=savedRun(dir)
    assert.equal(scope.editRevision,verifyCheckout())
    assert.match(scope.providerWorkspaceSha256,/^[0-9a-f]{64}$/)
    verifyRecoveryScope(scope,scope.editRevision)
    assert.throws(()=>verifyRecoveryScope(scope,'0'.repeat(40)),/revision or provider workspace/)
    process.env.HAPPYWAN_WORKSPACE_ID='other-test-workspace'
    assert.throws(()=>verifyRecoveryScope(scope,scope.editRevision),/revision or provider workspace/)
    process.env.HAPPYWAN_WORKSPACE_ID='offline-test-only'
    assert.deepEqual(read(join(dir,'g7.json')),decision)
    assert.deepEqual(read(join(dir,'production-shots.json')),decision.source)
    assert.deepEqual(await main('check',dir),receipt)
    if(rights) {
      assert.equal(decision.source.shots[1].sceneReference.sha256,read(d.file).shots[1].images[0].sha256)
      save(rights,{...grant,evidenceId:'changed-test-grant'})
      await assert.rejects(main('check',dir),/SCENE_RIGHTS_CHANGED/)
    }
    assert.ok(!fs.readdirSync(join(dir,'private')).some(f=>f.includes('reservation')))
    assert.equal(read(join(dir,'brief.json')).beats[1].line,sample.beats[1].line)
    assert.equal(existsSync(join(dir,'S01.mp4')),false)
    if(rights) {
      // All transport, media and accounts below are temporary fixtures. No live credentials.
      save(rights,grant)
      const {syncBuiltinESMExports}=await import('node:module')
      const {execFileSync}=await import('node:child_process')
      const {reviewedSources}=await import(mini+'/task-post.mjs')
      const {Ledger,ledgerPath}=await import(mini+'/ledger.mjs')
      const info=os.userInfo()
      os.userInfo=()=>({...info,homedir:root})
      syncBuiltinESMExports()
      assert.equal(ledgerPath(),join(root,'.workloom/edit-mini/ledger.sqlite'))
      process.env.DASHSCOPE_API_KEY='offline-fixture'
      const shots=read(d.file).shots
      const posts=[],polls=[]
      let interrupted=true
      globalThis.fetch=async(url,options)=>{
        if(options.method==='POST') {
          const body=JSON.parse(options.body)
          const shot=shots[posts.length]
          assert.equal(body.input.prompt,shot.text)
          assert.deepEqual(body.parameters,shot.parameters)
          assert.equal(body.input.media?.length??0,posts.length)
          posts.push(shot.shotId)
          return Response.json({output:{task_id:'test-'+shot.shotId}})
        }
        const id=url.split('/').at(-1), shotId=id.slice(5)
        const shot=shots.find(s=>s.shotId===shotId)
        assert.ok(shot && posts.includes(shotId))
        if(options.method==='GET') {
          polls.push(shotId)
          if(interrupted) throw Error('stop test after acceptance')
          return Response.json({output:{task_status:'SUCCEEDED',task_id:id,video_url:'https://test.aliyuncs.com/'+id},
            usage:{output_video_duration:shot.seconds,SR:480,fps:24}})
        }
        assert.equal(url,'https://test.aliyuncs.com/'+id)
        const file=join(root,id+'.mp4')
        execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=green:s=480x854:r=24:d='+shot.seconds,
          '-f','lavfi','-i','sine=d='+shot.seconds,'-c:v','libx264','-preset','ultrafast','-c:a','aac',file],
          {env:{PATH:process.env.PATH},timeout:30000})
        return new Response(readFileSync(file))
      }
      assert.equal((await main('resume',dir,d.digest)).stage,'authorized')
      await assert.rejects(main('first',dir,d.digest),/stop test after acceptance/)
      assert.equal((await main('status',dir))[0].state,'accepted')
      interrupted=false
      process.env.HAPPYWAN_WORKSPACE_ID='other-test-workspace'
      await assert.rejects(main('recover',dir),/provider workspace changed/)
      process.env.HAPPYWAN_WORKSPACE_ID='offline-test-only'
      const recovered=await main('resume',dir,d.digest)
      assert.equal(recovered.length,1)
      assert.deepEqual(posts,['S01'])
      const completed=await main('run',dir,d.digest)
      assert.equal(completed.length,2)
      assert.deepEqual(await main('run',dir,d.digest),completed)
      assert.deepEqual(posts,['S01','S02'])
      assert.deepEqual(polls,['S01','S01','S02'])
      const totals=await main('stats',dir)
      assert.equal(totals.settled,2)
      assert.equal(totals.localTotalFen,500)
      assert.equal(totals.videoReservedFen,0)
      assert.equal(totals.duplicateProviderIds,0)
      const db=new Ledger(ledgerPath(),{readOnly:true})
      try {
        const clips=completed.map(({shotId,sha256,seconds})=>({file:join(dir,shotId+'.mp4'),shotId,sha256,seconds}))
        const captions=[{shotId:'S02',text:'喝茶。',start:10,end:12}]
        assert.equal(reviewedSources({clips,captions},dir,db).digest,d.digest)
        captions[0].text='喝水。'
        assert.throws(()=>reviewedSources({clips,captions},dir,db),/Caption source mismatch/)
      } finally { db.close() }
    }
  } finally { fs.rmSync(root,{recursive:true}) }
}

const edit=resolve(process.env.EDIT_ROOT??join(import.meta.dirname,'../edit'))
test('real Edit preview, G6 rejection, scene/timing/continuity diffs and G7 to G8 recovery with offline dispatch and post',
  {skip:!existsSync(join(edit,'node_modules/tsx/package.json'))},()=>{
    const body='import assert from "node:assert/strict";import fs from "node:fs";import path from "node:path";import os from "node:os";'+
      'await ('+exercise.toString()+')('+JSON.stringify(import.meta.dirname)+','+JSON.stringify(sample)+',assert,fs,path,os)'
    const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',body],{
      cwd:edit,timeout:120000,encoding:'utf8',
      env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,HAPPYWAN_WORKSPACE_ID:'offline-test-only'}
    })
    if(child.error) throw child.error
    assert.equal(child.status,0,child.stderr)
  })

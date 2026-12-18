import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Temporary fiction, synthetic review, no provider credentials. Stop at G7.
// The preview fixture deliberately lacks the fields needed to issue a grant.
async function exercise(mini,assert,fs,path,os) {
  process.umask(0o077)
  globalThis.fetch=async()=>assert.fail('unexpected network')
  const {join}=path
  const {main}=await import(mini+'/service.mjs')
  const {init}=await import(mini+'/init.mjs')
  const {prepare,approve,verifyMotionReview}=await import(mini+'/studio.mjs')
  const {currentDraft,withTaskLock}=await import(mini+'/revisions.mjs')
  const {fingerprint,plan}=await import(mini+'/plan.mjs')
  const root=fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(),'mini-motion-workflow-')))
  const dir=join(root,'job'),brief=join(root,'brief.json'),authority=join(root,'authority.json')
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'))
  const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data),{mode:0o600})
  const inspect=preview=>{
    const candidate=read(preview.file)
    const form=read(preview.form)
    const {shots,motion}=candidate
    assert.equal(preview.digest,fingerprint(candidate))
    assert.equal(form.digest,preview.digest)
    assert.equal(motion.digest,plan(currentDraft(dir).raw).motion.digest)
    assert.equal(motion.advice.motionDigest,motion.digest)
    assert.equal(motion.edit,fingerprint({...motion.advice,shots:shots.map(s=>s.technique)}))
    assert.equal(shots.length,3)
    assert.ok(shots.some(s=>s.technique.instruction))
    for(const [i,s] of shots.entries()) {
      const q=form.shots[i]
      assert.equal(q.shotId,s.shotId)
      assert.equal(q.payloadHash,s.payloadHash)
      assert.equal(q.motion.digest,motion.digest)
      assert.equal(q.motion.pass,null)
      assert.equal(q.motion.evidence,'')
      assert.equal(q.motion.previousLanding,shots[i-1]?.motion.landing??null)
      assert.equal(q.motion.nextOpening,shots[i+1]?.motion.opening??null)
      assert.ok(q.checks.every(item=>item.pass===null))
      for(const [key,base] of Object.entries(s.motion.fields)) {
        const value=key==='director_instruction' && s.technique.instruction ? base+'。'+s.technique.instruction : base
        assert.equal(s.fields[key],value)
        assert.ok(s.text.includes(value))
      }
    }
    return candidate
  }
  const opinion=preview=>{
    const form=read(preview.form)
    const {shots}=read(preview.file)
    form.reviewer='synthetic-motion-offline-test'
    for(const key of ['facts','theme','requirements','continuity','delivery']) {
      form[key]={pass:true,reason:'仅用于验证离线模拟审稿流程'}
    }
    for(const [i,row] of form.shots.entries()) {
      const fields=shots[i].fields
      Object.assign(row.motion,{pass:true,evidence:fields.timeline,reason:'仅在本地测试时窗和切点绑定'})
      row.commonSense=[{field:'action',evidence:fields.action,expectation:'测试茶汤和水汽的物理变化',verdict:'plausible'}]
      for(const c of row.checks) {
        c.field=form.questions[c.id].fields[0]
        c.evidence=fields[c.field]
        c.pass=true
      }
    }
    return form
  }
  const revise=(digest,patch)=>{
    const file=join(root,'patch.json')
    save(file,{digest,patch,reason:'只调整镜内的移焦时窗'})
    return main('revise',dir,file)
  }
  const review=(preview,form)=>withTaskLock(dir,async()=>{
    save(preview.review,form)
    return approve(await prepare(dir))
  })
  const focus={mode:'hold',focus:{from:'杯沿',to:'茶壶'},window:[24,48]}
  const fixture={
    intent:'虚构茶室的十五秒空镜，仅供本地测试。',style:'清晨写实，温暖柔和的自然光',seconds:15,
    motion:{genre:'product',shots:{S01:{mode:'hold',locked:true},S02:focus,S03:{mode:'hold'}}},
    beats:[
      {subject:'白瓷杯',cast:false,scene:'茶室窗边的木桌',action:'一颗水珠沿杯壁落到桌面',line:null},
      {subject:'杯沿与茶壶',cast:false,scene:'白杯后方有一把茶壶',action:'壶口冒出淡淡蒸汽',line:null},
      {subject:'茶汤里的茶叶',cast:false,scene:'窗边白瓷杯内',action:'茶叶在水中慢慢舒展',line:null}
    ]
  }
  try {
    save(brief,fixture)
    save(authority,{uid:process.getuid(),projectId:'offline-motion-test',intent:fixture.intent,
      authority:'合成预览测试，禁止真实生成',capFen:450})
    const route=init({brief,authority,dir})
    assert.equal(route.previewOnly,true)
    assert.equal(route.paidCalls,0)
    const a=await main('prepare',dir)
    const before=inspect(a)
    assert.equal(before.shots[0].technique.instruction,'')
    assert.equal((await main('resume',dir,a.digest)).digest,a.digest)
    const original=opinion(a)
    verifyMotionReview(before,original)
    for(const [i,edit] of [
      [0,row=>delete row.motion],
      [1,row=>delete row.motion.digest],
      [1,row=>row.motion.digest='0'.repeat(64)],
      [2,row=>row.motion.pass=false],
      [1,row=>row.motion.nextOpening='别处的开场'],
      [0,row=>row.motion.evidence='0秒至0'],
      [2,row=>row.motion.evidence='其他镜头的错误证据']
    ]) {
      const bad=structuredClone(original)
      edit(bad.shots[i])
      assert.throws(()=>verifyMotionReview(before,bad),new RegExp('S0'+(i+1)))
    }
    const missing=structuredClone(original)
    delete missing.shots[1].motion.digest
    await assert.rejects(review(a,missing),/Motion and cut review.*S02/)
    assert.equal(fs.existsSync(join(dir,'g7.json')),false)
    const patch={S02:{motion:{...focus,window:[36,72]}}}
    await assert.rejects(revise(undefined,patch),/stale revision digest/)
    await assert.rejects(revise(a.digest,{S01:{motion:{mode:'push'}}}),/locked motion S01/)
    await assert.rejects(revise(a.digest,{S01:{framing:'近景'}}),/locked motion S01/)
    await withTaskLock(dir,async()=>assert.rejects(revise(a.digest,patch),/Task busy/))
    assert.equal(currentDraft(dir).revision,0)
    const b=await revise(a.digest,patch)
    const after=inspect(b)
    assert.notEqual(a.digest,b.digest)
    assert.notEqual(before.motion.digest,after.motion.digest)
    assert.deepEqual(b.changedShots,['S01','S02','S03'])
    const changes=read(b.comparison).shots
    assert.ok(changes.every(s=>s.requiresReview && !s.advisory))
    for(const i of [0,2]) {
      assert.deepEqual(changes[i].changes,['continuity'])
      assert.equal(before.shots[i].payloadHash,after.shots[i].payloadHash)
    }
    assert.ok(['request','contract','motion'].every(k=>changes[1].changes.includes(k)))
    assert.notEqual(before.shots[1].payloadHash,after.shots[1].payloadHash)
    assert.deepEqual(after.shots[1].motion.beats.find(b=>b.phase==='move').frames,[36,72])
    assert.deepEqual(currentDraft(dir).raw.beats,fixture.beats)
    assert.deepEqual(read(join(dir,'brief.json')),fixture)
    assert.deepEqual(read(a.file),before)
    await assert.rejects(revise(a.digest,patch),/stale revision digest/)
    await assert.rejects(main('resume',dir,a.digest),/stale resume digest/)
    const latest=opinion(b)
    const stale=structuredClone(latest)
    stale.shots[2].motion.digest=before.motion.digest
    await assert.rejects(review(b,stale),/Motion and cut review.*S03/)
    assert.equal(fs.existsSync(join(dir,'g7.json')),false)
    await review(b,latest)
    const decision=read(join(dir,'g7.json'))
    assert.equal(decision.digest,b.digest)
    assert.equal(decision.reviewSha256,fingerprint(latest))
    assert.equal((await main('status',dir)).stage,'g7_locked')
    await assert.rejects(revise(b.digest,patch),/locked project/)
    assert.deepEqual(read(join(dir,'g7.json')),decision)
    for(const file of ['private/scope.json','authorization-receipt.json','private/S01.reservation.json','S01.mp4']) {
      assert.equal(fs.existsSync(join(dir,file)),false)
    }
  } finally { fs.rmSync(root,{recursive:true}) }
}

const edit=resolve(process.env.EDIT_ROOT??(existsSync('packages/video-studio/src/vendor-compat.ts')
  ? process.cwd() : join(import.meta.dirname,'../edit')))
test('Edit motion workflow rechecks both cuts, binds evidence and preserves the frozen draft without dispatch',
  {skip:existsSync(join(edit,'node_modules/tsx/package.json'))?false:'Set EDIT_ROOT to the pinned Edit checkout with its dependencies'},()=>{
    const source='import assert from "node:assert/strict";import fs from "node:fs";import path from "node:path";import os from "node:os";'+
      'await ('+exercise.toString()+')('+JSON.stringify(import.meta.dirname)+',assert,fs,path,os)'
    const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',source],{
      cwd:edit,encoding:'utf8',timeout:120000,env:{PATH:process.env.PATH,HOME:process.env.HOME,
        TMPDIR:process.env.TMPDIR,TSX_DISABLE_CACHE:'1',HAPPYWAN_WORKSPACE_ID:'offline-test-only'}
    })
    if(child.error) throw child.error
    assert.equal(child.status,0,child.stderr)
  })

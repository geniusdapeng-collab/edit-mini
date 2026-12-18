import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { plan } from './plan.mjs'
import { currentEdit } from './revisions.mjs'
import { enrichMotion } from './motion-edit.mjs'

const bird={subject:'白鹭',scene:'近处芦苇，远处江岸',action:'白鹭向右飞过水面',cast:false,line:null}
const sample={intent:'介绍水鸟',style:'纪实，宁静',motion:{},seconds:5,beats:[bird]}

test('motion advice cannot use another Edit pin or silently upgrade a legacy draft',async()=>{
  await assert.rejects(enrichMotion(sample,plan(sample).shots,'0'.repeat(40)),/REVISION_MISMATCH/)
  const {motion,...legacy}=sample
  await assert.rejects(enrichMotion(legacy,plan(legacy).shots,currentEdit),/STALE_PLAN/)
})

test('missing, duplicate, edited and mismatched plans fail before loading Edit',async()=>{
  const {shots}=plan(sample)
  for(const invalid of [[],[...shots,...shots],[{...shots[0],seconds:6}],
    [{...shots[0],motion:{...shots[0].motion,direction:'left'}}]]) {
    await assert.rejects(enrichMotion(sample,invalid,currentEdit),/STALE_PLAN/)
  }
  await assert.rejects(enrichMotion({...sample,seconds:7},shots,currentEdit),/STALE_PLAN/)
})

async function exercise(mini,sample,assert) {
  globalThis.fetch=async()=>assert.fail('unexpected network')
  const {plan,expand}=await import(mini+'/plan.mjs')
  const {currentEdit}=await import(mini+'/revisions.mjs')
  const {enrichMotion}=await import(mini+'/motion-edit.mjs')
  const {cinematicSkillHash}=await import('./packages/video-studio/src/cinematic-skill-policy.ts')
  const bird=sample.beats[0]
  const inspect=async brief=>{
    const p=plan(brief)
    assert.equal(p.ready,true)
    const input=structuredClone({brief,shots:p.shots})
    const report=await enrichMotion(brief,p.shots,currentEdit)
    assert.deepEqual({brief,shots:p.shots},input)
    assert.equal(report.schema,'edit-mini/motion-edit-v1')
    assert.equal(report.editRevision,currentEdit)
    assert.equal(report.motionDigest,p.motion.digest)
    assert.match(report.registryHash,/^[a-f0-9]{64}$/)
    assert.deepEqual(report,JSON.parse(JSON.stringify(report)))
    assert.doesNotMatch(JSON.stringify(report),/\/Users\/|\/tmp\/|\d{4}-\d\d-\d\dT\d\d:/u)
    assert.equal(report.rhythm.plan.totalSeconds,brief.seconds)
    assert.equal(report.rhythm.status,'unverified')
    assert.equal(report.rhythm.evidence.timeline,'declared')
    assert.equal(report.rhythm.evidence.beatAlignment,'unverified')
    assert.equal(report.shots.length,p.shots.length)
    for(const [i,row] of report.shots.entries()) {
      const shot=p.shots[i]
      assert.equal(row.shotId,shot.id)
      assert.equal(row.selectorCalled,false)
      assert.ok(['host-deterministic','no-candidates'].includes(row.router))
      assert.equal(row.directiveHash,cinematicSkillHash(row.directives))
      assert.ok(row.reason)
      if(!row.instruction) continue
      assert.ok(row.directives.some(d=>d.domain==='cinematography' && d.techniqueHash===row.techniqueHash &&
        d.instruction.startsWith(row.instruction)))
      assert.deepEqual(row.violations,[])
      assert.deepEqual(row.conflicts,[])
      assert.match(row.instruction,/^[^。]+。$/u)
      if(shot.card.cast) continue
      const before=expand(shot,brief.style,null,[],brief)
      assert.deepEqual(expand(shot,brief.style,null,[],brief,row.instruction),{
        ...before,director_instruction:before.director_instruction+'。'+row.instruction})
    }
    return report
  }

  const moves=['固定机位','缓慢推近','拉远','向右横移','向右跟拍','向上仰摇','向右平摇','轻轻抖动']
  const brief={...sample,seconds:40,beats:moves.map(camera=>({...bird,framing:'全景，匾额不特写',camera}))}
  const [one,two]=await Promise.all([inspect(brief),inspect(brief)])
  assert.equal(JSON.stringify(one),JSON.stringify(two))
  assert.equal(one.scenePolicy.status,'not_applicable')
  assert.ok(one.shots.every(s=>s.scale.original==='FS' && s.scale.source==='authored'))
  assert.ok(one.scaleRhythm.issues.some(i=>i.type==='monotony'))
  assert.ok(one.rhythm.issues.some(i=>i.code==='RHYTHM_FLAT_DURATION'))
  assert.deepEqual(one.rhythm.plan.cutTimesSeconds,[5,10,15,20,25,30,35])
  assert.match(one.shots[0].instruction,/边缘|边沿/u)
  assert.match(one.shots[1].instruction,/前推|推进/u)
  assert.match(one.shots[2].instruction,/拉远|拉开/u)
  assert.match(one.shots[3].instruction,/横移/u)
  assert.equal(one.shots[7].instruction,'')

  const mixed={...sample,seconds:25,style:'清新自然',character:'hero',
    motion:{shots:{S02:{focus:{from:'盖碗',to:'茶壶'},window:[36,66]},S04:{locked:true}}},
    beats:[
      {cast:true,subject:'主持人正脸',scene:'茶室',action:'轻轻抬眼',line:'看这里',framing:'中近景'},
      {cast:false,subject:'盖碗与茶壶',scene:'盖碗旁放一把茶壶',action:'茶汤冒出蒸汽',line:null},
      {cast:false,subject:'高塔',scene:'湖边',action:'高塔露出飞檐',line:null},
      {...bird,camera:'固定机位'},
      {cast:true,subject:'主持人正脸',scene:'湖边',action:'回望江面',line:'看见了吗',camera:'拉远'}]}
  const review=await inspect(mixed)
  assert.equal(review.shots[0].scale.original,'MCU')
  assert.ok(review.rhythm.plan.segments[0].protectedRanges.some(r=>r.kind==='speech'))
  assert.match(review.shots[1].instruction,/焦点/u)
  assert.deepEqual(review.rhythm.plan.segments[1].protectedRanges.map(r=>[r.inSeconds,r.outSeconds]),[[1.5,2.75]])
  assert.equal(review.shots[3].instruction,'')
  assert.match(review.shots[3].reason,/锁定/u)
  const boundary=await inspect({...sample,seconds:15,beats:[
    {...bird,camera:'固定机位',purpose:'观察'.repeat(600),framing:'不要特写'},
    {...bird,camera:'固定机位',framing:'从全景进入中近景'},
    {...bird,camera:'固定机位',framing:'medium close-up'}]})
  assert.equal(boundary.shots[0].instruction,'')
  assert.deepEqual(boundary.shots.map(s=>s.scale.original),[null,null,'MCU'])

  const food={...sample,intent:'美食视频',seconds:30,beats:[
    ['菜品特写','汤面冒出热气'],['成品特写','汤汁沿表面滑下'],['摆盘','香草落在盘中'],
    ['切开','面团切开，露出内层'],['浇汁','汤汁浇下，油花浮起'],
    ['下锅','蔬菜下锅'],['翻炒','锅内翻炒'],['烹制','锅里汤汁沸腾'],
    ['食材特写','莴笋表面水珠滑落'],['餐厅氛围','蒸汽在餐桌上方散开']
  ].map(([framing,action])=>({subject:'餐点',cast:false,scene:'整洁餐台，色泽油润',action,
    framing,camera:'固定机位',line:null}))}
  const policy=(await inspect(food)).scenePolicy
  assert.equal(policy.audit.policy.id,'food-dining')
  assert.equal(policy.audit.ratios['dish-close'].seconds,9)
  assert.equal(policy.status,'passed',JSON.stringify(policy.audit.defects))
  const failed=await inspect({...sample,intent:food.intent})
  assert.equal(failed.scenePolicy.status,'failed')
  assert.equal(failed.shots[0].instruction,'')
  const unknown=await inspect({...sample,intent:'房产短片'})
  assert.equal(unknown.scenePolicy.status,'unresolved')
  assert.equal(unknown.shots[0].instruction,'')
  const max=await inspect({...sample,seconds:180,beats:Array.from({length:90},()=>({...bird,line:'看。'}))})
  assert.equal(max.shots.at(-1).shotId,'S90')
}

const edit=resolve(process.env.EDIT_ROOT??(existsSync('packages/video-studio/src/vendor-compat.ts')
  ? process.cwd() : join(import.meta.dirname,'../edit')))
test('real verified Edit registry, scales, scene policies, protected timing and deterministic instructions',
  {skip:existsSync(join(edit,'node_modules/tsx/package.json'))?false:'Set EDIT_ROOT to the pinned Edit checkout with its dependencies'},()=>{
    const source='import assert from "node:assert/strict"; await ('+exercise.toString()+')('+
      JSON.stringify(import.meta.dirname)+','+JSON.stringify(sample)+',assert)'
    const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',source],{
      cwd:edit,encoding:'utf8',timeout:60000,env:{PATH:process.env.PATH,HOME:process.env.HOME,
        TMPDIR:process.env.TMPDIR,TSX_DISABLE_CACHE:'1'}
    })
    if(child.error) throw child.error
    assert.equal(child.status,0,child.stderr)
  })

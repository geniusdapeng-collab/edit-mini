import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { plan } from './plan.mjs'
import { write } from './write.mjs'
import { compareMotion } from './motion-preview.mjs'
import { verifyMotionViews } from './scene.mjs'

const {beats,...settings}=JSON.parse(readFileSync(new URL('./example.json',import.meta.url),'utf8'))
const brief={...settings,intent:'茶园清晨',facts:[],motion:{shots:{S01:{locked:true}}}}
test('three offline variants preserve explicit locks and leave legacy and current input intact',()=>{
  for(const b of [{...settings,beats},{...brief,beats}]) {
    const before=structuredClone(b)
    const result=compareMotion(b)
    assert.equal(result.paidCalls,0)
    assert.deepEqual(result.variants.map(v=>v.intensity),['calm','balanced','bold'])
    assert.equal(new Set(result.variants.map(v=>v.digest)).size,3)
    for(const v of result.variants) {
      assert.equal(v.shots[0].camera,beats[0].camera)
      assert.equal(v.shots[0].locked,!!b.motion)
      assert.equal(v.shots[1].incoming.from,'S01')
      assert.ok(v.shots[1].fallback)
    }
    assert.deepEqual(b,before)
  }
  assert.throws(()=>compareMotion({...brief,beats:[{}]}),/invalid cards/)
})
test('model provenance follows aliases and never turns omitted camera fields into authored ones',async()=>{
  const response=structuredClone(beats)
  response[0].cameraMovement=response[0].camera
  delete response[0].camera
  const input=await write(brief,{response,modelResponse:true})
  const {shots}=plan(input)
  assert.equal(shots[0].motion.sources.camera,'model')
  assert.equal(shots[0].motion.sources.purpose,'model')
  assert.equal(shots[1].motion.sources.camera,'planned')
  assert.equal(shots[1].motion.sources.composition,'model')
  assert.equal(plan(await write(brief,{response})).shots[0].motion.origin,'authored')
  assert.equal(brief.motion.shots.S01.modelFields,undefined)
  const invalid=modelFields=>plan({...brief,beats,motion:{shots:{S02:{modelFields}}}})
  for(const a of [['camera'],['framing','framing'],['extra'],[]]) assert.throws(()=>invalid(a),/MOTION_INVALID/)
  await assert.rejects(write(brief,{modelResponse:true}),/requires motion/)
})
test('before lock, required and selected optional views must match the effective motion scope',()=>{
  const shots=plan({...brief,beats}).shots
  const rows=second=>({shots:[{shotId:'S01',status:'none'},{shotId:'S02',...second}]})
  verifyMotionViews(shots,rows({status:'optional-skipped'}))
  for(const row of [{status:'selected'},{need:'required'}]) {
    assert.throws(()=>verifyMotionViews(shots,rows(row)),/SCENE_MOTION_VIEW_MISMATCH S02/)
    verifyMotionViews(plan({...brief,beats,motion:{shots:{S02:{view:'single'}}}}).shots,rows(row))
  }
  assert.throws(()=>verifyMotionViews(shots,rows({shotId:'S01'})),/SCENE_SCOPE_MISMATCH/)
})

test('legacy camera revisions retain the original comparison so existing receipts can be reopened',async()=>{
  const {compareReview}=await import('./revisions.mjs')
  const before={shots:['S01','S02','S03'].map(shotId=>({shotId,fields:{camera_movement:'推进'}})),summary:[1,2,3]}
  const after=structuredClone(before)
  after.shots[1].fields.camera_movement='固定机位'
  assert.deepEqual(compareReview(before,after).map(s=>s.changes),[[],['contract'],[]])
})

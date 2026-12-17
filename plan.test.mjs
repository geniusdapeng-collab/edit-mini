import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fields, plan, expand, normalize } from './plan.mjs'
import { Ledger } from './ledger.mjs'
import { processShot } from './service.mjs'
import { immutable } from './studio.mjs'

const brief=JSON.parse(readFileSync(new URL('./example.json',import.meta.url)))
const sample=normalize(brief.beats[0])
test('minimum set, alias handling, explicit silence and Edit projection',()=>{
  const result=plan(brief)
  assert.equal(result.ready,true)
  assert.equal(result.shots.reduce((n,s)=>n+s.seconds,0),14)
  assert.equal(fields.length,11)
  const initial=expand(result.shots[0],brief.style)
  assert.equal(Object.keys(initial).length,25)
  assert.equal(initial.portraits,'NONE')
  assert.equal(initial.dialogue,'无台词')
  assert.equal(initial.makeup,'无角色，不适用')
  const {camera,...rest}=sample
  assert.deepEqual(normalize({...rest,cameraMovement:camera}),sample)
  assert.throws(()=>normalize({...sample,cameraMovement:camera}),/duplicate/)
  assert.throws(()=>normalize({...sample,portraits:'NONE'}),/unknown/)
  assert.throws(()=>normalize({...sample,action:'【定妆照】'}),/invalid/)
  assert.throws(()=>normalize({...sample,line:'待生成'}),/invalid/)
})
test('independent deletions isolate only the bad card',()=>{
  for(const key of fields) {
    const edited={...sample}
    delete edited[key]
    const testBrief={...brief,beats:[edited,brief.beats[1]]}
    const result=plan(testBrief)
    assert.equal(result.ready,!['cast','subject','line','scene','action'].includes(key))
    assert.equal(result.shots[1].key,plan(brief).shots[1].key)
    if(!result.ready) assert.equal(result.shots[0].error,'missing:'+key)
  }
})
test('unbound or omitted casting cannot silently use an empty scene',()=>{
  const cast={...sample,cast:true}
  assert.equal(plan({...brief,beats:[cast]}).ready,false)
  assert.throws(()=>plan({...brief,character:'named'}),/never appears/)
  const item=plan({...brief,character:'named',beats:[cast]}).shots[0]
  assert.throws(()=>expand(item,'visual'),/unbound/)
  const refs=['portrait-set://named/v1/front']
  const values=expand(item,'visual',{id:'named',name:'演员',wardrobe:{detail:'白衬衫'}},refs)
  assert.deepEqual(values.portraits,refs)
  assert.equal(values.costume,'白衬衫')
})
test('project and time bounds, dialogue overflow, empty and damaged cards',()=>{
  for(const seconds of [0,-1,2.5,181,NaN]) assert.throws(()=>plan({...brief,seconds}))
  assert.throws(()=>plan({...brief,beats:[]}))
  assert.throws(()=>plan({...brief,seconds:180,beats:[sample]}))
  assert.throws(()=>plan({...brief,beats:[{...sample,line:'声'.repeat(320)}]}))
  assert.equal(plan({...brief,beats:[null]}).ready,false)
  for(let seconds=12;seconds<=180;seconds++) {
    const result=plan({...brief,seconds,beats:Array(4).fill(sample)})
    assert.equal(result.shots.at(-1).start+result.shots.at(-1).seconds,seconds)
    assert.ok(result.shots.every(s=>Number.isInteger(s.seconds)&&s.seconds>=2&&s.seconds<=45))
  }
})
test('a lost response freezes its slot and immutable evidence rejects rewrites',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mini-'))
  const db=new Ledger(join(dir,'ledger.sqlite'))
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const project='p'
  const permission={shotId:'S01',payloadHash:'1'.repeat(64),fen:150}
  db.bind({project,digest:'2'.repeat(64),capFen:900,taskCapFen:1000,otherFen:0,expiresAt:new Date(Date.now()+60000).toISOString()})
  let calls=0
  const submit=()=>processShot(db,project,permission,async()=>{calls++;throw Error('timeout')})
  await assert.rejects(submit,/timeout/)
  await assert.rejects(submit,/unknown submission/)
  assert.equal(calls,1)
  const file=join(dir,'source.json')
  immutable(file,brief)
  immutable(file,brief)
  assert.throws(()=>immutable(file,{...brief,seconds:15}),/changed/)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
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
test('an uncast shot rejects human action even after a denial, without blocking animals or narration',()=>{
  const empty={...sample,subject:'一只山羊',action:'山羊低头吃草',line:'小时候，父亲总带我来看羊。'}
  const checked=patch=>plan({...brief,beats:[{...empty,...patch},brief.beats[1]]})
  for(const patch of [
    {action:'一名男子走进画面，双手举杯。'}, {subject:'画面无人，随后演员入镜'},
    {scene:'店员正在泡茶'}, {framing:'手部特写'}, {props:'一只手拿着木勺'},
    {action:'她推开房门，拿起白瓷杯'}, {action:'只见手拿杯子'}, {subject:'一位身着长衫的人'},
    {lighting:'逆光映出人影'}, {camera:'跟着人群移动'}, {purpose:'展示厨师的手部动作'},
    {subject:'不是无人出镜'}, {action:'并非没有人入画'}, {action:'不得不让人入画'}, {subject:'男子没有戴帽子'},
    {subject:'A woman'}, {action:'No actors, but a child waves.'}, {action:'Not without people.'}
  ]) {
    const result=checked(patch)
    assert.equal(result.ready,false,JSON.stringify(patch))
    assert.match(result.shots[0].error,/cast conflict/)
    assert.equal(result.shots[1].key,plan(brief).shots[1].key)
  }
  for(const patch of [
    {action:'没有人入画，羊群正越过石墙'}, {action:'无人机向远处飞去，画面无人物出镜。'},
    {subject:'主角是一只动画白兔，耳朵微动'}, {subject:'山羊的脸和眼睛'},
    {subject:'无人物角色出场，不新增、猜测或替换任何出镜人物，无手部与人体局部；画面主体为白兔。'},
    {framing:'一个人也没有，不拍人物、手部和面部'}, {purpose:'一名主持人仅作画外音'},
    {framing:'禁止出现任何人物或手部'}, {purpose:'主持人的画外音介绍羊群'},
    {scene:'没有任何人出现，只有茶叶'}, {sound:'男子画外音'}, {camera:'手持镜头靠近人参'},
    {action:'No people or hands, just two goats walking uphill.'},
    {action:'A goat walks, the presenter stays off camera.'}
  ]) assert.equal(checked(patch).ready,true,JSON.stringify(patch))
  const cast={...empty,cast:true,subject:'主播'}
  const mixed={...brief,character:'host',beats:[cast,empty],intent:'主播先出镜，羊群那一镜无人入画。'}
  assert.equal(plan(mixed).ready,true)
  assert.equal(plan({...mixed,intent:'全片无人出镜。'}).ready,false)
  assert.equal(plan({...mixed,beats:[{...cast,action:'本镜无人出镜。'}]}).ready,false)
})
test('project scene, location, language and exact English speech survive both projections',()=>{
  const line="We're ready. Take your time, breathe in, and enjoy tea."
  const raw={...brief,location:'沂蒙山',scene:'茶园里的木屋',language:'en',seconds:5,beats:[{...sample,line}]}
  const result=plan(raw)
  const shot=result.shots[0]
  assert.equal(result.language,'en')
  assert.ok(result.ready && shot.prompt.includes('英语画外旁白') && shot.prompt.includes(line))
  const expanded=expand(shot,raw.style,null,null,raw)
  for(const value of [raw.location,raw.scene,sample.scene]) {
    assert.ok(shot.prompt.includes(value) && expanded.scene.includes(value))
  }
  assert.equal(Object.keys(expanded).length,25)
  assert.match(expanded.audio,/英语/)
  assert.equal(expanded.dialogue,'仅画外旁白：「'+line+'」')
  assert.throws(()=>plan({...raw,seconds:4}),/timing/)
  assert.throws(()=>plan({...raw,language:'zh'}),/timing/)
  for(const patch of [{location:''},{scene:'file://images'},{language:'fr'},{language:null}]) {
    assert.throws(()=>plan({...raw,...patch}),/invalid/)
  }
  assert.equal(plan({...raw,beats:[{...sample,line:'仅中文'}]}).ready,false)
  for(const line of ['X'.repeat(27),'Tea {note}', 'Read\\Nthis']) {
    assert.match(plan({...raw,beats:[{...sample,line}]}).shots[0].error,/caption/)
  }
  assert.notEqual(shot.key,plan({...raw,location:'武夷山'}).shots[0].key)
  assert.notEqual(shot.key,plan({...raw,scene:'雨后石墙'}).shots[0].key)
  const host={...raw,character:'host',beats:[{...sample,cast:true,line}]}
  const talking=expand(plan(host).shots[0],host.style,{id:'host',name:'主持人',wardrobe:{detail:'白衬衣'}},['actor'],host)
  assert.match(talking.character_constraint,/英语/)
  assert.ok(!JSON.stringify(talking).includes('普通话'))
  assert.equal(plan({...raw,seconds:2,beats:[{...sample,line:"It's 2.5 well-earned."}]}).seconds,2)
})
test('a lost response freezes its slot and immutable evidence rejects rewrites',async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'mini-')))
  mkdirSync(join(dir,'private'),{mode:0o700})
  const db=new Ledger(join(dir,'ledger.sqlite'))
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const project='p'
  const permission={shotId:'S01',payloadHash:'1'.repeat(64),fen:150}
  const binding={project,digest:'2'.repeat(64),capFen:900,taskCapFen:1000,otherFen:0,expiresAt:new Date(Date.now()+60000).toISOString()}
  db.bind(binding)
  immutable(join(dir,'authorization-receipt.json'),{binding,permissions:[permission]})
  let calls=0
  const submit=()=>processShot(db,project,permission,async()=>{calls++;throw Error('timeout')},dir)
  await assert.rejects(submit,/timeout/)
  await assert.rejects(submit,/unknown submission/)
  assert.equal(calls,1)
  const file=join(dir,'source.json')
  immutable(file,brief)
  immutable(file,brief)
  assert.throws(()=>immutable(file,{...brief,seconds:15}),/changed/)
})

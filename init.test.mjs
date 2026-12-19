import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { init } from './init.mjs'
import { write } from './write.mjs'
import { sha } from './plan.mjs'

const sample = JSON.parse(readFileSync(new URL('./example.json',import.meta.url)))
const intent = '做一支14秒的虚构茶杯短片，全片无人出镜。'
const edit = resolve(process.env.EDIT_ROOT ?? join(import.meta.dirname,'../edit'))
const native = { skip: ['scripts/edit-agent.mjs','node_modules/tsx/package.json'].every(p=>existsSync(join(edit,p)))
  ? false : 'Set EDIT_ROOT to the pinned Edit checkout with dependencies installed' }
const json = file => JSON.parse(readFileSync(file,'utf8'))
const save = (path,data) => writeFileSync(path,JSON.stringify(data),{mode:0o600})
function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'mini-init-')))
  t.after(()=>rmSync(root,{recursive:true}))
  const brief = join(root,'draft.json'), authority = join(root,'owner.json'), dir = join(root,'task')
  const owner = {uid:process.getuid(), projectId:'test-offline', intent, capFen:420,
    authority:'仅允许离线自动化测试，禁止任何实际支出、渲染或发布。'}
  save(brief,{...sample,intent})
  save(authority,owner)
  return {root,owner,options:{brief,authority,dir}}
}

function run(file, args) {
  // Empty test environment apart from tool paths and a dummy workspace for offline compilation.
  const result = spawnSync(process.execPath,['--import','tsx',join(import.meta.dirname,file),...args],{
    cwd:edit,encoding:'utf8',timeout:60000,
    env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,HAPPYWAN_WORKSPACE_ID:'offline-test-only'}
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(result.stderr)
  return JSON.parse(result.stdout)
}
const start = options => run('init.mjs',Object.entries(options).flatMap(([key,value])=>['--'+key,value]))

test('no authority or conflicting identity, intent, amount or expiry never initializes a task', t=>{
  const {owner,options} = setup(t)
  assert.throws(()=>init({...options,authority:null}),/Usage/)
  for (const fields of [{uid:-1},{projectId:'../bad'},{authority:' '},{intent:'different'},{capFen:'420'},
    {capFen:419},{capFen:2001},{taskCapFen:420},{taskCapFen:420,otherFen:1},
    {taskCapFen:420,otherFen:0,expiresAt:'1970-01-01T00:00:00.000Z'}]) {
    save(options.authority,{...owner,...fields})
    assert.throws(()=>init(options),/mismatch|budget|expired/)
  }
  assert.equal(existsSync(options.dir),false)
})

test('refuses public authority files, links, insecure output directories and duplicate intent keys',t=>{
  const {root,options} = setup(t)
  chmodSync(options.authority,0o644)
  assert.throws(()=>init(options),/private file/)
  chmodSync(options.authority,0o600)
  const alias = join(root,'alias')
  symlinkSync(options.authority,alias)
  assert.throws(()=>init({...options,authority:alias}),/symlink/)
  const input = readFileSync(options.brief,'utf8')
  writeFileSync(options.brief,'{"intent":"override",'+input.slice(1))
  assert.throws(()=>init(options),/Duplicate/)
  writeFileSync(options.brief,input)
  mkdirSync(options.dir)
  chmodSync(options.dir,0o755)
  assert.throws(()=>init(options),/private directory/)
})

test('respects intent, shot, casting, model and product constraints before native planning', t=>{
  const {options} = setup(t)
  for (const change of [{intent:''},{beats:[]},{seconds:67},{cast:[true,false]},
    {character:null},{product:'../p'},{videoModelId:'alternate'},{facts:['商品信息']},{product:'tea',approvedLines:[sample.beats[1].line]}]) {
    save(options.brief,{...sample,intent,...change})
    assert.throws(()=>init(options),/intent|beats|budget|shots|ID|Unsupported|evidence/)
  }
  save(options.brief,{...sample,intent})
  assert.throws(()=>init({...options,manifest:'unwanted'}),/Unexpected portrait/)
  save(options.brief,{...sample,intent,character:'host',beats:[{...sample.beats[0],cast:true}]})
  assert.throws(()=>init(options),/Invalid shots/)
  const original='测试实名主持人出镜，禁止收费。'
  save(options.authority,{...JSON.parse(readFileSync(options.authority)),intent:original})
  save(options.brief,{...sample,intent:original,character:'host',beats:[{...sample.beats[0],cast:true}]})
  assert.throws(()=>init(options),/existing task manifest/)
  assert.throws(()=>init({...options,manifest:options.authority}),/existing task manifest/)
  assert.equal(existsSync(options.dir),false)
})

test('unsafe evidence paths, non-text, mismatched hashes and absent quotes are rejected', t=>{
  const {root,options} = setup(t)
  const file = join(root,'proof.txt'), data = Buffer.from('本机离线测试材料')
  writeFileSync(file,data)
  symlinkSync(file,join(root,'alias.txt'))
  const source = {file:'proof.txt',sha256:sha(data),quote:'离线测试'}
  for (const change of [{file:'../proof.txt'},{file:'alias.txt'},{file:'x.jpg'},{sha256:'bad'},{quote:'没有此句'}]) {
    save(join(root,'facts.json'),{limits:'测试',sources:[{...source,...change}]})
    assert.throws(()=>init({...options,evidence:root}),/evidence/)
  }
  writeFileSync(file,Buffer.concat([data,Buffer.from([0])]))
  save(join(root,'facts.json'),{limits:'测试',sources:[{...source,sha256:sha(readFileSync(file))}]})
  assert.throws(()=>init({...options,evidence:root}),/text evidence/)
  assert.equal(existsSync(options.dir),false)
})

test('writer → native plan → service.prepare yields a two-shot preview without approvals or media', native, async t=>{
  const {options} = setup(t)
  const {beats,...brief} = sample
  save(options.brief,await write({...brief,intent,facts:[]},{response:beats}))
  const receipt = start(options)
  const {dir} = options
  assert.equal(receipt.mode,'T2V')
  assert.equal(receipt.paidCalls,0)
  assert.equal(receipt.seconds,14)
  assert.deepEqual(start(options),receipt)
  const route = json(join(dir,'route.json'))
  assert.equal(route.capabilityId,'edit.video.workflow.plan')
  assert.equal(route.input.intent,intent)
  assert.equal(route.input.metadata.brief.character,'none')
  assert.equal(route.paidCalls,0)
  assert.deepEqual(json(join(dir,'facts.json')).sources,[])
  assert.deepEqual(readFileSync(join(dir,'private/authority.json')),readFileSync(options.authority))
  assert.equal(statSync(dir).mode & 0o777,0o700)
  assert.equal(statSync(join(dir,'private/authority.json')).mode & 0o777,0o600)
  const prepared = run('service.mjs',['prepare',dir])
  assert.equal(prepared.shots,2)
  const candidate = json(prepared.file)
  const form = json(prepared.form)
  assert.equal(form.digest,prepared.digest)
  assert.equal(form.reviewer,null)
  assert.ok(form.shots.every((s,i)=>s.payloadHash===candidate.shots[i].payloadHash &&
    s.checks.length===5 && s.checks.every(c=>c.pass===null)))
  assert.ok(['facts','theme','requirements','continuity','delivery'].every(k=>form[k].pass===null))
  assert.equal(candidate.intent,intent)
  assert.ok(candidate.shots.every(s=>s.images.length===0))
  assert.equal(candidate.shots.reduce((n,s)=>n+s.seconds,0),14)
  assert.ok(!readdirSync(dir).some(name=>/review|authorization|g7|\.mp4/.test(name)))
  save(options.brief,{...json(options.brief),style:'已变更'})
  assert.throws(()=>start(options),/Existing task input differs/)
})

test('native duration conflict and mismatched portrait scope leave the route unpublished', native, t=>{
  const {options,owner} = setup(t)
  const conflict = '做一支15秒的茶杯短片。'
  save(options.brief,{...sample,intent:conflict})
  save(options.authority,{...owner,intent:conflict})
  assert.throws(()=>start(options),/DURATION_CONFLICT/)
  assert.equal(existsSync(options.dir),false)
  const casting = '测试仅检查缺少肖像授权时拒绝。'
  save(options.brief,{...sample,intent:casting,character:'host',beats:[{...sample.beats[0],cast:true}]})
  save(options.authority,{...owner,intent:casting})
  const manifest = join(options.dir,'private/manifest.json')
  mkdirSync(join(options.dir,'private'),{recursive:true,mode:0o700})
  save(manifest,{})
  assert.throws(()=>start({...options,manifest}),/Portrait task/)
  assert.ok(!existsSync(join(options.dir,'route.json')))
})

test('product profile pinning, exact source bytes and reserved filename isolation', native, t=>{
  const {root,options,owner} = setup(t)
  const product = 'mengshan-quanyang'
  const profile = readFileSync(join(edit,'bundles/ai-video/library/products',product,'profile.json'))
  const title = JSON.parse(profile).displayName
  const testIntent = '仅离线核对商品档案的名字与哈希，禁止发单。'
  save(options.authority,{...owner,intent:testIntent})
  save(options.brief,{...sample,product,intent:testIntent,approvedLines:[],facts:[title],
    beats:[{subject:title,cast:false,scene:'桌面',action:'缓慢推近',line:null}]})
  const file = 'review.json'
  writeFileSync(join(root,file),profile)
  const record = {limits:'仅核对商品名称，未获外发授权',productSha256:sha(profile),sources:[{file,sha256:sha(profile),quote:title}]}
  save(join(root,'facts.json'),{...record,productSha256:'wrong'})
  assert.throws(()=>start({...options,evidence:root}),/Product profile mismatch/)
  save(join(root,'facts.json'),record)
  start({...options,evidence:root})
  const {dir} = options
  assert.equal(json(join(dir,'route.json')).input.metadata.brief.product,title)
  assert.equal(existsSync(join(dir,file)),false)
  assert.deepEqual(readFileSync(join(dir,'source-1.json')),profile)
})

test('all timeline errors survive a failed preview, then revised shots compile without a new project',native,t=>{
  const {root,options}=setup(t)
  const {dir}=options
  save(options.brief,{...sample,intent,beats:sample.beats.map(b=>({...b,action:'第99秒，'+b.action}))})
  start(options)
  assert.throws(()=>run('service.mjs',['prepare',dir]),/Compilation failed for S01, S02/)
  const status=run('service.mjs',['status',dir])
  assert.equal(status.stage,'compile_failed')
  assert.deepEqual(status.last.report.shotOutcomes.map(s=>s.shotId),['S01','S02'])
  assert.ok(status.last.report.shotOutcomes.every(s=>s.findingCodes.includes('HARD_TIMELINE_EXCEEDS_DURATION')))
  const file=join(root,'delta.json')
  save(file,{digest:status.digest,reason:'删除两镜越界时间',patch:{
    S01:{action:sample.beats[0].action},S02:{action:sample.beats[1].action}
  }})
  const repaired=run('service.mjs',['revise',dir,file])
  assert.equal(repaired.revision,1)
  assert.equal(repaired.shots,2)
  assert.equal(json(repaired.form).reviewer,null)
  assert.equal(run('service.mjs',['stats',dir]).preparation.compilationFailures,1)
  assert.ok(!existsSync(join(dir,'authorization-receipt.json')))
})

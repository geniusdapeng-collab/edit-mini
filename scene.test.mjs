import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { imageHold, sceneCommand, scenePin } from './scene.mjs'
import { sha } from './plan.mjs'
import { Ledger } from './ledger.mjs'
import { withTaskLock } from './revisions.mjs'

const edit=resolve(process.env.EDIT_ROOT ?? join(import.meta.dirname,'../edit'))
const native={skip:['scripts/tools/scene-ipe.mts','node_modules/tsx/package.json'].every(f=>existsSync(join(edit,f))) ?
  false : 'Set EDIT_ROOT to the pinned Edit checkout with dependencies installed'}
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const save=(file,value)=>writeFileSync(file,JSON.stringify(value),{mode:0o600})
const original=read(new URL('./example.json',import.meta.url))
const space={spaceId:'room',stateId:'morning',cameraId:'front'}
const target=shotId=>({shotId,need:'required',...space})
const none={shotId:'S01',need:'none',reason:'茶叶微距，无空间要求'}
const image=(size='360x640')=>execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i',
  'testsrc=size='+size+':rate=1','-threads','1','-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'],
  {env:{PATH:process.env.PATH},maxBuffer:4*1024*1024,timeout:15000})
const scratch=t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'mini-ipe-')))
  t.after(()=>rmSync(root,{recursive:true}))
  return root
}
const argsFor=(file,...args)=>['--import','tsx',join(import.meta.dirname,file+'.mjs'),...args]
function setup(t,extra={},creative={}) {
  const parent=scratch(t), dir=join(parent,'task')
  const intent='做一支14秒的虚构茶杯短片，全片无人出镜。'
  const brief=join(parent,'draft.json'), authority=join(parent,'authority.json')
  save(brief,{...original,intent,...creative})
  save(authority,{uid:process.getuid(),projectId:'offline-'+sha(parent).slice(0,20),authority:'离线测试，仅模拟，禁止真实请求',
    capFen:420,intent,...extra})
  const env={PATH:process.env.PATH,HOME:parent,TMPDIR:process.env.TMPDIR,HAPPYWAN_WORKSPACE_ID:'offline-test'}
  function run(args,expect=0,overrides={}) {
    const proc=spawnSync(process.execPath,args,{env:{...env,...overrides},cwd:edit,timeout:90000,encoding:'utf8'})
    if(proc.error) throw proc.error
    if(expect instanceof RegExp) {
      assert.equal(proc.status,1,proc.stdout)
      assert.match(proc.stderr,expect)
      return
    }
    assert.equal(proc.status,expect,proc.stderr)
    return JSON.parse(proc.stdout)
  }
  run(argsFor('init','--brief',brief,'--authority',authority,'--dir',dir))
  const scene=(command,...args)=>run(argsFor('scene',command,dir,...args))
  const fail=(pattern,command,...args)=>run(argsFor('scene',command,dir,...args),pattern)
  const service=(command,...args)=>run(argsFor('service',command,dir,...args))
  return {dir,parent,scene,fail,service,run}
}

function inventory(root,shots,truth='fictional') {
  const file=join(root,'inventory.json')
  const draft=read(file)
  draft.spaces=[{spaceId:space.spaceId,stateId:space.stateId,revision:1,truth,description:'茶室木桌，窗在左侧'}]
  draft.shots=shots
  save(file,draft)
  return draft
}

test('inactive scene support never creates an inbox and rejects operator control injection',async t=>{
  const dir=scratch(t)
  assert.equal(await scenePin(dir,{},[]),undefined)
  assert.equal(existsSync(join(dir,'private')),false)
  for(const args of [['--root',dir],['--project',dir],['--demand','a','--demand','b'],
    ['--confirm','x'],['--inventory','../inventory.json'],['--service'],['--','--root',dir]]) {
    await assert.rejects(sceneCommand('generate',dir,...args),/Unknown option|IPE_|SCENE_|positional argument/i)
  }
})

test('aggregate holds prevent repeats, workspace drift and reuse of unpaired charges',()=>{
  const offer={status:'quote',jobId:sha('job'),confirmation:sha('token'),quote:{
    requestSha256:sha('wire'),workspaceSha256:sha('space'),costFen:10}}
  const ledger={remainingFen:10,holds:[],unpaired:[],unmatched:[],outstanding:[]}
  const hold=imageHold(ledger,offer,2)
  assert.equal(hold.priceFen,10)
  assert.equal(hold.round,2)
  for(const [change,pattern] of [[{remainingFen:9},/IPE_LIMIT/],[{holds:[hold]},/DUPLICATE/],
    [{holds:[{...hold,workspaceSha256:sha('other')}]},/WORKSPACE/],[{outstanding:[hold.jobId]},/UNRESOLVED/],
    [{unpaired:[hold]},/UNRESOLVED/],[{unmatched:[hold]},/UNRESOLVED/]]) {
    assert.throws(()=>imageHold({...ledger,...change},offer,3),pattern)
  }
})

test('formal shots, expiry, permission changes, interrupted handoff, revision and task lock',native,async t=>{
  const {scene,run,service,dir,parent,fail}=setup(t)
  const before=read(service('prepare').file)
  assert.equal(before.shots[1].images.length,0)
  const receipt=scene('init')
  assert.deepEqual(scene('init'),receipt)
  const {root,requestSha256}=receipt
  assert.equal(root,join(dir,'private/scenes'))
  assert.equal(requestSha256,sha(readFileSync(join(root,'request.json'))))
  assert.deepEqual(receipt.shotIds,['S01','S02'])
  assert.deepEqual(scene('needs').unassigned,receipt.shotIds)
  run(argsFor('service','prepare',dir),/SCENE_APPROVAL_REQUIRED/)
  assert.equal(service('status').nextAction,'resolve_scene')
  await withTaskLock(dir,async()=>fail(/SCENE_TASK_BUSY/,'init'))
  const draft=inventory(root,[none,target('S02')])
  save(join(root,'inventory-invalid.json'),{...draft,requestSha256:undefined})
  fail(/SCENE_REQUEST_CHANGED/,'preview','--inventory','inventory-invalid.json')
  const gap=run(argsFor('scene','plan',dir),2)
  assert.equal(gap.groups[0].action,'obtain-fictional-view')
  fail(/SCENE_VIEW_MISSING/,'lock','--expect',gap.selectionSha256)
  const data=image()
  writeFileSync(join(root,'source.png'),data,{mode:0o600})
  symlinkSync(join(root,'source.png'),join(root,'alias.png'))
  fail(/SCENE_PATH_INVALID/,'fingerprint','--file','alias.png')
  const {sourceSha256}=scene('fingerprint','--file','source.png')
  assert.equal(sourceSha256,sha(data))
  const file=join(root,'rights.json')
  const grant={schemaVersion:'workloom.scene-rights/v1',scope:draft.scope,sourceSha256,evidenceId:'test-grant',
    status:'approved',permissions:['derive','model-input','generated-output'],
    validFrom:new Date(Date.now()-60000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()}
  save(file,grant)
  draft.views=[{...space,viewId:'window',revision:1,stateRevision:1,origin:'illustration',evidenceId:'fixture',
    description:'木纹桌面',locationVerified:false,people:'none',watermark:'none',
    sourceRef:'source.png',sourceSha256,rightsRef:'rights.json'}]
  save(join(root,'inventory.json'),draft)
  const preview=scene('preview','--inventory','inventory.json')
  assert.deepEqual(preview.shots.map(s=>s.status),['none','selected'])
  fail(/SCENE_SELECTION_CHANGED/,'lock','--expect',gap.selectionSha256)
  const lock=scene('lock','--expect',preview.selectionSha256)
  assert.equal(lock.handoff,true)
  assert.equal(scene('verify').sha256,lock.sha256)
  renameSync(join(root,'approved.json'),join(parent,'approval-original.json'))
  fail(/SCENE_APPROVAL_REQUIRED/,'verify')
  assert.equal(scene('verify','--revision','1','--sha256',lock.sha256,'--handoff').handoff,true)
  const prepared=service('prepare')
  const after=read(prepared.file)
  assert.equal(after.sceneArchiveSha256,lock.sha256)
  assert.equal(before.shots[0].payloadHash,after.shots[0].payloadHash)
  assert.notEqual(before.shots[1].payloadHash,after.shots[1].payloadHash)
  assert.equal(after.shots[1].images.at(-1).sha256,preview.shots[1].sha256)
  assert.ok(after.shots[1].fields.sceneReferences.bindingSha256)
  for(const [change,pattern] of [[{status:'revoked'},/RIGHTS_DENIED/],[{scope:{...draft.scope,projectId:'another'}},/RIGHTS_DENIED/],
    [{expiresAt:new Date(0).toISOString()},/RIGHTS_EXPIRED/],[{evidenceId:'replacement'},/RIGHTS_CHANGED/]]) {
    save(file,{...grant,...change})
    fail(pattern,'verify')
  }
  save(file,grant)
  const patch=join(parent,'patch.json')
  save(patch,{digest:prepared.digest,reason:'机位移至门前',patch:{S02:{camera:'门前摇镜'}}})
  run(argsFor('service','revise',dir,patch),/SCENE_REQUEST_CHANGED/)
  assert.equal(scene('init').round,2)
  assert.ok(existsSync(join(root,'approved.json')))
  const newRoot=scene('init').root
  inventory(newRoot,[none,{...none,shotId:'S02'}])
  const second=scene('lock','--expect',scene('preview').selectionSha256)
  fail(/SCENE_APPROVAL_MISMATCH/,'reopen','--expect',lock.sha256)
  assert.equal(scene('reopen','--expect',second.sha256).round,3)
  save(join(dir,'g7.json'),{test:'locked'})
  fail(/SCENE_PROJECT_LOCKED/,'init')
})

test('batch → imagegen handoff → offline PNG → review → partial admission → reuse → lock',native,t=>{
  const {scene,fail}=setup(t)
  const {root}=scene('init')
  const draft=inventory(root,[target('S01'),target('S02')])
  const {requestSha256,inventorySha256,demands}=scene('needs')
  assert.equal(demands.length,1)
  const id=demands[0].id
  const demand=['--demand',id]
  save(join(root,'ipe-batch.json'),{schemaVersion:'workloom.scene-ipe-batch/v1',requestSha256,inventorySha256,
    items:[{demandId:id,mode:'generate'}]})
  const batch=scene('batch')
  assert.deepEqual(scene('status'),batch)
  assert.deepEqual(scene('batch'),batch)
  const job=read(join(root,batch.results[0].file))
  assert.equal(job.status,'invoke-imagegen')
  assert.equal(job.mode,'text-to-image')
  assert.equal(scene('generate',...demand).invoke,false)
  const png=image()
  writeFileSync(join(root,job.output),png,{mode:0o600})
  const ref='ipe-ref-first.json'
  const editGrant={requestSha256,demandId:id,provider:'imagegen',file:job.output,sha256:sha(png),permission:'derive-and-send',
    evidenceId:'test-only',expiresAt:new Date(Date.now()+3600000).toISOString()}
  save(join(root,ref),{...editGrant,permission:'denied'})
  fail(/IPE_REFERENCE_DENIED/,'generate',...demand,'--ref',ref)
  save(join(root,ref),editGrant)
  const edit=scene('generate',...demand,'--ref',ref,'--instruction','改为日落')
  assert.equal(edit.mode,'image-to-image')
  assert.equal(edit.references[0].sha256,sha(png))
  fail(/CLAIM_CHANGED/,'complete',...demand,'--job',edit.jobId,'--tool-ref','synthetic-test')
  const imageResult=scene('complete',...demand,'--job',job.jobId,'--tool-ref','synthetic-test')
  const candidate=[...demand,'--candidate',imageResult.id]
  const {form}=scene('review',...candidate)
  const review=read(join(root,form))
  assert.equal(review.rights.status,'pending')
  assert.equal(review.origin,'generated')
  Object.assign(review,{evidenceId:'fixture',shotIds:['S01']})
  Object.assign(review.review,{description:'测试图',people:'none',watermark:'none'})
  Object.assign(review.rights,{validFrom:new Date(0).toISOString(),expiresAt:editGrant.expiresAt,evidenceId:'test-grant',
    permissions:['derive','model-input','generated-output']})
  save(join(root,form),review)
  fail(/SCENE_RIGHTS_DENIED/,'admit',...candidate,'--review',form)
  review.rights.status='approved'
  save(join(root,form),review)
  const accepted=scene('admit',...candidate,'--review',form)
  assert.deepEqual(accepted.shotIds,['S01'])
  assert.equal(accepted.ready,false)
  const inventoryArg=['--inventory',accepted.inventory]
  const missing=scene('needs',...inventoryArg).demands[0]
  assert.deepEqual(missing.shotIds,['S02'])
  assert.deepEqual(missing.reusableViewIds,[accepted.viewId])
  fail(/IPE_REUSE_UNAVAILABLE/,'reuse',...inventoryArg,'--demand',missing.id,'--view','invalid')
  const reused=scene('run',...inventoryArg,'--demand',missing.id)
  assert.equal(reused.status,'reused')
  assert.equal(reused.ready,true)
  const selected=['--inventory',reused.inventory]
  const preview=scene('preview',...selected)
  assert.ok(preview.shots.every(s=>s.status==='selected' && s.viewId===accepted.viewId))
  scene('lock',...selected,'--expect',preview.selectionSha256)
  const final=scene('verify')
  assert.equal(final.shots[0].sha256,final.shots[1].sha256)
  assert.notEqual(final.shots[0].bindingSha256,final.shots[1].bindingSha256)
  fail(/IPE_ALREADY_APPROVED/,'generate',...demand)
  assert.deepEqual(read(join(root,'inventory.json')),draft)
  assert.equal(scene('ledger').totalFen,0)
  const next=scene('reopen','--expect',final.sha256)
  inventory(next.root,[target('S01'),target('S02')])
  assert.equal(scene('generate',...demand).status,'awaiting-original-output')
})

// Isolate the shared ledgers in a temporary home. Even the simulated confirmation
// uses the real Edit transport and parser, with fetch replaced before CLI startup.
const preload=code=>'--import=data:text/javascript,'+encodeURIComponent(code)
function sandbox(parent,mode='ok') {
  const network=`
    import {execFileSync} from 'node:child_process'
    import {appendFileSync} from 'node:fs'
    globalThis.fetch=async (url,init)=>{
      if(!url.startsWith('https://offline-test.cn-beijing.') || init.method!=='POST' ||
        init.headers.Authorization!=='Bearer offline-fixture') throw Error('unexpected fixture request')
      const body=JSON.parse(init.body)
      const [width,height]=body.size.split('x').map(Number)
      appendFileSync(${JSON.stringify(join(parent,'posts.txt'))},'POST\\n')
      if(${JSON.stringify(mode)}==='lost') throw Error('simulated interruption')
      const png=execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=size='+body.size,
        '-threads','1','-frames:v','1','-f','image2pipe','-c:v','png','pipe:1'],{env:{PATH:process.env.PATH}})
      return Response.json({model:body.model,created:1,usage:{image_count:1,width,height},
        data:[{b64_json:png.toString('base64')}]},{headers:{'x-request-id':'offline-response'}})
    }
  `
  return preload(`
    import os from 'node:os'
    import child from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    const info=os.userInfo()
    os.userInfo=()=>({...info,homedir:${JSON.stringify(parent)}})
    process.env.IPE_ALIYUN_API_KEY=process.env.MOCK_IMAGE_KEY
    const real=child.spawnSync
    child.spawnSync=(file,args,opts)=>{
      if(file===process.execPath && args.includes('scripts/tools/scene-ipe.mts')) {
        if(!args.some(a=>a.startsWith('--confirm=')) && opts.env.IPE_ALIYUN_API_KEY) throw Error('unexpected key')
        args=[${JSON.stringify(preload(network))},...args]
      }
      return real(file,args,opts)
    }
    syncBuiltinESMExports()
  `)
}

const allowance=(imageCapFen=25)=>({taskCapFen:420+imageCapFen,otherFen:0,imageCapFen,
  expiresAt:new Date(Date.now()+3600000).toISOString()})
const environment={IPE_ALIYUN_WORKSPACE_ID:'offline-test',MOCK_IMAGE_KEY:'offline-fixture'}
test('offline quote and simulated paid receipt retain one task cap across new rounds and copies',native,t=>{
  const {parent,dir,scene,run}=setup(t,allowance(15))
  const {root}=scene('init')
  inventory(root,[none,target('S02')])
  const id=scene('needs').demands[0].id
  const invoke=(cmd,args=[],expect=0,env={})=>run([sandbox(parent),...argsFor('scene',cmd,dir,...args)],expect,
    {...environment,...env})
  const ask=['--provider','aliyun','--demand',id]
  for(const key of ['VIDEO_DAILY_CAP_CNY','VIDEO_MONTHLY_CAP_CNY']) {
    invoke('generate',ask,/SHARED_ACCOUNT_LIMIT_REQUIRED/,{[key]:'1'})
  }
  const quote=invoke('generate',ask)
  assert.equal(quote.status,'quote')
  assert.equal(quote.remainingFen,15)
  assert.equal(quote.quote.costFen,10)
  invoke('generate',[...ask,'--confirm',sha('wrong')],/CONFIRMATION_INVALID/)
  const submit=[...ask,'--confirm',quote.confirmation]
  invoke('generate',submit,/ALIYUN_CREDENTIALS/,{MOCK_IMAGE_KEY:''})
  assert.equal(invoke('ledger').totalFen,0)
  const paid=invoke('generate',submit)
  assert.equal(paid.status,'review-required')
  assert.equal(invoke('generate',submit).id,paid.id)
  assert.equal(invoke('ledger').settledFen,10)
  assert.equal(invoke('ledger').remainingFen,5)
  // Simulate an interruption after capturing the full provider response but before its final receipt.
  renameSync(join(root,'ipe-complete-'+paid.jobId+'.json'),join(parent,'saved-completion.json'))
  assert.equal(invoke('ledger').reservedFen,10)
  assert.equal(invoke('recover',[...ask,'--job',paid.jobId]).id,paid.id)
  assert.equal(invoke('ledger').reservedFen,0)
  const duplicate=join(parent,'duplicate')
  cpSync(dir,duplicate,{recursive:true})
  run([sandbox(parent),...argsFor('scene','ledger',duplicate)],/IPE_PROJECT_ALREADY_BOUND/)
  // A new round with the same cost cannot spend the remaining five fen.
  inventory(root,[none,{...none,shotId:'S02'}])
  const {sha256}=invoke('lock',['--expect',invoke('preview').selectionSha256])
  const next=invoke('reopen',['--expect',sha256])
  inventory(next.root,[none,target('S02')])
  assert.equal(invoke('ledger').remainingFen,5)
  invoke('generate',ask,/DUPLICATE_REQUEST/)
  invoke('generate',[...ask,'--seed','27'],/IPE_LIMIT/)
  assert.equal(readFileSync(join(parent,'posts.txt'),'utf8'),'POST\n')
  renameSync(join(root,'ipe-hold-0001.json'),join(parent,'lost-hold.json'))
  assert.equal(invoke('ledger').unpaired.length,1)
  run([sandbox(parent),...argsFor('service','prepare',dir)],/UNRESOLVED_CHARGE/)
})

test('simulated network failure keeps its full reservation and forbids both retry and wire changes',native,t=>{
  const {parent,dir,scene,run}=setup(t,allowance(50))
  const {root}=scene('init')
  inventory(root,[none,target('S02')])
  const id=scene('needs').demands[0].id
  const invoke=(cmd,args=[],expect=0)=>run([sandbox(parent,'lost'),...argsFor('scene',cmd,dir,...args)],expect,environment)
  const ask=['--provider','aliyun','--demand',id]
  const quote=invoke('generate',ask)
  invoke('generate',[...ask,'--confirm',quote.confirmation],/IPE_ALIYUN_NETWORK/)
  const ledger=invoke('ledger')
  assert.equal(ledger.reservedFen,10)
  assert.deepEqual(ledger.outstanding,[quote.jobId])
  invoke('generate',ask,/UNRESOLVED_CHARGE/)
  invoke('generate',[...ask,'--seed','23'],/UNRESOLVED_CHARGE/)
  invoke('recover',[...ask,'--job',quote.jobId],/FILE_UNAVAILABLE/)
  inventory(root,[none,{...none,shotId:'S02'}])
  invoke('lock',['--expect',invoke('preview').selectionSha256],/UNRESOLVED_CHARGE/)
  assert.equal(readFileSync(join(parent,'posts.txt'),'utf8'),'POST\n')
})

test('paid images stop before a new claim when the original video project is already bound',native,t=>{
  const {parent,dir,scene,run}=setup(t,allowance())
  inventory(scene('init').root,[none,target('S02')])
  const demand=scene('needs').demands[0].id
  const {projectId:project,...owner}=read(join(dir,'private/authority.json'))
  const db=new Ledger(join(parent,'.workloom/edit-mini/ledger.sqlite'))
  try { db.bind({...owner,project,digest:sha('fixture')}) }
  finally { db.close() }
  run([sandbox(parent),...argsFor('scene','generate',dir,'--demand',demand,'--provider','aliyun')],
    /IPE_VIDEO_ALREADY_BOUND/,environment)
  assert.equal(existsSync(join(parent,'posts.txt')),false)
})

test('public search receives only a short query, never the brief or production credentials',native,t=>{
  const {parent,dir,scene,fail,run}=setup(t)
  const {root}=scene('init')
  inventory(root,[none,target('S02')],'verified-location')
  const demand=scene('needs').demands[0]
  assert.equal(demand.prompt,undefined)
  fail(/IPE_REAL_REQUIRES_PHOTO/,'generate','--demand',demand.id)
  fail(/IPE_BUDGET_DENIED/,'generate','--provider','aliyun','--demand',demand.id)
  // Deliberately exclude the real curl binary from PATH for the whole command.
  for(const binary of ['node','git','ffmpeg']) {
    const path=execFileSync('/usr/bin/which',[binary],{encoding:'utf8',env:{PATH:process.env.PATH}}).trim()
    symlinkSync(path,join(parent,binary))
  }
  const script=join(parent,'curl')
  writeFileSync(join(parent,'mock.png'),image(),{mode:0o600})
  writeFileSync(script,`#!/usr/bin/env node
    const url=new URL(process.argv.at(-1))
    if(process.env.HAPPYWAN_WORKSPACE_ID || process.env.IPE_ALIYUN_API_KEY || process.env.HOME) process.exit(1)
    const href='https://images-assets.nasa.gov/image/test/mock.png'
    const query=url.searchParams.get('q')
    if(url.href===href) {
      process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(join(parent,'mock.png'))}))
      process.stderr.write('200\\nimage/png\\n')
    } else {
      if(url.hostname!=='images-api.nasa.gov' || !['river','bridge'].includes(query)) process.exit(1)
      const hit={data:[{nasa_id:'fixture',media_type:'image',title:'test bridge'}],links:[{render:'image',href}]}
      process.stdout.write(JSON.stringify({collection:{items:query==='bridge'?[hit]:[]}}))
      process.stderr.write('200\\napplication/json\\n')
    }
  `,{mode:0o700})
  const search=(query,expected=0)=>run(argsFor('scene','run',dir,'--demand',demand.id,'--source','nasa',
    '--query',query),expected,{PATH:parent,...environment})
  search('test@example.com',/IPE_PRIVATE_OR_INVALID_TEXT/)
  assert.equal(search('river').status,'real-photo-required')
  assert.equal(search('outage').status,'search-unavailable')
  const result=search('bridge')
  assert.equal(result.status,'review-required')
  assert.equal(result.candidates[0].evidence.hit.rightsStatus,'unverified')
  assert.equal(result.candidates[0].sha256,sha(readFileSync(join(parent,'mock.png'))))
  assert.equal(scene('ledger').totalFen,0)
})

test('motion scene selection checks the effective view before handoff and binds the reviewed time window',native,t=>{
  for(const view of ['open','single']) {
    const focus={from:'壶嘴',to:'杯沿'}
    const {scene,fail,service}=setup(t,{},{motion:{shots:{S02:{mode:'hold',view,focus}}}})
    const {root}=scene('init')
    const request=read(join(root,'request.json'))
    assert.match(request.shots[1].camera,/壶嘴一次移至杯沿/)
    const draft=inventory(root,[none,target('S02')])
    if(view==='open') {
      fail(/SCENE_MOTION_VIEW_MISMATCH S02/,'preview')
      fail(/SCENE_MOTION_VIEW_MISMATCH S02/,'generate','--demand','wrong-view','--provider','aliyun')
      fail(/SCENE_MOTION_VIEW_MISMATCH S02/,'run','--demand','wrong-view')
      save(join(root,'ipe-batch.json'),{inventory:'inventory.json'})
      fail(/SCENE_MOTION_VIEW_MISMATCH S02/,'batch')
      assert.equal(scene('ledger').totalFen,0)
      fail(/SCENE_MOTION_VIEW_MISMATCH S02/,'lock','--expect',sha('placeholder'))
      assert.equal(existsSync(join(root,'approved.json')),false)
      continue
    }
    const bytes=image(), sourceSha256=sha(bytes)
    writeFileSync(join(root,'source.png'),bytes,{mode:0o600})
    save(join(root,'rights.json'),{schemaVersion:'workloom.scene-rights/v1',scope:draft.scope,sourceSha256,
      evidenceId:'offline-fixture',status:'approved',permissions:['derive','model-input','generated-output'],
      validFrom:new Date(Date.now()-60000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()})
    draft.views=[{...space,viewId:'cup',revision:1,stateRevision:1,origin:'illustration',evidenceId:'fixture',
      description:'壶嘴和杯沿同框',locationVerified:false,people:'none',watermark:'none',
      sourceRef:'source.png',sourceSha256,rightsRef:'rights.json'}]
    save(join(root,'inventory.json'),draft)
    const preview=scene('preview')
    assert.equal(preview.ready,true)
    fail(/SCENE_SELECTION_CHANGED/,'lock','--expect',sha('stale'))
    const lock=scene('lock','--expect',preview.selectionSha256)
    const candidate=read(service('prepare').file)
    assert.equal(candidate.sceneArchiveSha256,lock.sha256)
    assert.equal(candidate.shots[1].images[0].sha256,preview.shots[1].sha256)
    assert.ok(request.shots[1].camera.includes(candidate.shots[1].fields.timeline))
    assert.deepEqual(candidate.shots[1].motion.focus,focus)
  }
})

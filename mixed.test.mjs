// Exercise real Edit validators offline, without creating a real-person consent record.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { expand, plan, sha } from './plan.mjs'
import { load, video } from './studio.mjs'

// Edit's synthetic fixture uses four identical 1px PNGs. HappyWan requires distinct
// JPEGs. Generate four flat colour frames and bind their actual files and digests.
function jpegFixture(fixture) {
  const receipt=(path,bytes)=>{
    writeFileSync(path,bytes,{flag:'wx',mode:0o600})
    return {path,realPath:realpathSync(path),bytes:bytes.length,sha256:sha(bytes)}
  }
  const {entry,files,root,sourceDir,manifest,manifestPath,manifestRef}=fixture
  const colors=['red','green','blue','yellow']
  for(const [i,angle] of Object.keys(files).entries()) {
    const pixels=execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',
      'color=c='+colors[i]+':s=320x320','-frames:v','1','-c:v','mjpeg','-f','image2pipe','pipe:1'],{timeout:10000})
    const source=receipt(join(sourceDir,angle+'.jpg'),pixels)
    const output=receipt(join(root,angle+'.jpg'),readFileSync(source.path))
    files[angle]=source
    entry.files[angle]=output.path
    entry.artifacts[angle]=output
    Object.assign(entry.reuseReceipts[angle],{source,output})
  }
  writeFileSync(manifestPath,JSON.stringify(manifest))
  manifestRef.sha256=sha(readFileSync(manifestPath))
  fixture.persistIndex()
}

async function exercise(root) {
  const {portraitReuseFixture}=await video('portrait-reuse.test-support')
  const reuse=await video('portrait-reuse-acceptance')
  const {compilePromptShot}=await load('packages/video-studio/src/prompt-compiler')
  const {compileProviderRequest,verifiedProviderPrompt}=await video('gen/compiled-request')
  const {verifyHappyWanMedia}=await video('gen/happywan-reference')
  const model=(await video('gen/catalog')).getModel('happywan')
  const fixture=portraitReuseFixture(root,'mixed-synthetic')
  jpegFixture(fixture)
  const proof=reuse.acceptPortraitArchiveReuse(fixture.input)
  const evidence=reuse.portraitReuseEvidence(proof)
  const verify=()=>reuse.verifyPortraitArchiveReuseAcceptance({...fixture.input,proof,evidence})
  verify()
  const copies=reuse.readCurrentPortraitArchiveCopies(fixture.input)
  assert.equal(copies.realPersonConsent,undefined)
  const {id,name,angles}=copies.character
  const profile=JSON.parse(readFileSync(copies.profile.path))
  assert.equal(profile.authorization.status,'synthetic-no-real-person')
  const actor={id,name,wardrobe:{detail:profile.wardrobe}}
  const refs=angles.map(a=>'portrait-set://'+id+'/v'+copies.selectionReceipt.selectedVersion+'/'+a)
  const images=copies.outputs.map(({bytes,sha256})=>({bytes,sha256,role:'reference_image',mediaType:'image/jpeg'}))
  const assets=images.map((item,i)=>({...item,field:'portraits',sourceRef:relative(root,copies.outputs[i].path)}))
  const urls=copies.outputs.map(f=>'data:image/jpeg;base64,'+readFileSync(f.path).toString('base64'))
  const brief={seconds:14,language:'en',style:'清晨逆光',location:'山坡',character:id,cast:[true,false,true],
    beats:[
      {subject:'合成主持人',cast:true,scene:'树旁',action:'手指山坡',line:'Look at the hill.'},
      {subject:'一只山羊',cast:false,scene:'树下',action:'山羊低头吃草',line:'It is quiet here.'},
      {subject:'合成主持人',cast:true,scene:'树旁',action:'微笑点头',line:'Enjoy the morning.'}
    ]}
  const result=plan(brief)
  assert.equal(result.ready,true)
  const entries=result.shots.map(shot=>{
    const fields=expand(shot,brief.style,actor,refs,brief)
    return {source:{shotId:shot.id,sceneType:'content',duration:shot.seconds,fields,portraits:fields.portraits},
      compile:{titleCard:false,assets:shot.card.cast?assets:[],
        delivery:{aspectRatio:'9:16',resolution:'480p',fps:24,format:'mp4',generateAudio:true},
        model:{modelId:model.id,provider:model.provider,providerModel:model.providerModel,version:'offline-synthetic',
          modes:model.modes,...model.limits,cameraFixedSupported:false}}}
  })
  assert.throws(()=>reuse.verifyRealPortraitPromptShots(copies,entries,root),/缺少本次真人授权/)
  const bodies=entries.map(({source,compile},i)=>{
    const {prompt,contract,hardErrors,fieldValues}=compilePromptShot(source,compile)
    assert.deepEqual(hardErrors,[])
    const visible=brief.cast[i]
    assert.equal(contract.fieldCount,25)
    assert.deepEqual(source.portraits,visible?refs:'NONE')
    assert.match(fieldValues.dialogue,visible?/面对镜头/:/画外旁白/)
    assert.match(fieldValues.audio,/英语/)
    const request=compileProviderRequest(model.provider,{refId:source.shotId,prompt,estimatedUnits:source.duration,
      params:{providerModel:model.providerModel,durationSec:source.duration,resolution:'480p',aspectRatio:'9:16',
        generateAudio:true,outputFormat:'mp4',referenceImageUrls:visible?urls:[],negativePrompt:fieldValues.negative}},
      {workspaceId:'offline-test-only'})
    const text=verifiedProviderPrompt(request,request.payloadHash,prompt)
    assert.ok(text.includes(brief.beats[i].line) && text.includes(brief.location))
    assert.equal(text.includes(name),visible)
    const body=JSON.parse(request.bodyJson)
    verifyHappyWanMedia(body,visible?images:[])
    return body
  })
  assert.deepEqual(bodies.map(b=>b.input.media?.length??0),[4,0,4])
  assert.deepEqual(bodies.map(b=>b.parameters.reference_task_type),['reference','auto','reference'])
  assert.deepEqual(bodies[0].input.media,bodies[2].input.media)
  assert.throws(()=>verifyHappyWanMedia(bodies[1],images))
  assert.throws(()=>verifyHappyWanMedia(bodies[0],[]))
  assert.throws(()=>verifyHappyWanMedia(bodies[2],[...images].reverse()))
  writeFileSync(copies.outputs[0].path,'changed fixture bytes')
  assert.throws(verify,/PORTRAIT_REUSE_UNVERIFIED/)
}

if(process.argv[2]==='--synthetic-mixed') {
  const sandbox=realpathSync(mkdtempSync(join(tmpdir(),'archive-')))
  try { await exercise(sandbox) }
  finally { rmSync(sandbox,{recursive:true,force:true}) }
} else {
  const edit=resolve(process.env.EDIT_ROOT??join(import.meta.dirname,'../edit'))
  test('synthetic archive → host, uncast narration, host → ordered HappyWan wire bytes',
    {skip:existsSync(join(edit,'node_modules/tsx/package.json'))?false:'Set EDIT_ROOT to Edit with dependencies installed'},t=>{
      const root=realpathSync(mkdtempSync(join(tmpdir(),'mini-mixed-')))
      t.after(()=>rmSync(root,{recursive:true,force:true}))
      execFileSync(process.execPath,['--import','tsx',import.meta.filename,'--synthetic-mixed'],
        {cwd:edit,env:{PATH:process.env.PATH,HOME:root,TMPDIR:root},timeout:60000,stdio:'pipe'})
    })
}

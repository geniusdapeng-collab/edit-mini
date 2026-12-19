// Local, single-operator Edit Mini. Run from the pinned Edit checkout under its tsx loader.
import { existsSync, readFileSync, realpathSync, lstatSync, mkdirSync } from 'node:fs'
import { join, resolve, relative, basename } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { plan, expand, requireThat as check, sha, fingerprint } from './plan.mjs'
import { assertYouthPlan, verifyYouthReview, YOUTH_STANDARD } from './youth.mjs'

import { currentEdit, currentDraft, immutable, privateDir, progress, readLocal, reviewPath } from './revisions.mjs'
export { immutable, privateDir }
export const revisions=[currentEdit,'2e6de55baf2aea281847b98a396f3d87fb40b408','9222ea3982206c53600a175803ce5c0c4fd3ec00','755f0511bdc10cf03ee842d4964db8b802c1cf45','97686636ace60f43d70557e4671eab9b2fde0442','747720ca4c3088cad52bd206296adb583d466aea','900d92fe78cfae2ec942930b4c737f434d34c0c8','e88fed26bf661948c65c8003d1d0b2a7db0be77f','789602ce5cf4011de551280c3127ab01a9458460']
export const load=path=>import(pathToFileURL(resolve(path+'.ts')))
export const video=path=>load('apps/server/src/video/'+path)
export const read=file=>JSON.parse(readFileSync(file,'utf8'))
export const envForTools=()=>({PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR})
export function validateRoute(route,draft) {
  const config=route.input.metadata.brief
  const req=config.productionRequirements
  check(typeof route.input.intent==='string' && route.input.intent.trim() &&
    (draft.intent===undefined || draft.intent===route.input.intent) && route.state==='plan' && config.duration===draft.seconds && config.videoModelId==='happywan' &&
    config.aspectRatio==='9:16' && config.audio===true && req.nativeAudio===true && req.frameRate===24 &&
    req.resolution==='480p' && req.titleCard===false && req.openWithCover===true && req.subtitleMode==='burned' &&
    ['location','scene','language'].every(key=>config[key]===draft[key]) &&
    (config.style===undefined || config.style===draft.style) &&
    config.character===(draft.character??'none') && config.productId===draft.product,'route mismatch')
  return config
}

async function portraits(dir,project,route,config,init) {
  if(config.character==='none') return null
  const manifest={path:join(dir,'private/manifest.json'),sha256:config.constraints.portraitReuseSha256}
  Object.assign(process.env,{HR_PORTRAIT_REUSE_MANIFEST:manifest.path,
    HR_REAL_PORTRAIT_MANIFEST_SHA256:manifest.sha256,HR_REAL_PORTRAIT_TASK_ID:project.projectId,
    HR_PORTRAIT_ENABLED:'1',HR_DEFER_RENDER:'1'})
  const reuse=await video('portrait-reuse-acceptance')
  const archive=reuse.loadPortraitReuseManifest(manifest.path,manifest.sha256)
  const actor=archive.characters[0]
  check(actor.id===config.character && archive.approvedSelection.rawIntent===route.input.intent,'wrong actor or intent')
  const {workDir,projectId}=project
  if(init) {
    reuse.bindRealPortraitProject(archive,project)
    const {createPortraitRuntime}=await load('packages/video-studio/src/portrait-runtime')
    const runtime=createPortraitRuntime({workDir,projectId,archivedCharacters:archive,
      archivedCharactersOnly:true,apiKey:'',model:''})
    const selected=runtime.preparePlan({characterTasks:[{characterId:actor.id,characterName:actor.name}]})
    for (const task of selected.characterTasks[0].portraits) await runtime.apiRender(task)
  }
  const copies=reuse.readCurrentPortraitArchiveCopies({workDir,projectId,manifest})
  const profile=read(copies.profile.path)
  const refs=copies.character.angles.map(k=>'portrait-set://'+actor.id+'/v'+actor.version+'/'+k)
  const assets=copies.outputs.map(f=>({field:'portraits',mediaType:'image/jpeg',role:'reference_image',
    sha256:f.sha256,bytes:f.bytes,sourceRef:relative(workDir,f.path).split('\\').join('/')}))
  const urls=copies.outputs.map(f=>'data:image/jpeg;base64,'+readFileSync(f.path).toString('base64'))
  return {actor,refs,assets,urls,copies,reuse,tone:profile.persona?.tone}
}

export function verifyCheckout() {
  const git=(...args)=>execFileSync('git',args,{encoding:'utf8',env:envForTools()}).trim()
  const revision=git('rev-parse','HEAD')
  check(revisions.includes(revision) && !git('status','--porcelain') &&
    read('product.manifest.json').productId==='workloom-ai-video-edit','Edit revision or worktree mismatch')
  return revision
}

export function verifyFacts(dir, facts, product) {
  check(Array.isArray(facts.sources) && (!product || facts.sources.length>0) && facts.limits?.trim(),'missing evidence')
  for (const source of facts.sources) {
    check(typeof source.file==='string' && basename(source.file)===source.file && !source.file.includes('\\') &&
      /[.](md|txt|html|json)$/i.test(source.file),'invalid evidence path')
    const path=join(dir,source.file)
    const stat=lstatSync(path)
    check(stat.isFile() && stat.size<=4194304 && realpathSync(path)===path,'unsafe evidence')
    const data=readFileSync(path)
    check(sha(data)===source.sha256 && typeof source.quote==='string' && source.quote.trim().length>=4 &&
      data.includes(source.quote),'unverified evidence')
  }
}

// JSON is the persistent review boundary. Optional fields may be absent.
export const reviewData = value => JSON.parse(JSON.stringify(value))
export const versionFile = (dir,digest)=>join(dir,'candidate.'+digest+'.json')

export async function prepare(dir,init=false) {
  privateDir(dir)
  privateDir(join(dir,'private'))
  const revision=verifyCheckout()
  const draft=currentDraft(dir)
  const {raw,editRevision}=draft
  check(editRevision ? editRevision===revision : revision!==currentEdit,'Use the original Edit revision for this task')
  const route=read(join(dir,'route.json'))
  check(route.capabilityId==='edit.video.workflow.plan' && route.previewOnly===true &&
    route.paidCalls===0 && route.delivered===false,'missing native plan')
  const config=validateRoute(route,raw)
  if(editRevision) check(config.style===raw.style,'project style changed')
  const uid=process.getuid()
  const owner=read(join(dir,'private/authority.json'))
  check(owner.uid===uid && owner.intent===route.input.intent && owner.authority?.trim() &&
    /^[a-zA-Z0-9_-]{8,120}$/.test(owner.projectId),'unbound owner or project')
  const {projectId}=owner
  const scope={tenantId:'local-'+uid,workspaceId:'edit-mini-'+uid}
  const workDir=join(dir,'studio/workspaces',scope.workspaceId)
  mkdirSync(workDir,{recursive:true,mode:0o700})
  privateDir(workDir)
  process.env.HR_WORK_DIR=join(dir,'studio')
  const result=plan(raw)
  if(result.youth) assertYouthPlan(result.youth)
  const cache=join(dir,'shots')
  mkdirSync(cache,{mode:0o700,recursive:true})
  privateDir(cache)
  for(const shot of result.shots) if(!shot.error) immutable(join(cache,shot.key+'.json'),shot.card)
  check(result.ready,JSON.stringify(result.shots.filter(s=>s.error)))
  const facts=read(join(dir,'facts.json'))
  check(result.budget.withinDefaultProjectCap && result.budget.quoteFen<=owner.capFen,'project budget exceeded')
  verifyFacts(dir,facts,raw.product)
  let product
  if(raw.product) {
    check(/^[a-z0-9-]+$/.test(raw.product),'invalid product')
    const path='bundles/ai-video/library/products/'+raw.product+'/profile.json'
    product=read(path)
    check(product.id===raw.product && sha(readFileSync(path))===facts.productSha256 &&
      [product.displayName,...product.aliases??[]].includes(config.product),'product mismatch')
  }
  let productBindingPin
  if(product) {
    const {productPin}=await video('product-binding')
    productBindingPin=productPin(process.env)
    check(productBindingPin,'PRODUCT_CONFIG_MISSING: 商品镜头需要已审核的工坊商品图配置')
  }
  const {scenePin}=await import('./scene.mjs')
  const pin=await scenePin(dir,{...scope,projectId},result.shots)
  const scenes=pin ? await video('scene-binding') : null
  const person=await portraits(dir,{...scope,workDir,projectId},route,config,init && !existsSync(join(dir,'g7.json')))
  const {getModel}=await video('gen/catalog')
  const model=getModel('happywan')
  check(model.availability==='wired' && model.pricing.cny===0.3,'recheck model pricing')
  const delivery={aspectRatio:config.aspectRatio,resolution:'480p',fps:24,format:'mp4',generateAudio:true}
  const capabilities={modelId:model.id,provider:model.provider,providerModel:model.providerModel,version:revision,
    modes:model.modes,...model.limits,cameraFixedSupported:false}
  let photography
  if(result.motion) {
    check(editRevision===currentEdit,'MOTION_STALE Edit revision')
    const {enrichMotion}=await import('./motion-edit.mjs')
    photography=reviewData(await enrichMotion(raw,result.shots,revision))
    check(['edit-mini/motion-edit-v1','edit-mini/motion-edit-v2'].includes(photography?.schema) && photography.shots.length===result.shots.length &&
      photography.shots.every((item,i)=>item.shotId===result.shots[i].id && typeof item.instruction==='string'),
      'MOTION_STALE technique order')
  }
  const entries=result.shots.map((s,i)=>{
    const visible=s.card.cast
    const fields=expand(s,raw.style,person?.actor,person?.refs,raw,photography?.shots[i].instruction)
    const source={shotId:s.id,sceneType:'content',duration:s.seconds,fields,portraits:fields.portraits}
    if(person) source._workloomNarrativePortrait={characterId:person.actor.id,portraitVersion:person.actor.version,
      sceneId:s.id,visible,angles:visible?person.copies.character.angles:[]}
    return {source,compile:{delivery,model:capabilities,assets:visible?[...person.assets]:[],titleCard:false}}
  })
  if(person) person.reuse.verifyRealPortraitPromptShots(person.copies,entries,workDir)
  let productBindingId
  let productMedia
  if(productBindingPin) {
    const {attachProductBindings,productMediaReader}=await video('product-binding')
    const round=draft.revision+1
    productBindingId=attachProductBindings(productBindingPin,{...scope,projectId},round,entries)
    check(productBindingId,'PRODUCT_BINDING_MISSING')
    productMedia=productMediaReader(process.env,{...scope,projectId},entries.map(entry=>entry.source),round,productBindingId)
  }
  if(product && String(product.specs?.appearance??'').includes('眼镜')) for(const entry of entries) {
    if(!/戴(?:着|上)?\s*千问\s*AI\s*眼镜\s*N1\s*Pro/u.test(String(entry.source.fields.character??''))) continue
    if(!entry.source.fields.costume.includes('眼镜')) continue
    entry.source.fields.costume=entry.source.fields.costume.replace(/[^。]*眼镜[^。]*。/u,'')
    if(process.env.EDIT_PRODUCT_WORN_REFERENCE==='1') {
      entry.source.fields.consistency='保持参考图同一人的脸型、发型、服装和千问 AI 眼镜 N1 Pro 的外观；忽略照相背景'
    } else {
      entry.source.fields.consistency='定妆照只用于同一人的脸型、发型和服装，不采用其中的眼镜；本镜唯一眼镜以商品参考图为准，忽略照相背景'
      entry.source.fields.negative=entry.source.fields.negative.replace(/。?$/u,'')
        +'；不沿用定妆照中出现的眼镜，不生成商品参考图之外的眼镜。'
    }
  }
  if(pin) scenes.attachSceneBindings(pin,{...scope,projectId},entries)
  if(photography) for(const [i,entry] of entries.entries()) {
    const shot=result.shots[i]
    // HappyWan binds exactly one scene image and its fixed point of view.
    if(entry.compile.sceneReference) check(shot.motion.view==='single',
      'SCENE_MOTION_VIEW_MISMATCH '+shot.id+' requires view=single before locking the scene')
  }
  const gate=await video('prompt-quality-gate')
  const {compileProviderRequest,verifiedProviderPrompt}=await video('gen/compiled-request')
  const {verifyHappyWanMedia}=await video('gen/happywan-reference')
  const quality={mode:'enforce',projectId,runId:projectId,stageRunId:'g6-'+projectId,revision:draft.revision+1,shots:entries,
    upstreamContext:{brief:config,pipelineKind:product?'marketing':'narrative'},maxFinalPromptChars:model.limits.maxPromptChars}
  const compiled=gate.compilePromptPackage(quality)
  const contracts=compiled.map(c=>c.contract)
  const summary=gate.promptContractSummary(contracts)
  const {promptContractManifestHash}=await load('packages/video-studio/src/prompt-contract')
  const promptsSha256=promptContractManifestHash(contracts)
  const failures=compiled.filter(c=>c.hardErrors.length)
  if(failures.length) {
    const shotOutcomes=failures.map(({contract,hardErrors})=>({shotId:contract.shotId,
      status:'needs_upstream',findingCodes:[...new Set(hardErrors.map(e=>e.code))],nextAction:'fix_upstream'}))
    const findings=failures.flatMap(({contract,hardErrors})=>hardErrors.map(e=>({...e,shotId:contract.shotId})))
    throw Object.assign(Error('Compilation failed for '+shotOutcomes.map(s=>s.shotId).join(', ')),{
      diagnostic:{shotOutcomes,findings}})
  }
  const wires=compiled.map(({fieldValues,contract,prompt},i)=>{
    const {shotId}=contract
    const seconds=entries[i].source.duration
    const scene=entries[i].compile.sceneReference
    const media=scene ? scenes.sceneMedia(pin,scene) : null
    const reference=entries[i].compile.productReference
    const product=reference?productMedia(shotId):null
    const urls=[...(entries[i].source.fields.portraits==='NONE'?[]:person.urls),...(product?[product.url]:[]),...(media?[media.url]:[])]
    const images=entries[i].compile.assets.map(({role,mediaType,bytes,sha256})=>({role,mediaType,bytes,sha256}))
    const req={refId:shotId,prompt,estimatedUnits:seconds,params:{providerModel:model.providerModel,durationSec:seconds,
      resolution:'480p',aspectRatio:'9:16',generateAudio:true,outputFormat:'mp4',referenceImageUrls:urls,
      ...(product?{productReference:product.purpose}:{}),
      ...(media?{sceneReference:media.purpose}:{}),negativePrompt:fieldValues.negative}}
    const wire=compileProviderRequest(model.provider,req,{workspaceId:process.env.HAPPYWAN_WORKSPACE_ID})
    const text=verifiedProviderPrompt(wire,wire.payloadHash,prompt)
    verifyHappyWanMedia(JSON.parse(wire.bodyJson),images)
    check(Buffer.byteLength(wire.bodyJson)<24_000_000,'request too large')
    const row={shotId,prompt,promptSha256:contract.promptSha256,durationSec:seconds,fields:fieldValues,
      ...(reference?{productReference:reference}:{}),
      ...(scene?{sceneReference:scene}:{}),
      ...(images.length?{happyWanReferenceImages:images}:{})}
    const motion=result.shots[i].motion
    if(motion) {
      for(const k of Object.keys(motion.fields)) {
        const expected=entries[i].source.fields[k]
        check(fieldValues[k]===expected && text.includes(expected),'MOTION_STALE '+shotId+' '+k)
      }
    }
    const timing=editRevision ? {start:result.shots[i].start,line:result.shots[i].card.line} : {}
    return {wire,req,row,view:{shotId,seconds,...timing,...(motion?{motion,technique:photography.shots[i]}:{}),fields:fieldValues,text,images,parameters:wire.body.parameters,payloadHash:wire.payloadHash}}
  })
  const motion=photography ? { ...result.motion,edit:fingerprint(photography),
    advice:Object.fromEntries(Object.entries(photography).filter(([k])=>k!=='shots')) } : null
  const candidate=reviewData({schema:'edit-mini/review-v1',projectId,intent:route.input.intent,brief:config,style:raw.style,
    ...(editRevision?{editRevision,draftRevision:draft.revision,draftHash:draft.previous,language:raw.language??'zh'}:{}),
    ...(pin?{sceneArchiveSha256:pin.sha256}:{}),
    ...(motion?{motion}:{}),
    ...(result.youth?{creativeStandard:YOUTH_STANDARD.schema,youth:result.youth}:{}),
    facts,productAppearance:product?.specs?.appearance,persona:person?.tone,promptsSha256,summary,shots:wires.map(w=>w.view)})
  const digest=fingerprint(candidate)
  const source={projectId,...(pin?{sceneArchiveSha256:pin.sha256}:{}),...(productBindingId?{productBindingId,sourceAttempt:draft.revision+1}:{}),
    sourceStageRunId:'g6-'+projectId,promptsSha256,shots:wires.map(w=>w.row)}
  return {dir,projectId,owner,scope,candidate,digest,source,gate,quality,wires,draft,pin}
}

export function verifyMotionReview(candidate,approval) {
  check(/^[a-f0-9]{64}$/.test(candidate.motion?.digest) && Array.isArray(candidate.shots) &&
    candidate.shots.length>0 && Array.isArray(approval.shots) && approval.shots.length===candidate.shots.length,
    'Motion review scope mismatch')
  for(const [i,s] of candidate.shots.entries()) {
    const verdict=approval.shots[i]?.motion
    const move=s.motion?.beats?.find(b=>b.phase==='move')?.instruction
    // Evidence must quote an actual movement, focus or action, beyond the time code.
    const excerpt=verdict?.evidence
    check(typeof move==='string' && typeof excerpt==='string' && excerpt.length<=s.fields.timeline.length &&
      Array.from({length:Math.max(0,excerpt.length-3)},(_,n)=>n).some(n=>move.includes(excerpt.slice(n,n+4))) &&
      verdict.previousLanding===(candidate.shots[i-1]?.motion?.landing??null) &&
      verdict.nextOpening===(candidate.shots[i+1]?.motion?.opening??null),
      'Motion and cut review missing, stale or rejected '+s.shotId)
    check(verdict?.pass===true && verdict.digest===candidate.motion.digest &&
      typeof verdict.reason==='string' && verdict.reason.trim().length>=6 &&
      typeof verdict.evidence==='string' && verdict.evidence.trim().length>=4 &&
      s.fields.timeline.includes(verdict.evidence) && s.text.includes(verdict.evidence),
      'Motion and cut review missing, stale or rejected '+s.shotId)
  }
}

export async function approve(ctx) {
  const {dir,candidate,digest,gate,quality,source}=ctx
  const approval=readLocal(reviewPath(dir,digest))
  const snapshot=versionFile(dir,digest)
  check(isDeepStrictEqual(candidate,read(existsSync(snapshot)?snapshot:join(dir,'candidate.json'))) && approval.digest===digest &&
    typeof approval.reviewer==='string' && approval.reviewer.trim() &&
    ['facts','theme','requirements','continuity','delivery'].every(k=>approval[k]?.pass===true && typeof approval[k].reason==='string' && approval[k].reason.trim().length>=6),
    'G1–G4 or final review missing, stale or rejected')
  check(Array.isArray(approval.shots) && approval.shots.length===source.shots.length && approval.shots.every((s,i)=>
    s.shotId===source.shots[i].shotId && s.payloadHash===candidate.shots[i].payloadHash),'review scope mismatch')
  if(candidate.motion) verifyMotionReview(candidate,approval)
  if(candidate.youth) verifyYouthReview(candidate,approval)
  const report=await gate.evaluatePromptPackage({...quality,reviewer:{model:approval.reviewer,
    async review({contract}) { return approval.shots.find(s=>s.shotId===contract.shotId) }}})
  const revision=ctx.draft?.revision??0
  if(!report.g6Eligible) {
    const projection=gate.promptQualityRunProjection(report)
    const reviewSha256=fingerprint(approval)
    immutable(join(dir,'private','opinion.'+reviewSha256+'.json'),approval)
    progress(dir,{stage:'g6_rejected',revision,digest,reviewSha256,report:projection})
    throw Object.assign(Error('G6 rejected. Read status for shot diagnostics.'),{reported:true})
  }
  const current=gate.verifyCurrentPromptContracts(quality,candidate.summary)
  check(current.valid && isDeepStrictEqual(gate.promptContractSummary(report.shotContracts.map(c=>c.contract)),candidate.summary),'G7 drift')
  const decision={schema:'edit-mini/g7-v1',digest,source,reviewSha256:fingerprint(approval),reviewer:approval.reviewer,
    g6:report.semanticReports,contracts:candidate.summary}
  const frozen=join(dir,'g7.json')
  if(ctx.draft) check(currentDraft(dir).previous===ctx.draft.previous,'draft changed during review')
  if(existsSync(frozen)) check(isDeepStrictEqual(readLocal(frozen),reviewData(decision)),'locked G7 decision changed')
  immutable(frozen,decision)
  immutable(join(dir,'production-shots.json'),source)
  return fingerprint(decision)
}

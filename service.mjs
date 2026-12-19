import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync, writeFileSync, linkSync, unlinkSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { prepare, approve, immutable, envForTools, video, privateDir, verifyCheckout, versionFile } from './studio.mjs'
import { requireThat as check, sha, fingerprint } from './plan.mjs'
import { Ledger, ledgerPath } from './ledger.mjs'
import { processShot, recoverDispatch, dispatchStatus, productionStats } from './dispatch.mjs'
import { withTaskLock, assertUnlocked, currentDraft, checkBudget, revisionInput, lastProgress, progress, readLocal,
  appendRevision, compareReview, reviewPath, safeError, preparationStats } from './revisions.mjs'
import { YOUTH_STANDARD } from './youth.mjs'
import { TASK_LIMIT } from './budget.mjs'
export { processShot }

export async function qualify(ctx) {
  const {dir,owner,scope,wires,projectId}=ctx
  const {assertImageAccount}=await import('./scene.mjs')
  await assertImageAccount(dir,owner)
  const evidence=await approve(ctx)
  const {happyWanProjectCapFen}=await video('gen/submission-ledger')
  const {capFen,imageCapFen,otherFen:priorFen,taskCapFen,expiresAt}=checkBudget(owner)
  const otherFen=priorFen+imageCapFen
  const sum=wires.reduce((n,w)=>n+w.row.durationSec*30,0)
  check([capFen,otherFen,taskCapFen].every(Number.isSafeInteger) && otherFen>=0 &&
    sum<=capFen && capFen<=happyWanProjectCapFen(process.env.HAPPYWAN_PROJECT_CAP_CNY) &&
    capFen+otherFen<=taskCapFen && taskCapFen<=TASK_LIMIT,'task or project budget')
  for(const name of ['VIDEO_DAILY_CAP_CNY','VIDEO_MONTHLY_CAP_CNY']) {
    check(!process.env[name] || process.env[name]==='0','external account cap needs shared accounting')
  }
  const memberNo='uid-'+process.getuid()
  const params={...scope,memberNo,projectId,modelId:'happywan',capFen,expiresAt,
    aspectRatio:'9:16',resolution:'480p',generateAudio:true,
    payloads:wires.map(w=>({shotId:w.row.shotId,payloadHash:w.wire.payloadHash}))}
  const path=join(dir,'private/scope.json')
  immutable(path,params)
  const env=envForTools()
  for(const name of ['HR_WORK_DIR','HR_PORTRAIT_REUSE_MANIFEST','HR_REAL_PORTRAIT_MANIFEST_SHA256',
    'HR_REAL_PORTRAIT_TASK_ID','HAPPYWAN_WORKSPACE_ID','PII_SALT','EDIT_ASSET_WORKSHOP_ROOT',
    'EDIT_PRODUCT_ASSET_ID','EDIT_PRODUCT_REVISION_ID','EDIT_PRODUCT_VIEW','EDIT_ASSET_TENANT_ID','EDIT_ASSET_WORKSPACE_ID'])
    if(process.env[name]) env[name]=process.env[name]
  if(ctx.pin) {
    env.HR_SCENE_ARCHIVE_MANIFEST=ctx.pin.path
    env.HR_SCENE_ARCHIVE_SHA256=ctx.pin.sha256
  }
  const grant=execFileSync(process.execPath,['--import','tsx','scripts/tools/render-task-grant.mts',
    '--source',join(dir,'production-shots.json'),'--scope',path,'--decision',join(dir,'private/authority.json')],
    {encoding:'utf8',env,timeout:60000})
  const {matchRenderTask}=await video('g8-task')
  const permissions=wires.map(({row,wire})=>{
    const {shotId,durationSec}=row
    const payloadHash=wire.payloadHash
    const requestHash=fingerprint({scope,projectId,shotId,evidence,payloadHash})
    const qualificationId='mini-'+requestHash
    const script={project_id:projectId,shot_id:shotId,md:row.prompt,fields:{...row.fields,production:{
      sourceStageRunId:ctx.source.sourceStageRunId,promptsSha256:ctx.source.promptsSha256,qualificationId}}}
    const bound=matchRenderTask(grant,{scope,actor:memberNo,actorRole:'owner',script},{
      modelId:'happywan',allowOverage:false,qualificationId,shotId,durationSec,
      estimatedCny:durationSec*30/100,payloadHash,requestHash})
    check(bound,'missing permission')
    return {shotId,requestHash,approvalId:bound.approvalId,grantSha256:bound.grantSha256,payloadHash,fen:bound.shot.fen}
  })
  const binding={project:projectId,digest:fingerprint({evidence,permissions}),capFen,otherFen,taskCapFen,expiresAt}
  const receipt=join(dir,'authorization-receipt.json')
  const fresh=!existsSync(receipt)
  const saved={binding,permissions,...(ctx.draft.editRevision ? {
    editRevision:ctx.draft.editRevision,providerWorkspaceSha256:workspaceDigest()
  } : {})}
  immutable(receipt,saved)
  if(fresh) progress(dir,{stage:'authorized',revision:ctx.draft.revision,digest:ctx.digest})
  return saved
}

export function validateMedia(file,seconds) {
  const info=JSON.parse(execFileSync('ffprobe',['-v','error','-protocol_whitelist','file','-format_whitelist','mov',
    '-count_frames','-show_streams','-of','json',file],{env:envForTools(),timeout:60000}))
  const v=info.streams.find(s=>s.codec_type==='video')
  const a=info.streams.find(s=>s.codec_type==='audio')
  check(v?.width===480 && v.height>=832 && v.height<=864 && !(v.height%2) && v.avg_frame_rate==='24/1' &&
    (!v.sample_aspect_ratio || v.sample_aspect_ratio==='1:1') && !v.side_data_list?.some(s=>s.rotation) &&
    Math.abs(Number(v.duration)-seconds)<=1/24+0.001 && Math.abs(Number(v.start_time??0)-Number(a?.start_time??0))<0.05 &&
    Math.abs(Number(v.nb_read_frames)-24*seconds)<=1 && a && Math.abs(Number(a.duration)-seconds)<=0.10,
    'source media mismatch')
  execFileSync('ffmpeg',['-nostdin','-v','error','-xerror','-protocol_whitelist','file','-format_whitelist','mov',
    '-i',file,'-f','null','-'],{env:envForTools(),timeout:60000})
  return {width:v.width,height:v.height,frames:Number(v.nb_read_frames),fps:24,audio:a.codec_name}
}

export async function recover(provider,taskId,file,seconds) {
  for(let n=0;n<240;n++){
    let result
    try { result=await provider.poll(taskId) }
    catch (err) {
      if(n>=239 || !/fetch failed|timeout|timed out|HTTP 5\d\d/i.test(err.message)) throw err
      await delay(5000)
      continue
    }
    check(result.status!=='failed','provider failed, reservation retained')
    if(result.status!=='succeeded') { await delay(5000); continue }
    check(result.actualUnits===seconds,'duration or usage differs')
    // An interruption between download and settlement may leave a same-named file.
    // Trust it only after comparing it to the provider's bytes for this exact task.
    {
      const response=await fetch(result.uri,{redirect:'error',signal:AbortSignal.timeout(120000)})
      check(response.ok,'download failed')
      const bytes=Buffer.from(await response.arrayBuffer())
      check(bytes.length>0,'empty download')
      const tmp=file+'.'+randomUUID()+'.mp4'
      writeFileSync(tmp,bytes,{mode:0o600,flag:'wx',flush:true})
      try {
        validateMedia(tmp,seconds)
        try { linkSync(tmp,file) }
        catch (error) {
          if (error.code!=='EEXIST') throw error
          check(realpathSync(file)===file && sha(readFileSync(file))===sha(bytes),'source digest conflict')
        }
      } finally { unlinkSync(tmp) }
    }
    check(realpathSync(file)===file,'media path')
    return validateMedia(file,seconds)
  }
  throw Error('poll timeout, resume original ID')
}

export function savedRun(dir) {
  privateDir(dir)
  const {binding,permissions,providerWorkspaceSha256,editRevision}=readLocal(join(dir,'authorization-receipt.json'))
  const input=join(dir,'private/input-pin.json')
  if(existsSync(input) || editRevision!==undefined || providerWorkspaceSha256!==undefined) {
    check(/^[a-f0-9]{64}$/.test(providerWorkspaceSha256) && /^[a-f0-9]{40}$/.test(editRevision) &&
      readLocal(input).editRevision===editRevision,'invalid recovery scope')
  }
  if(existsSync(join(dir,'g7.json'))) {
    const evidence=fingerprint(readLocal(join(dir,'g7.json')))
    check(fingerprint({evidence,permissions})===binding.digest,'changed approval or permissions')
  }
  const projectId=binding.project
  check(typeof projectId==='string' && /^[a-zA-Z0-9_-]{8,120}$/.test(projectId) &&
    Array.isArray(permissions) && permissions.length>0 && permissions.length<=90,'invalid saved scope')
  const wires=permissions.map(({shotId,payloadHash,fen},i)=>{
    const durationSec=fen/30
    check(shotId==='S'+String(i+1).padStart(2,'0') && /^[0-9a-f]{64}$/.test(payloadHash) &&
      Number.isSafeInteger(fen) && Number.isInteger(durationSec) && durationSec>=2 && durationSec<=45,'invalid saved shot')
    return {row:{shotId,durationSec},wire:{payloadHash}}
  })
  return {dir,projectId,wires,binding,permissions,providerWorkspaceSha256,editRevision}
}

export function localStatus(ctx,db) {
  const authorizationExpired=!(Date.parse((ctx.binding??ctx.owner).expiresAt)>Date.now())
  const rows=ctx.wires.map(({row,wire})=>{
    const shot=row.shotId
    const item=db?.get(ctx.projectId,shot)
    if (item) check(item.payloadHash===wire.payloadHash && item.fen===row.durationSec*30,'receipt mismatch')
    else check(!['private/'+shot+'.reservation.json',shot+'.receipt.json',shot+'.mp4'].some(f=>existsSync(join(ctx.dir,f))),
      'local evidence without ledger record, reconcile before continuing')
    return {shot,authorizationExpired,...(item??{state:'not-submitted'}),...dispatchStatus(ctx.dir,ctx.projectId,shot,item)}
  })
  const unresolved=rows.find(row=>row.state==='reserved')
  for(const row of rows) {
    if(row.state!=='not-submitted') continue
    if(unresolved) Object.assign(row,{blockedBy:unresolved.shot,nextAction:unresolved.nextAction})
    else if(authorizationExpired) row.nextAction='authorization_expired'
  }
  return rows
}

function workspaceDigest() {
  const id=process.env.HAPPYWAN_WORKSPACE_ID?.trim()
  check(id,'missing provider workspace')
  return sha(id)
}

export function verifyRecoveryScope({editRevision,providerWorkspaceSha256},revision) {
  // Only old projects lack both fields. Their original dispatches predate input pins.
  if(editRevision===undefined && providerWorkspaceSha256===undefined) return
  check(revision===editRevision && providerWorkspaceSha256===workspaceDigest(),'Edit revision or provider workspace changed')
}

async function connect(scope) {
  verifyRecoveryScope(scope,verifyCheckout())
  const {buildVideoGenPool,submitHappyWanReference,happyWanRejectionSummary}=await video('gen/providers')
  const provider=buildVideoGenPool().get('happywan')
  check(provider && await provider.healthy(),'provider unavailable')
  return {provider,submitHappyWanReference,happyWanRejectionSummary}
}

async function run(ctx,command) {
  const {dir,projectId,wires}=ctx
  if(command==='check') return qualify(ctx)
  const filePath=ledgerPath()
  const noSubmit=command==='recover'
  if(noSubmit) check(existsSync(filePath),'missing ledger, reconcile before continuing')
  const db=new Ledger(filePath)
  try {
    localStatus(ctx,db)
    if(noSubmit) {
      const binding=db.binding(projectId)
      check(binding && binding.digest===ctx.binding.digest,'missing or mismatched project binding')
    }
    let auth,connection
    if(!noSubmit) {
      auth=await qualify(ctx)
      const {assertImageAccount}=await import('./scene.mjs')
      await assertImageAccount(dir,ctx.owner,true)
      db.bind(auth.binding)
    }
    // Reconcile durable acknowledgements before any new dispatch. One unresolved order
    // freezes the entire project, even when a different shot appears unsubmitted.
    const permissions=noSubmit?ctx.permissions:auth.permissions
    for(const permission of permissions) {
      const row=db.get(projectId,permission.shotId)
      if(row?.state==='reserved') {
        const reconciled=recoverDispatch(db,dir,projectId,permission)
        check(reconciled?.taskId,'unresolved submission, retain reservation and reconcile')
      }
    }
    const completed=[]
    for(const [i,{req,row,wire}] of wires.entries()) {
      const {shotId,durationSec}=row
      const file=join(dir,shotId+'.mp4')
      let entry=db.get(projectId,shotId)
      if(!entry && noSubmit) continue
      if(!entry) {
        check(!existsSync(file),'unbound local media')
        const fresh=await prepare(dir)
        check(fresh.digest===ctx.digest,'stale source')
        const now=await qualify(fresh)
        check(now.binding.digest===auth.binding.digest,'stale review')
        connection??=await connect(auth??ctx)
        const {provider,submitHappyWanReference}=connection
        entry=await processShot(db,projectId,auth.permissions[i],
          ()=>row.happyWanReferenceImages ? submitHappyWanReference(provider,req,wire) : provider.submit(req),dir,connection.happyWanRejectionSummary)
        console.error(shotId,'accepted',entry.taskId)
      }
      check(entry.taskId && entry.payloadHash===wire.payloadHash,'unknown or mismatched submission')
      let media
      if(entry.state==='settled' && existsSync(file)) {
        check(realpathSync(file)===file && sha(readFileSync(file))===entry.sha256,'settled source changed')
        media=validateMedia(file,durationSec)
      } else {
        connection??=await connect(auth??ctx)
        media=await recover(connection.provider,entry.taskId,file,durationSec)
      }
      const digest=sha(readFileSync(file))
      db.settle(projectId,shotId,durationSec*30,digest)
      const done={shotId,seconds:durationSec,...media,...db.get(projectId,shotId)}
      immutable(join(dir,shotId+'.receipt.json'),done)
      completed.push(done)
      console.error(shotId,'verified',digest)
      if(command==='first') break
    }
    return completed
  } finally { db.close() }
}

// Prefill immutable identities only. An unanswered item is never an approval.
export function reviewForm({candidate,digest,gate}) {
  const sections=['facts','theme','requirements','continuity','delivery']
  return {
    digest,reviewer:null,
    ...Object.fromEntries(sections.map(k=>[k,{pass:null,reason:''}])),
    ...(candidate.youth?{youth:{standard:candidate.youth.standard,score:candidate.youth.score,
      pass:null,evidence:'',reason:'',question:YOUTH_STANDARD.reviewQuestion}}:{}),
    questions:gate.SEMANTIC_QUALITY_QUESTION,
    shots:candidate.shots.map(({shotId,payloadHash,motion},i)=>({
      shotId,payloadHash,
      ...(motion?{motion:{digest:candidate.motion.digest,pass:null,evidence:'',reason:'',
        question:'引用本镜时间轴，核对主体、运镜、焦点、参考视角与前后切点。说明可行性或退修原因。',
        previousLanding:candidate.shots[i-1]?.motion?.landing??null,
        nextOpening:candidate.shots[i+1]?.motion?.opening??null}}:{}),
      checks:gate.SEMANTIC_QUALITY_CHECK_IDS.map(id=>({id,pass:null,field:'',evidence:''})),
      commonSense:[{field:'',evidence:'',expectation:'',verdict:null}]
    }))
  }
}

function beforeAuthorization(dir) {
  privateDir(dir)
  privateDir(join(dir,'private'))
  if(!existsSync(join(dir,'route.json'))) {
    return {stage:'initializing',nextAction:'init_same_inputs',paidCalls:0}
  }
  const draft=currentDraft(dir)
  const last=lastProgress(dir)
  const g7=join(dir,'g7.json')
  const locked=existsSync(g7)
  const current=last?.revision===draft.revision ? last : null
  const stage=locked ? 'g7_locked' : current?.stage ?? (draft.revision?'revised':'initialized')
  const digest=locked ? readLocal(g7).digest : current?.digest??draft.previous
  const actions={g7_locked:'resume_handoff',g6_rejected:'read_findings',review_failed:'correct_review',
    compile_failed:'repair_input',scene_required:'resolve_scene',prepared:'review'}
  return {stage,revision:draft.revision,digest,editRevision:draft.editRevision,locked,
    nextAction:actions[stage]??'prepare',...(current?{last:current}:{})}
}

function publishCandidate(ctx) {
  const {dir,digest,candidate,draft}=ctx
  const file=versionFile(dir,digest)
  const form=join(dir,'questions.'+digest+'.json')
  immutable(file,candidate)
  immutable(form,reviewForm(ctx))
  const result={digest,revision:draft.revision,shots:ctx.wires.length,file,form,
    review:join(dir,'review.'+digest+'.json')}
  const parent=draft.history.at(-1)
  if(parent && existsSync(versionFile(dir,parent.digest))) {
    const before=readLocal(versionFile(dir,parent.digest))
    check(fingerprint(before)===parent.digest && before.draftHash===parent.previous,'invalid prior candidate')
    const prior=parent.opinion ? readLocal(join(dir,'private','opinion.'+parent.opinion+'.json')) : null
    if(prior) check(fingerprint(prior)===parent.opinion,'changed prior opinion')
    result.comparison=join(dir,'changes.'+digest+'.json')
    const comparison=compareReview(before,candidate,prior)
    result.changedShots=comparison.filter(item=>item.changes.length).map(item=>item.shotId)
    immutable(result.comparison,{digest,parent:parent.digest,shots:comparison})
  }
  const last=lastProgress(dir)
  if(last?.digest!==digest || !['prepared','g6_rejected','review_failed'].includes(last.stage)) {
    progress(dir,{stage:'prepared',revision:draft.revision,digest,changedShots:result.changedShots??[]})
  }
  return result
}

async function compileDraft(dir,initialize=false) {
  try { return await prepare(dir,initialize) }
  catch(error) {
    const state=currentDraft(dir)
    const scene=/\b(?:SCENE_|IPE_)/.test(error.message)
    progress(dir,{stage:scene?'scene_required':'compile_failed',revision:state.revision,digest:state.previous,
      problem:safeError(error),...(error.diagnostic?{report:error.diagnostic}:{})})
    throw error
  }
}

async function revise(dir,patchFile) {
  assertUnlocked(dir)
  const draft=currentDraft(dir)
  check(draft.editRevision===verifyCheckout(),'stale Edit checkout')
  const input=revisionInput(patchFile)
  const state=beforeAuthorization(dir)
  check(state.digest===input?.digest,'stale revision digest')
  let opinion
  if(state.digest!==draft.previous) {
    const current=await compileDraft(dir)
    check(current.digest===state.digest,'candidate changed since review')
    const saved=readLocal(versionFile(dir,current.digest))
    check(fingerprint(saved)===current.digest,'candidate history mismatch')
    const file=reviewPath(dir,current.digest)
    if(existsSync(file)) {
      const old=readLocal(file)
      if(old.digest===current.digest) {
        opinion=fingerprint(old)
        immutable(join(dir,'private','opinion.'+opinion+'.json'),old)
      }
    }
  } else check(['compile_failed','scene_required','revised'].includes(state.stage),'prepare before revising')
  const revision=appendRevision(dir,draft,input,opinion)
  progress(dir,{stage:'revised',revision:revision.revision,digest:revision.hash})
  return publishCandidate(await compileDraft(dir,true))
}

function readProduction(dir,stats) {
  const ctx=savedRun(dir)
  const file=ledgerPath()
  const db=existsSync(file) ? new Ledger(file,{readOnly:true}) : null
  try {
    const rows=localStatus(ctx,db)
    if(!stats) return rows
    return {...productionStats(dir,db),preparation:preparationStats(dir)}
  } finally { db?.close() }
}

export async function main(command,dir,pin) {
  check(dir && ['prepare','check','first','run','recover','status','stats','resume','revise'].includes(command),
    'usage: service.mjs prepare|check|first|run|recover|status|stats|resume|revise DIR [digest|patch-file]')
  const authorized=()=>existsSync(join(dir,'authorization-receipt.json'))
  if(command==='status'||command==='stats') {
    if(authorized()) return readProduction(dir,command==='stats')
    const state=beforeAuthorization(dir)
    return command==='stats'?{...state,preparation:preparationStats(dir)}:state
  }
  return withTaskLock(dir,async()=>{
    if(command==='recover'||(command==='resume' && authorized())) {
      const ctx=savedRun(dir)
      if(command==='resume') {
        check(pin && readLocal(join(dir,'g7.json')).digest===pin,'exact reviewed digest required')
        const rows=readProduction(dir,false)
        if(rows.every(row=>row.state==='not-submitted')) return {stage:'authorized',shots:rows,paidCalls:0}
      }
      return run(ctx,'recover')
    }
    if(command==='revise') return revise(dir,pin)
    if(command==='resume') {
      const state=beforeAuthorization(dir)
      if(state.stage==='initializing') return state
      check(pin===state.digest,'stale resume digest')
      if(!state.locked) {
        const ctx=await compileDraft(dir,true)
        if(state.digest!==ctx.draft.previous) check(ctx.digest===pin,'stale candidate')
        return publishCandidate(ctx)
      }
      command='check'
    }
    const ctx=await compileDraft(dir,command==='prepare')
    if(command==='prepare') {
      assertUnlocked(dir)
      return publishCandidate(ctx)
    }
    if(['first','run'].includes(command)||pin!==undefined) check(pin===ctx.digest,'exact reviewed digest required')
    try { return await run(ctx,command) }
    catch(error) {
      if(!error.reported && !authorized()) {
        const stage=existsSync(join(dir,'g7.json'))?'g7_locked':'review_failed'
        progress(dir,{stage,revision:ctx.draft.revision,digest:ctx.digest,problem:safeError(error)})
      }
      throw error
    }
  })
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  try {
    check(process.argv.length<=5,'unexpected arguments')
    console.log(JSON.stringify(await main(...process.argv.slice(2)),null,2))
  } catch(error) {
    console.error(error.name,safeError(error))
    process.exitCode=1
  }
}

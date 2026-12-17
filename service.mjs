import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { userInfo } from 'node:os'
import { existsSync, readFileSync, writeFileSync, linkSync, unlinkSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { prepare, approve, immutable, envForTools, video, privateDir, read, verifyCheckout, versionFile } from './studio.mjs'
import { requireThat as check, sha, fingerprint } from './plan.mjs'
import { Ledger } from './ledger.mjs'

export async function qualify(ctx) {
  const {dir,owner,scope,wires,projectId}=ctx
  const evidence=await approve(ctx)
  const {happyWanProjectCapFen}=await video('gen/submission-ledger')
  const {capFen,otherFen,taskCapFen,expiresAt}=owner
  const sum=wires.reduce((n,w)=>n+w.row.durationSec*30,0)
  check([capFen,otherFen,taskCapFen].every(Number.isSafeInteger) && otherFen>=0 &&
    sum<=capFen && capFen<=happyWanProjectCapFen(process.env.HAPPYWAN_PROJECT_CAP_CNY) &&
    capFen+otherFen<=taskCapFen && taskCapFen<=3000,'task or project budget')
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
    'HR_REAL_PORTRAIT_TASK_ID','HAPPYWAN_WORKSPACE_ID','PII_SALT']) if(process.env[name]) env[name]=process.env[name]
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
  immutable(join(dir,'authorization-receipt.json'),{binding,permissions})
  return {binding,permissions}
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

export async function processShot(db,project,permission,send,dir) {
  const {shotId:shot,payloadHash,fen}=permission
  if(db.claim({project,shot,payloadHash,fen})) {
    // Exclusive second guard against accidental ledger deletion between restarts.
    if(dir) writeFileSync(join(dir,'private',shot+'.reservation.json'),
      JSON.stringify({project,shot,payloadHash,fen}),{flag:'wx',mode:0o600,flush:true})
    const {taskId}=await send()
    db.accept(project,shot,taskId)
  }
  const state=db.get(project,shot)
  check(state?.taskId,'unknown submission, reconcile without resubmitting')
  return state
}

const ledgerPath=()=>join(userInfo().homedir,'.workloom','edit-mini','ledger.sqlite')

export function savedRun(dir) {
  privateDir(dir)
  const {binding,permissions}=read(join(dir,'authorization-receipt.json'))
  const projectId=binding.project
  check(typeof projectId==='string' && /^[a-zA-Z0-9_-]{8,120}$/.test(projectId) &&
    Array.isArray(permissions) && permissions.length>0 && permissions.length<=90,'invalid saved scope')
  const wires=permissions.map(({shotId,payloadHash,fen},i)=>{
    const durationSec=fen/30
    check(shotId==='S'+String(i+1).padStart(2,'0') && /^[0-9a-f]{64}$/.test(payloadHash) &&
      Number.isSafeInteger(fen) && Number.isInteger(durationSec) && durationSec>=2 && durationSec<=45,'invalid saved shot')
    return {row:{shotId,durationSec},wire:{payloadHash}}
  })
  return {dir,projectId,wires}
}

export function localStatus(ctx,db) {
  return ctx.wires.map(({row,wire})=>{
    const shot=row.shotId
    const item=db.get(ctx.projectId,shot)
    if (item) check(item.payloadHash===wire.payloadHash && item.fen===row.durationSec*30,'receipt mismatch')
    else check(!['private/'+shot+'.reservation.json',shot+'.receipt.json',shot+'.mp4'].some(f=>existsSync(join(ctx.dir,f))),
      'local evidence without ledger record, reconcile before continuing')
    return {shot,...(item??{state:'not-submitted'})}
  })
}

async function connect() {
  verifyCheckout()
  const {buildVideoGenPool,submitHappyWanReference}=await video('gen/providers')
  const provider=buildVideoGenPool().get('happywan')
  check(provider && await provider.healthy(),'provider unavailable')
  return {provider,submitHappyWanReference}
}

async function run(ctx,command) {
  const {dir,projectId,wires}=ctx
  if(command==='check') return qualify(ctx)
  const filePath=ledgerPath()
  const noSubmit=command==='status' || command==='recover'
  if(noSubmit) check(existsSync(filePath),'missing ledger, reconcile before continuing')
  const db=new Ledger(filePath)
  try {
    const rows=localStatus(ctx,db)
    if(command==='status') return rows
    let auth,connection
    if(!noSubmit) {
      auth=await qualify(ctx)
      db.bind(auth.binding)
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
        connection??=await connect()
        const {provider,submitHappyWanReference}=connection
        entry=await processShot(db,projectId,auth.permissions[i],
          ()=>row.happyWanReferenceImages ? submitHappyWanReference(provider,req,wire) : provider.submit(req),dir)
        console.error(shotId,'accepted',entry.taskId)
      }
      check(entry.taskId && entry.payloadHash===wire.payloadHash,'unknown or mismatched submission')
      let media
      if(entry.state==='settled' && existsSync(file)) {
        check(realpathSync(file)===file && sha(readFileSync(file))===entry.sha256,'settled source changed')
        media=validateMedia(file,durationSec)
      } else {
        connection??=await connect()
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
    questions:gate.SEMANTIC_QUALITY_QUESTION,
    shots:candidate.shots.map(({shotId,payloadHash})=>({
      shotId,payloadHash,
      checks:gate.SEMANTIC_QUALITY_CHECK_IDS.map(id=>({id,pass:null,field:'',evidence:''})),
      commonSense:[{field:'',evidence:'',expectation:'',verdict:null}]
    }))
  }
}

export async function main(command,dir,pin) {
  check(['prepare','check','first','run','recover','status'].includes(command),'usage: service.mjs prepare|check|first|run|recover|status DIR [digest]')
  if(command==='recover'||command==='status') return run(savedRun(dir),command)
  const ctx=await prepare(dir,command==='prepare')
  if(command==='prepare') {
    const file=versionFile(dir,ctx.digest)
    immutable(file,ctx.candidate)
    const form=join(dir,'questions.'+ctx.digest+'.json')
    immutable(form,reviewForm(ctx))
    return {digest:ctx.digest,shots:ctx.wires.length,file,form}
  }
  if(['first','run'].includes(command)) check(pin===ctx.digest,'exact reviewed digest required')
  return run(ctx,command)
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  try { console.log(JSON.stringify(await main(...process.argv.slice(2)),null,2)) }
  catch(error) {
    const text=String(error.message).replace(/https?:\/\/\S+/g,'[url]').replace(/data:image\S+/g,'[image]')
    console.error(error.name,text.slice(0,800))
    process.exitCode=1
  }
}

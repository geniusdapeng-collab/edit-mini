// Read-only. Authenticate the reviewed sources before passing file names to a local decoder.
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Ledger, ledgerPath } from './ledger.mjs'
import { reviewedSources } from './task-post.mjs'
import { readLocal, safeError, currentDraft, reviewPath } from './revisions.mjs'
import { plan, sha, fingerprint, requireThat as check } from './plan.mjs'
import { verifyMotionReview, versionFile } from './studio.mjs'
import { validateMedia } from './service.mjs'
import { motionAcceptanceTemplate, needsMotionAcceptance } from './motion-gate.mjs'
import { isDeepStrictEqual } from 'node:util'

export function measureTask(dir,spec,db) {
  const source=reviewedSources(spec,dir,db)
  const candidate=readLocal(versionFile(dir,source.digest))
  const draft=currentDraft(dir)
  const result=plan(draft.raw)
  check(result.ready && result.motion && candidate.motion?.digest===result.motion.digest &&
    fingerprint(candidate)===source.digest,'No matching approved motion plan')
  const approval=readLocal(reviewPath(dir,source.digest))
  check(fingerprint(approval)===source.reviewSha256,'Review changed')
  verifyMotionReview(candidate,approval)
  const clips=source.media.map(({shotId,seconds,sha256},i)=>{
    const {motion}=candidate.shots[i]
    check(isDeepStrictEqual(motion,result.shots[i].motion),'Motion mismatch '+shotId)
    const file=join(dir,shotId+'.mp4')
    const info=lstatSync(file)
    check(info.isFile() && info.uid===process.getuid() && info.nlink===1 && !(info.mode&0o077) &&
      info.size>0 && info.size<=256*1024*1024 && sha(readFileSync(file))===sha256,
      'Unverified private media '+shotId)
    validateMedia(file,seconds)
    return {file,shotId,seconds,sha256,motion}
  })
  const root=mkdtempSync(join(realpathSync(tmpdir()),'mini-measure-'))
  try {
    const file=join(root,'input.json')
    writeFileSync(file,JSON.stringify({schema:'edit-mini/measure-v1',clips}),{flag:'wx',mode:0o600})
    const tool=fileURLToPath(new URL('./measure-motion.py',import.meta.url))
    const report=JSON.parse(execFileSync('python3',['-B',tool,file],{
      env:{PATH:process.env.PATH},timeout:300000,maxBuffer:8*1024*1024,encoding:'utf8'
    }))
    check(report.schema==='edit-mini/measurement-v1' && report.shots.length===clips.length &&
      report.shots.every((s,i)=>s.shotId===clips[i].shotId && s.sha256===clips[i].sha256),
      'Measurement source mismatch')
    const measured={...report,source,motionDigest:candidate.motion.digest,
      review:clips.map(({shotId,motion:m},i)=>({shotId,mode:m.mode,direction:m.direction,cue:m.cue,
        ...(m.motion_id?{motion_id:m.motion_id,name:m.name}:{}),
        opening:m.opening,landing:m.landing,match:m.incoming?.match??null,
        nextOpening:clips[i+1]?.motion.opening??null,status:report.shots[i].status})),
      visualReview:'required',paidCalls:0}
    const reportDigest=fingerprint(measured)
    const withDigest={...measured,reportDigest}
    return needsMotionAcceptance(candidate)
      ? {...withDigest,acceptanceTemplate:motionAcceptanceTemplate(candidate,withDigest,source.digest)}
      : withDigest
  } finally { rmSync(root,{recursive:true,force:true}) }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  try {
    check(process.argv.length===5 && process.argv[3]==='--task','Usage: node motion-report.mjs POST.json --task DIR')
    const db=new Ledger(ledgerPath(),{readOnly:true})
    try {
      const result=measureTask(resolve(process.argv[4]),readLocal(resolve(process.argv[2])),db)
      console.log(JSON.stringify(result,null,2))
    } finally { db.close() }
  } catch(error) {
    console.error(safeError(error))
    process.exitCode=1
  }
}

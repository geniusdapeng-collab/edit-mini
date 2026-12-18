// The receipt is local evidence from the submitting process, not a provider signature.
import { generateKeyPairSync, sign } from 'node:crypto'
import { lstatSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { dispatchDetails, verifyDispatch } from './ledger.mjs'
import { fingerprint, requireThat as check } from './plan.mjs'
import { checkBudget, privateDir, readLocal } from './revisions.mjs'

const present = path => Boolean(lstatSync(path,{throwIfNoEntry:false}))
const iso = ms => new Date(ms).toISOString()
const validTask = id => typeof id==='string' && /^[\w-]{1,128}$/.test(id)
const validSummary = value => typeof value==='string' &&
  /^ProviderError:not-accepted HappyWan HTTP (400|422)(?: code_sha256=[a-f0-9]{64})?(?: request_id=[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})?$/.test(value)

function paths(dir,shot) {
  check(typeof shot==='string' && /^S(?:0[1-9]|[1-8]\d|90)$/.test(shot),'Invalid dispatch shot')
  privateDir(dir)
  const root=join(dir,'private')
  privateDir(root)
  return {reservation:join(root,shot+'.reservation.json'),receipt:join(root,shot+'.dispatch.json')}
}

function authorization(dir,db) {
  privateDir(dir)
  const saved=readLocal(join(dir,'authorization-receipt.json'))
  const {binding,permissions}=saved
  checkBudget(binding)
  const {project,digest,capFen,expiresAt}=binding
  check(typeof project==='string' && /^[\w-]{1,120}$/.test(project) && typeof digest==='string' &&
    /^[a-f0-9]{64}$/.test(digest) && Number.isFinite(Date.parse(expiresAt)) &&
    Array.isArray(permissions) && permissions.length>0 && permissions.length<=90 &&
    permissions.every(({shotId,payloadHash,fen},i)=>shotId==='S'+String(i+1).padStart(2,'0') &&
      typeof payloadHash==='string' && /^[a-f0-9]{64}$/.test(payloadHash) &&
      Number.isSafeInteger(fen) && fen>=60 && fen%30===0) &&
    permissions.reduce((sum,p)=>sum+p.fen,0)<=capFen,'Invalid dispatch authorization')
  const bound=db?.binding(project)
  if(bound) check(isDeepStrictEqual(bound,{...binding,expiresAt:iso(Date.parse(expiresAt))}),'Project binding conflict')
  return {binding,permissions,authorizationHash:fingerprint(saved),bound}
}

function original(dir,db,project,permission) {
  const saved=authorization(dir,db)
  check(saved.bound && saved.binding.project===project &&
    saved.permissions.some(p=>isDeepStrictEqual(p,permission)),'Unbound dispatch permission')
  return saved
}

function inspect(dir,project,shot,item,saved) {
  const {reservation,receipt}=paths(dir,shot)
  if(!item) {
    check(![reservation,receipt,join(dir,shot+'.receipt.json'),join(dir,shot+'.mp4')].some(present),
      'EEXIST: local evidence without ledger record, reconcile before continuing')
    return {dispatch:'not-submitted'}
  }
  const meta=dispatchDetails(item)
  const {started,authorizationHash,settled}=meta
  const permission=saved.permissions[Number(shot.slice(1))-1]
  check(saved.binding.project===project && meta.project===project && meta.shot===shot &&
    permission?.payloadHash===item.payloadHash && permission.fen===meta.quote,'Dispatch scope mismatch')
  const timing=settled===null ? {} : {settledAt:iso(settled)}
  if(!meta.publicKey) {
    // Legacy accepted orders remain recoverable. Never promote a loose file on a v1 reservation.
    check(!present(receipt) && !present(join(dir,'private/input-pin.json')),
      'Dispatch evidence without original verification key')
    return {dispatch:item.taskId?item.state:'unknown',...timing}
  }
  check(saved.authorizationHash===authorizationHash,'Changed dispatch authorization')
  const request={project,shot,payloadHash:item.payloadHash,fen:meta.quote,authorizationHash,started}
  const marker=present(reservation)
  if(marker) check(isDeepStrictEqual(readLocal(reservation),request),'Reservation evidence mismatch')
  timing.submittedAt=iso(started)
  if(!present(receipt)) {
    check(!item.taskId,'Missing accepted dispatch receipt')
    return {dispatch:'unknown',...timing}
  }
  check(marker,'Missing dispatch reservation evidence')
  const envelope=readLocal(receipt)
  const record=verifyDispatch(item,envelope)
  timing.respondedAt=iso(record.responded)
  if(record.outcome==='accepted') {
    check(validTask(record.taskId) && (!item.taskId || item.taskId===record.taskId),'Provider task conflict')
    return {dispatch:item.taskId?item.state:'awaiting-recovery',...timing,envelope}
  }
  check(!item.taskId && (record.outcome==='unknown' ||
    (record.outcome==='rejected' && validSummary(record.summary))),'Unexpected dispatch outcome')
  return {dispatch:record.outcome,...timing,...(record.summary?{summary:record.summary}:{})}
}

export function dispatchStatus(dir,project,shot,item) {
  const {envelope,...status}=inspect(dir,project,shot,item,item && authorization(dir))
  const nextAction={
    'not-submitted':'check_authorization',unknown:'reconcile_with_provider',rejected:'reconcile_rejection',
    'awaiting-recovery':'recover_original_order',accepted:'recover_original_media',settled:'verify_for_post'
  }[status.dispatch]
  return {...status,nextAction}
}

export function recoverDispatch(db,dir,project,permission) {
  const {shotId:shot}=permission
  const saved=original(dir,db,project,permission)
  const item=db.get(project,shot)
  check(item,'Missing original dispatch reservation')
  const result=inspect(dir,project,shot,item,saved)
  if(result.dispatch==='awaiting-recovery') {
    const {envelope}=result
    db.accept(project,shot,envelope.record.taskId,envelope)
    return db.get(project,shot)
  }
  return item
}

function rejectedOrUnknown(error,summaryFn) {
  // Only the verified Edit adapter has the WeakMap entry. Never trust the
  // exception's message, status, constructor name, or acceptance flags.
  if(typeof summaryFn==='function') {
    try {
      const summary=summaryFn(error)
      if(validSummary(summary)) return {outcome:'rejected',summary}
    } catch {
      return {outcome:'unknown'}
    }
  }
  return {outcome:'unknown'}
}

function exclusive(file,value) {
  writeFileSync(file,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600,flush:true})
}

export async function processShot(db,project,permission,send,dir,summaryFn) {
  const {shotId:shot,payloadHash,fen}=permission
  const {reservation,receipt}=paths(dir,shot)
  const saved=original(dir,db,project,permission)
  const {authorizationHash}=saved
  const existing=db.get(project,shot)
  if(!existing) inspect(dir,project,shot,null,saved)
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const proof={authorizationHash,publicKey:publicKey.export({format:'der',type:'spki'}).toString('hex')}
  if(db.claim({project,shot,payloadHash,fen},proof)) {
    const {started}=dispatchDetails(db.get(project,shot))
    const request={project,shot,payloadHash,fen,authorizationHash,started}
    exclusive(reservation,request)
    let result
    try {
      const taskId=(await send())?.taskId
      result=validTask(taskId)?{outcome:'accepted',taskId}:{outcome:'unknown'}
    } catch(error) {
      result=rejectedOrUnknown(error,summaryFn)
    }
    // Do not read back the DB between getting the task ID and persisting it.
    // A crash before this write leaves the reservation unresolved, never reusable.
    const record={schema:'edit-mini/dispatch-v1',...request,responded:Date.now(),...result}
    const signature=sign(null,Buffer.from(JSON.stringify(record)),privateKey).toString('hex')
    privateDir(join(dir,'private'))
    exclusive(receipt,{record,signature})
    if(result.outcome==='unknown') throw Error('unknown submission (timeout or invalid response), reservation retained')
  }
  const item=recoverDispatch(db,dir,project,permission)
  if(!item.taskId) {
    const status=dispatchStatus(dir,project,shot,item)
    if(status.dispatch==='rejected') throw Error('Submission rejected, reservation retained: '+status.summary)
  }
  check(item?.taskId,'unknown submission, reconcile without resubmitting')
  return item
}

export function productionStats(dir,db) {
  const saved=authorization(dir,db)
  const {permissions,binding}=saved
  const {project,capFen,taskCapFen,otherFen}=binding
  const stats={project,shots:permissions.length,settled:0,accepted:0,reserved:0,notSubmitted:0,
    unknown:0,rejected:0,awaitingRecovery:0,outcomeRecords:0,duplicateProviderIds:0,
    videoSettledFen:0,videoReservedFen:0,
    unsubmittedVideoFen:0,capFen,otherFen,taskCapFen}
  const starts=[],ends=[],taskIds=new Set()
  for(const {shotId:shot,fen} of permissions) {
    const item=db?.get(project,shot)
    const status=inspect(dir,project,shot,item,saved)
    if(!item) {
      stats.notSubmitted++
      stats.unsubmittedVideoFen+=fen
      continue
    }
    check(saved.bound,'Missing project binding')
    stats[item.state]++
    if(item.state==='reserved') stats[status.dispatch==='awaiting-recovery'?'awaitingRecovery':status.dispatch]++
    if(status.respondedAt) stats.outcomeRecords++
    const taskId=item.taskId??status.envelope?.record.taskId
    if(taskId) {
      if(taskIds.has(taskId)) stats.duplicateProviderIds++
      taskIds.add(taskId)
    }
    if(item.state==='settled') stats.videoSettledFen+=item.fen
    else stats.videoReservedFen+=item.fen
    if(status.submittedAt) starts.push(Date.parse(status.submittedAt))
    if(status.settledAt) ends.push(Date.parse(status.settledAt))
  }
  const spent=stats.videoSettledFen+stats.videoReservedFen
  const localTotalFen=otherFen+spent
  const first=starts.length && starts.length===stats.shots-stats.notSubmitted ? Math.min(...starts) : null
  const last=ends.length ? Math.max(...ends) : null
  return {...stats,localTotalFen,remainingFen:taskCapFen-localTotalFen,remainingProjectFen:capFen-spent,
    firstSubmitAt:first===null?null:iso(first),lastSettledAt:last===null?null:iso(last),
    elapsedMs:first!==null && last!==null && stats.settled===stats.shots && last>=first ? last-first : null}
}

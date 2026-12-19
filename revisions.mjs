// The original plan is fixed. Revisions contain only a small, auditable creative delta.
import { DatabaseSync } from 'node:sqlite'
import { closeSync, constants, linkSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { aliases, fields, fingerprint, normalize, plan, requireThat as check, sha } from './plan.mjs'
import { decode } from './write.mjs'
import { PROJECT_LIMIT, TASK_LIMIT } from './budget.mjs'

export const currentEdit='9222ea3982206c53600a175803ce5c0c4fd3ec00'
const hex = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const plain = value => value && typeof value==='object' && Object.getPrototypeOf(value)===Object.prototype
const pad = n => String(n).padStart(8,'0')+'.json'
const now = () => new Date().toISOString()
const present = file => Boolean(lstatSync(file,{throwIfNoEntry:false}))

export function checkBudget(owner) {
  const {capFen,imageCapFen=0,otherFen,taskCapFen,expiresAt}=owner
  check([capFen,imageCapFen,otherFen,taskCapFen].every(Number.isSafeInteger) &&
    capFen>0 && capFen<=PROJECT_LIMIT && otherFen>=0 && imageCapFen>=0 &&
    capFen+imageCapFen+otherFen<=taskCapFen && taskCapFen<=TASK_LIMIT,'Invalid task budget')
  return {capFen,imageCapFen,otherFen,taskCapFen,expiresAt}
}

export function privateDir(dir) {
  const stat=lstatSync(dir)
  check(stat.isDirectory() && stat.uid===process.getuid() && !(stat.mode&0o077) && realpathSync(dir)===dir,'private directory required')
}

function privateBytes(file) {
  const s=lstatSync(file)
  check(s.isFile() && s.nlink===1 && s.uid===process.getuid() && !(s.mode&0o077) && s.size<=32*1024*1024 &&
    realpathSync(file)===file,'unsafe project file: '+basename(file))
  return readFileSync(file)
}
export const readLocal = file => JSON.parse(privateBytes(file).toString('utf8'))

// Publish whole files without replacing a previous decision, even on concurrent runs.
export function immutable(file,value) {
  const data=JSON.stringify(value,null,2)+'\n'
  const tmp=join(dirname(file),'.pending-'+randomUUID())
  writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true})
  try {
    try { linkSync(tmp,file) }
    catch(e) {
      if(e.code!=='EEXIST') throw e
      check(realpathSync(file)===file && lstatSync(file).isFile() &&
        readFileSync(file,'utf8')===data,'changed: '+file)
    }
  } finally { unlinkSync(tmp) }
}

// A process crash releases the SQLite write lock. No stale lock deletion or TTL takeover.
export async function withTaskLock(dir,action) {
  privateDir(dir)
  const root=join(dir,'private')
  privateDir(root)
  const file=join(root,'operation.sqlite')
  const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600)
  closeSync(fd)
  for(const suffix of ['','-journal','-wal','-shm']) {
    const s=lstatSync(file+suffix,{throwIfNoEntry:false})
    if(s) check(s.isFile() && s.uid===process.getuid() && s.nlink===1 && !(s.mode&0o077),'unsafe operation lock')
  }
  const db=new DatabaseSync(file,{timeout:0})
  try {
    try { db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE') }
    catch(error) {
      if(error.errcode===5) throw Error('Task busy. Read status and retry after the active operation.')
      throw error
    }
    return await action()
  } finally { db.close() }
}

export function assertUnlocked(dir) {
  privateDir(dir)
  privateDir(join(dir,'private'))
  check(!['g7.json','production-shots.json','authorization-receipt.json','private/scope.json'].some(p=>present(join(dir,p))) &&
    !readdirSync(dir).some(p=>/^S\d+\.(receipt\.json|mp4)$/.test(p)) &&
    !readdirSync(join(dir,'private')).some(p=>/^S\d+\./.test(p)), 'locked project: reconcile the original review and orders')
}

function folder(dir,name,create=false) {
  const path=join(dir,'private',name)
  if(!present(path)) {
    if(!create) return null
    mkdirSync(path,{mode:0o700})
  }
  privateDir(path)
  return path
}

function sequence(root) {
  const files=root ? readdirSync(root).filter(name=>name.endsWith('.json')).sort() : []
  check(files.every((name,i)=>name===pad(i+1)),'incomplete task history')
  return files
}

function applyPatch(original,patch) {
  check(plain(patch) && Object.keys(patch).length>0,'empty patch')
  const raw=structuredClone(original)
  for(const [id,changes] of Object.entries(patch)) {
    const i=Number(id.slice(1))-1
    check(/^S[0-9]{2}$/.test(id) && i>=0 && i<raw.beats.length && plain(changes) &&
      Object.keys(changes).length && Object.keys(changes).every(k=>
        fields.includes(k) && k!=='cast' || k==='motion' && raw.motion && plain(changes.motion)),'invalid patch scope')
    const before=normalize(raw.beats[i])
    const {motion,...creative}=changes
    const after=normalize({...before,...creative})
    check(!raw.product || after.line===before.line,'locked product line '+id)
    if(!raw.motion) {
      check(!isDeepStrictEqual(before,after),'unchanged patch '+id)
      raw.beats[i]=after
      continue
    }
    const prior=raw.motion.shots?.[id]
    if(prior?.locked) check(!motion && !Object.hasOwn(creative,'camera') && !Object.hasOwn(creative,'framing'),
      'locked motion '+id)
    check(!motion || !Object.hasOwn(motion,'modelFields'),'cannot patch model provenance '+id)
    const remaining=prior?.modelFields?.filter(k=>!Object.hasOwn(creative,k) || before[k]===after[k])
    if(motion || prior?.modelFields) {
      raw.motion.shots??={}
      const {modelFields,...priorControl}=prior??{}
      raw.motion.shots[id]=structuredClone(motion??priorControl)
      if(remaining?.length) raw.motion.shots[id].modelFields=remaining
    }
    // Keep omitted camera/framing/purpose omitted; canonicalize aliases before patching.
    const supplied=Object.fromEntries(Object.keys(raw.beats[i]).map(k=>{
      const key=Object.hasOwn(aliases,k)?aliases[k]:k
      return [key,before[key]]
    }))
    raw.beats[i]={...supplied,...Object.fromEntries(Object.keys(creative).map(k=>[k,after[k]]))}
    check(!isDeepStrictEqual(supplied,raw.beats[i]) || !isDeepStrictEqual(prior,raw.motion.shots?.[id]),'unchanged patch '+id)
  }
  const planned=plan(raw)
  check(planned.ready,JSON.stringify(planned.shots.filter(s=>s.error)))
  return raw
}

export function currentDraft(dir) {
  privateDir(dir)
  privateDir(join(dir,'private'))
  const pinFile=join(dir,'private/input-pin.json')
  const pin=present(pinFile) ? readLocal(pinFile) : null
  if(pin) {
    check(pin.schema==='edit-mini/input-v1' && /^[0-9a-f]{40}$/.test(pin.editRevision) &&
      ['brief.json','route.json','facts.json','private/authority.json'].every(name=>hex(pin.files?.[name])),'invalid input pin')
    for(const [name,hash] of Object.entries(pin.files)) {
      check(['brief.json','route.json','facts.json','private/authority.json'].includes(name) ||
        /^source-\d+\.(md|txt|html|json)$/i.test(name),'invalid pinned file')
      check(sha(privateBytes(join(dir,name)))===hash,'changed project input: '+name)
    }
  }
  let raw=readLocal(join(dir,'brief.json'))
  const root=folder(dir,'revisions')
  const history=[]
  let previous=fingerprint({pin,raw})
  for(const name of sequence(root)) {
    const row=readLocal(join(root,name))
    const {hash,...record}=row
    check(pin && row.revision===history.length+1 && row.previous===previous && hex(row.digest) && (row.opinion===undefined || hex(row.opinion)) &&
      hash===fingerprint(record),'revision chain conflict')
    raw=applyPatch(raw,row.patch)
    check(fingerprint(raw)===row.draftSha256,'changed revision content')
    previous=hash
    history.push(row)
  }
  const latest=lastProgress(dir)
  if(latest) check(latest.revision<=history.length,'missing draft revision')
  return {raw,revision:history.length,editRevision:pin?.editRevision??null,history,previous}
}

// Call under withTaskLock. The parent digest is checked against the current compiled candidate
// by service.mjs, or the exact draft identity when compilation failed before a candidate existed.
export function appendRevision(dir,state,input,opinion) {
  assertUnlocked(dir)
  const {revision,previous,raw,editRevision}=state
  check(editRevision && currentDraft(dir).previous===previous,'stale or legacy draft')
  check(plain(input) && Object.keys(input).every(k=>['digest','reason','patch'].includes(k)) &&
    hex(input.digest) && typeof input.reason==='string' && input.reason.trim() &&
    input.reason.length<=600 && !/[\p{Cc}]/u.test(input.reason),'invalid revision input')
  const next=applyPatch(raw,input.patch)
  const record={revision:revision+1,at:now(),previous,...(opinion?{opinion}:{}),digest:input.digest,reason:input.reason,
    patch:input.patch,draftSha256:fingerprint(next)}
  const entry={...record,hash:fingerprint(record)}
  immutable(join(folder(dir,'revisions',true),pad(record.revision)),entry)
  return entry
}

export function progress(dir,event) {
  const root=folder(dir,'progress',true)
  const files=sequence(root)
  immutable(join(root,pad(files.length+1)),{at:now(),...event})
}

export function lastProgress(dir) {
  const root=folder(dir,'progress')
  const name=sequence(root).at(-1)
  return name ? readLocal(join(root,name)) : null
}

export const safeError = error => (error instanceof SyntaxError ? 'Invalid JSON' : String(error.message))
  .replace(/(?:https?:\/\/|data:image)\S+/g,'[media]')
  .replace(/(?:Bearer\s+|sk-|gh[pousr]_)[^\s"',]+/ig,'[redacted]').slice(0,1600)

export function revisionInput(file) {
  const bytes=privateBytes(file)
  return decode(bytes.toString('utf8'))
}

export function reviewPath(dir,digest) {
  check(hex(digest),'invalid candidate digest')
  const scoped=join(dir,'review.'+digest+'.json')
  return present(scoped) ? scoped : join(dir,'review.json')
}

const adjacent = (shots,i) => [i-1,i+1].map(j=>{
  const item=shots[j]
  if (!item) return null
  const {action,lighting,consistency,camera_movement,composition,depth_of_field,timeline,transition,pacing}=item.fields
  if(!item.motion) return {shotId:item.shotId,action,lighting,consistency}
  return {shotId:item.shotId,action,lighting,consistency,camera_movement,composition,depth_of_field,timeline,transition,pacing,
    motion:item.motion}
})

// Preserve prior observations as reference material only. No pass flag is ever supplied by this code.
export function compareReview(before,after,opinion) {
  const global=c=>fingerprint([c.projectId,c.intent,c.style,c.language,c.editRevision,c.brief,c.facts,c.persona,c.productAppearance])
  const sameScope=global(before)===global(after)
  const parent=fingerprint(before)
  return after.shots.map((s,i)=>{
    const old=before.shots[i]
    const changes=[]
    if(!sameScope) changes.push('project')
    if(!old || s.shotId!==old.shotId) changes.push('shot')
    else {
      if(old.seconds!==s.seconds || old.start!==s.start) changes.push('timing')
      if(old.payloadHash!==s.payloadHash) changes.push('request')
      if(!isDeepStrictEqual(old.images,s.images) || !isDeepStrictEqual(old.fields.sceneReferences,s.fields.sceneReferences)) changes.push('media')
      if(!isDeepStrictEqual(before.summary[i],after.summary[i]) || !isDeepStrictEqual(old.fields,s.fields)) changes.push('contract')
      if(!isDeepStrictEqual(old.motion,s.motion) || !isDeepStrictEqual(old.technique,s.technique)) changes.push('motion')
      if(!isDeepStrictEqual(adjacent(before.shots,i),adjacent(after.shots,i))) changes.push('continuity')
    }
    const prior=opinion?.shots?.[i]
    const keep=!changes.length && opinion?.digest===parent && prior?.shotId===s.shotId &&
      prior.payloadHash===s.payloadHash && typeof opinion.reviewer==='string' && opinion.reviewer.trim()
    return {shotId:s.shotId,changes,requiresReview:true,
      ...(keep?{advisory:{from:parent,reviewer:opinion.reviewer,prior}}:{})}
  })
}

export function preparationStats(dir) {
  const root=folder(dir,'progress')
  const rows=sequence(root).map(name=>readLocal(join(root,name)))
  const initial=lstatSync(join(dir,'route.json'),{throwIfNoEntry:false})
  const drafts=rows.filter(r=>r.stage==='prepared')
  const rejected=rows.filter(r=>r.stage==='g6_rejected')
  const elapsed=Date.parse(drafts[0]?.at)-Math.floor(initial?.mtimeMs)
  const revisions=new Set(rows.map(r=>r.revision))
  const successful=new Set(drafts.map(r=>r.revision))
  return {recordedRevisions:revisions.size,preparedRevisions:successful.size,
    preparedFraction:revisions.size?successful.size/revisions.size:null,
    firstPreviewMs:elapsed>=0?elapsed:null,compilationFailures:rows.filter(r=>r.stage==='compile_failed').length,
    reviewRejections:rejected.length,changedShotReviews:drafts.reduce((sum,r)=>sum+(r.changedShots?.length??0),0),
    rejectedShots:rejected.reduce((n,row)=>n+row.report.shotOutcomes.filter(s=>!['accepted','repaired'].includes(s.status)).length,0)}
}

// Local-only checks for --task. Never ask the provider to rebuild an accepted shot.
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { dialogueFor, fingerprint, normalize, requireThat as check } from './plan.mjs'
import { dispatchStatus } from './dispatch.mjs'
import { currentDraft, readLocal, reviewPath } from './revisions.mjs'

function sourceText(value, language) {
  const text=value.trim().replace(/\s+/gu,' ')
  if(language==='en') return text
  // Joining two Chinese cues can introduce spaces beside ideographs or punctuation.
  // Preserve Latin word boundaries, punctuation and numeric separators.
  return text.replace(/(?<=[\p{Script=Han}。，！？、；：]) | (?=[\p{Script=Han}。，！？、；：])/gu,'')
}

function checkCues(captions, shots, language) {
  check(Array.isArray(captions),'Missing captions')
  let index=0
  for(const {shotId,start,seconds,line} of shots) {
    const text=[]
    while(index<captions.length && captions[index]?.shotId===shotId) {
      const cue=captions[index++]
      check(typeof cue.text==='string' && cue.start>=start && cue.end<=start+seconds,
        'Caption outside reviewed shot '+shotId)
      text.push(cue.text)
    }
    check(line===null ? text.length===0 : text.length && sourceText(text.join(' '),language)===sourceText(line,language),
      'Caption source mismatch '+shotId)
  }
  check(index===captions.length,'Missing, unknown or out-of-order caption shotId')
}

// Verify G7 against the settled local ledger. Media bytes are rehashed in post.snapshot.
export function reviewedSources(spec, dir, db) {
  const draft=currentDraft(dir)
  const load=name=>readLocal(join(dir,name))
  const {binding,permissions}=load('authorization-receipt.json')
  const projectId=binding.project
  const ledger=db.binding(projectId)
  const g7=load('g7.json')
  const evidence=fingerprint(g7)
  check(ledger && ledger.digest===binding.digest && binding.digest===fingerprint({evidence,permissions}) &&
    ['capFen','taskCapFen','otherFen'].every(k=>ledger[k]===binding[k]) &&
    Date.parse(ledger.expiresAt)===Date.parse(binding.expiresAt),'Mismatched task binding or approval')
  check(g7.schema==='edit-mini/g7-v1' && /^[0-9a-f]{64}$/.test(g7.digest),'Invalid final review')
  const review=readLocal(reviewPath(dir,g7.digest))
  const candidate=load('candidate.'+g7.digest+'.json')
  const source=load('production-shots.json')
  const {language,shots}=candidate
  check(candidate.schema==='edit-mini/review-v1' && candidate.projectId===projectId &&
    fingerprint(candidate)===g7.digest && review.digest===g7.digest && fingerprint(review)===g7.reviewSha256 &&
    review.reviewer===g7.reviewer && isDeepStrictEqual(candidate.summary,g7.contracts) &&
    ['facts','theme','requirements','continuity','delivery'].every(k=>review[k]?.pass===true),
    'Changed or rejected review')
  check(draft.editRevision && draft.editRevision===candidate.editRevision && draft.revision===candidate.draftRevision &&
    draft.previous===candidate.draftHash && language===(draft.raw.language??'zh') &&
    (spec.language===undefined || language===spec.language),'Missing or mismatched reviewed draft, revision or language')
  check(source.projectId===projectId && source.promptsSha256===candidate.promptsSha256 &&
    isDeepStrictEqual(g7.source,source),'Changed production shots')
  check(Array.isArray(shots) && shots.length && [permissions,review.shots,source.shots,draft.raw.beats,spec.clips]
    .every(rows=>Array.isArray(rows) && rows.length===shots.length),'Shot count mismatch')
  let cursor=0
  const media=shots.map(({shotId,start,seconds,line,payloadHash,fields},i)=>{
    const row=source.shots[i]
    const permission=permissions[i]
    const card=normalize(draft.raw.beats[i])
    check(shotId==='S'+String(i+1).padStart(2,'0') && start===cursor &&
      Number.isSafeInteger(seconds) && seconds>=2 && seconds<=45 && seconds===row.durationSec &&
      line===card.line && fields.dialogue===dialogueFor(card) && isDeepStrictEqual(fields,row.fields) &&
      [permission,review.shots[i],row].every(s=>s.shotId===shotId) &&
      payloadHash===permission.payloadHash && payloadHash===review.shots[i].payloadHash &&
      permission.fen===seconds*30,'Reviewed shot mismatch at position '+(i+1))
    cursor+=seconds
    const entry=db.get(projectId,shotId)
    check(entry?.state==='settled' && entry.taskId && entry.payloadHash===payloadHash &&
      entry.fen===permission.fen && /^[0-9a-f]{64}$/.test(entry.sha256),'Missing or unsettled ledger entry '+shotId)
    check(dispatchStatus(dir,projectId,shotId,entry).dispatch==='settled','Unverified dispatch '+shotId)
    const receipt=load(shotId+'.receipt.json')
    check(receipt.shotId===shotId && receipt.seconds===seconds &&
      ['state','taskId','payloadHash','fen','sha256'].every(k=>entry[k]===receipt[k]),'Source receipt mismatch '+shotId)
    const clip=spec.clips[i]
    check(clip?.seconds===seconds && (clip.shotId===undefined || clip.shotId===shotId) &&
      typeof clip.sha256==='string' && clip.sha256.toLowerCase()===entry.sha256 &&
      clip.file===join(dir,shotId+'.mp4') && realpathSync(clip.file)===clip.file,'Clip mismatch '+shotId)
    return {shotId,start,seconds,sha256:entry.sha256}
  })
  check(cursor===draft.raw.seconds && cursor===candidate.brief.duration,'Reviewed timeline mismatch')
  checkCues(spec.captions,shots,language)
  return {projectId,language,digest:g7.digest,reviewSha256:g7.reviewSha256,
    captionsSha256:fingerprint(spec.captions),media}
}

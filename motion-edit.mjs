// A read-only draft adapter. Only the returned instruction may enter the director field.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { plan, requireThat as check } from './plan.mjs'
import { currentEdit } from './revisions.mjs'

const native = createRequire(import.meta.url)
const axis = {hold:'static',push:'push',pull:'pull',tilt:'tilt',pan:'pan',slide:'lateral',follow:'tracking',orbit:'orbit'}
const roles = {establish:'opening',resolve:'resolution'}
const nonempty = values => values.filter(Boolean).join('。')

// Match a single affirmative scale in the composition. Ambiguous start/end sizes
// remain unclassified. A phrase like "匾额不特写" must not grant a close-up.
function readScale(composition,positive,matrix) {
  const terms = positive(composition).match(
    /大远景|超远景|远景|全景|全身|中近景|中景|近景|大特写|极特写|特写|微距|\b(?:ELS|LS|FS|MS|MCU|CU|ECU|extreme wide|wide|full shot|medium close[- ]up|medium|extreme close[- ]up|close[- ]up)\b/giu
  ) ?? []
  const codes = new Set(terms.map(word=>matrix.normalizeScale(word.toLowerCase()
    .replace('full shot','full').replace('close up','close-up'))).filter(Boolean))
  return codes.size===1 ? [...codes][0] : null
}

function describe(brief,shot,positive,matrix) {
  const {card:c,motion:m}=shot
  const scale=readScale(m.fields.composition,positive,matrix)
  const scene=nonempty([brief.location,brief.scene,c.scene])
  const fields={...m.fields,scene,lighting:c.lighting,props:c.props,mood:brief.style,character:c.subject}
  // An explicit role and mode come from the effective Mini plan. Append the
  // router's own vocabulary in its private view only; keep the actual words
  // for an independent conflict check and never rewrite the camera prompt.
  const source={
    shotId:shot.id,duration:shot.seconds,sceneType:roles[m.role]??'content',
    sceneFunction:m.fields.director_instruction,subject:{hasPerson:c.cast,description:c.subject},
    camera:{shot_size:scale},fields:{...fields,camera_movement:nonempty([fields.camera_movement,axis[m.mode]])},
    genre:m.genre==='action' ? 'action' : 'documentary'
  }
  return {source,fields}
}

function sceneAudit(brief,shots,api,positive) {
  const policies=api.loadScenePolicies(resolve('bundles/ai-video/library/scene-policies'))
  check(policies.length>0,'MOTION_EDIT_SCENE_LIBRARY_EMPTY')
  // Select from the customer's whole-film request only. A local insert, e.g.
  // one breakfast shot in a travel film, cannot select a food policy.
  const input={logline:brief.intent,videoType:brief.style,character:shots.some(s=>s.card.cast),shots:[]}
  let selected
  try {
    selected=api.selectScenePolicy(input,null,policies)
  } catch(error) {
    if(!/^(片型自动选择冲突|客户需求含)/u.test(error.message)) throw error
    return {status:'unresolved',reason:error.message,audit:null}
  }
  const {policy,reason,evidence}=selected
  if(!policy) return {status:'not_applicable',reason,evidence,audit:null}
  // Do not use the policy prompts, inferred scenery, or wardrobe guesses as evidence.
  input.shots=shots.map(({id,seconds,card:c,motion:m},i)=>{
    const raw=brief.beats[i]
    const composition=raw.framing??raw.composition??''
    const camera_movement=m.fields.camera_movement
    const tags=policy.primaryTags.filter(tag=>policy.tagEvidence[tag].some(t=>positive(composition).includes(t)))
    if(policy.ratios.moving && axis[m.mode] && m.mode!=='hold') tags.push('moving')
    const scene=nonempty([brief.scene,c.scene])
    const speech=Object.keys(policy.speechScenes).filter(k=>policy.speechScenes[k].some(t=>positive(scene).includes(t)))
    return {shotId:id,duration:seconds,scene,composition,camera_movement,action:c.action,
      props:raw.props,lighting:raw.lighting,dialogue:c.line,policyTags:tags,
      ...(c.line ? {speechMode:c.cast?'on-camera':'voice-over'} : {}),
      ...(c.cast && c.line && speech.length===1 ? {speechScene:speech[0]} : {})}
  })
  const audit=api.auditScenePolicy(input,policy)
  return {status:audit.passed?'passed':'failed',reason,evidence,audit,
    tags:input.shots.map(({shotId,policyTags})=>({shotId,policyTags}))}
}

function rhythmAudit(shots,api) {
  const segments=shots.map(({id,seconds,card,motion})=>{
    const protectedRanges=motion.beats.filter(b=>b.phase==='move').map(({frames:[a,b]})=>({
      kind:'action',inSeconds:a/24,outSeconds:b/24,reason:'Planned action window'
    }))
    // No word-aligned audio exists in a draft. Reserve the whole spoken shot.
    if(card.line) protectedRanges.push({kind:'speech',inSeconds:0,outSeconds:seconds,reason:'Speech timing unmeasured'})
    return {id,sourceId:id,inSeconds:0,outSeconds:seconds,role:motion.mode==='hold'?'hold':'story',protectedRanges}
  })
  const audit=api.auditRhythmPlan({profile:'natural',segments})
  check(audit.pass && audit.plan?.segments.every((s,i)=>s.startSeconds===shots[i].start &&
    s.durationSeconds===shots[i].seconds),'MOTION_EDIT_RHYTHM_MISMATCH')
  return audit
}

// The native primary operation may append a qualitative rhythm sentence.
// Keep its full signed text in evidence. Project only one intact visual
// sentence, never a substitute timeline or the card's example scene.
const rhythmSuffix=/(?:起幅多留一拍，等变化出现。|落幅多停一拍，看清变化之后的细节。|收尾只留短短一拍。|起幅短，留足中段看清变化。|中段展开变化，落幅稍作停留。)$/u
const spatial={
  hold:/画框边缘|构图边缘|构图边沿|相同构图/u,
  push:/前推|推进|推近/u,
  pull:/拉远|拉开|后拉/u,
  slide:/直线横移|原横向速度/u,
  follow:/维持原有距离|前方空间|完整轮廓/u,
  tilt:/原俯仰方向/u,
  pan:/原横摇方向/u,
  orbit:/原弧线|圆心/u
}

function compatible(d,shot,positive) {
  const {motion:m,card:c}=shot
  if(d.domain!=='cinematography' || d.cameraMode!==axis[m.mode]) return ''
  const sentence=d.instruction.replace(rhythmSuffix,'')
  if(!/^[^。]+。$/u.test(sentence) || m.fields.director_instruction.includes(sentence) ||
    m.fields.director_instruction.length+1+sentence.length>1200) return ''
  const physical=positive(nonempty([c.subject,c.action,c.scene,c.lighting,c.props]))
  if(d.kind==='focus' && m.focus && m.mode==='hold' && m.beats[0].phase==='prepare' &&
    m.beats.at(-1).phase==='settle') return sentence
  if(d.kind==='camera' || d.kind==='geometry') {
    if(!spatial[m.mode]?.test(sentence)) return ''
    if(m.focus && m.mode!=='hold') return ''
    if(m.mode==='follow' && (m.direction!==m.subjectDirection || /拉开距离|接近主体|追近/u.test(m.fields.camera_movement))) return ''
    if(m.mode==='slide' && /减速|缓出|ease/i.test(m.fields.camera_movement) && /保持原横向速度/u.test(sentence)) return ''
    if(m.mode==='orbit' && m.view!=='multi') return ''
    if(/转向时|半拍|提速|急停|同速|几乎察觉不到|一眼难以察觉/u.test(sentence)) return ''
    return sentence
  }
  if(m.focus || m.role==='speech') return ''
  if(d.kind==='reflection' && /倒影|倒映|映出|映着|reflection of/iu.test(physical) && !/复平/u.test(sentence)) return sentence
  if(d.kind==='texture' && m.role==='detail' && /纹理|刻度|微距|材质|细纹|texture|macro/iu.test(physical)) return sentence
  if(d.kind==='depth' && /前景|近层|foreground/iu.test(physical) &&
      /中层|中景|middleground/iu.test(physical) && /远层|远处|背景|background/iu.test(physical)) return sentence
  if(d.kind==='light' && /逆光|背光|backlit/iu.test(physical) && /沿原光向依次/u.test(sentence)) return sentence
  return ''
}

function advice(api,shot,row,skill,scale,policy,blueprint,registryHash) {
  const {motion:m,id:shotId}=shot
  const {source,fields}=row
  check(skill?.shotId===shotId && skill.selectorCalled===false &&
    ['host-deterministic','no-candidates'].includes(skill.router) &&
    skill.sourceHash===api.cinematicSkillHash({shot:source,blueprint,registryHash}),'MOTION_EDIT_SOURCE_MISMATCH '+shotId)
  const bound=api.bindCinematicPlan(source,skill)
  const directives=api.readCinematicDirectives(bound)
  const conflicts=api.inspectCinematicConflicts(bound,fields)
  // Mirror Edit's distinction between the transferred operation and the
  // original card, which may have been written for a different camera rig.
  const text=nonempty([...Object.values(fields),...directives.map(d=>d.instruction)])
  const violations=[], sourceAdvisories=[]
  for(const d of directives) {
    const qc=skill.qcEntries.find(entry=>entry.file===d.file)
    const match=skill.matched.find(entry=>entry.file===d.file)
    check(qc && match,'MOTION_EDIT_MISSING_QC '+shotId)
    const transfer=match.reasons.includes('transfer')
    violations.push(...api.checkCinematicSkillCompliance(transfer?d.instruction:text,[qc]))
    if(transfer) sourceAdvisories.push(...api.checkCinematicSkillCompliance(text,[qc]))
  }
  const {original=null,preferred,suggested}=scale
  const evidence={shotId,scale:{original,preferred,suggested,source:m.sources.composition},
    cameraMode:skill.cameraMode,router:skill.router,selectorCalled:skill.selectorCalled,
    candidateCount:skill.candidateCount,sourceHash:skill.sourceHash,contextHash:skill.contextHash,
    directiveHash:skill.directiveHash,directives,conflicts,violations,sourceAdvisories}
  const decline=reason=>({...evidence,instruction:'',reason})
  if(m.locked) return decline('锁定的镜头只读')
  if(policy.status==='unresolved' || policy.status==='failed') return decline('片型审查有待处理的问题')
  if(m.mode==='custom' || m.direction==='unknown' || skill.camera.conflicting ||
    skill.camera.direction!==axis[m.mode]) return decline('上游无法核对单一机位与方向')
  if(conflicts.length || violations.length) return decline('技法与本镜字段或禁用项冲突')
  if(!directives.length) return decline(skill.reason)
  const eligible=directives.map(d=>({d,text:compatible(d,shot,api.affirmativeSkillText)})).filter(item=>item.text)
  const pick=eligible.find(({d})=>d.kind==='focus') ??
    eligible.find(({d})=>['geometry','camera'].includes(d.kind)) ?? eligible[0]
  if(!pick) return decline('没有能保留原动作、机位、节拍和字段长度的摄影建议')
  return {...evidence,instruction:pick.text,techniqueHash:pick.d.techniqueHash,reason:'采用同一镜头的摄影动作，沿用原定时间窗'}
}

export async function enrichMotion(brief,shots,editRevision) {
  check(editRevision===currentEdit,'MOTION_EDIT_REVISION_MISMATCH')
  brief=structuredClone(brief)
  const planned=plan(brief)
  check(planned.ready && planned.shots.every(s=>s.motion) && isDeepStrictEqual(planned.shots,shots),'MOTION_EDIT_STALE_PLAN')
  shots=planned.shots
  // Version 2 is already a deterministic, prompt-level camera plan from the
  // advanced library. Do not pass its invented device vocabulary to the
  // legacy single-axis skill router; keep the same immutable review boundary.
  if(planned.motion.schema==='edit-mini/motion-v2') return {
    schema:'edit-mini/motion-edit-v2',editRevision,motionDigest:planned.motion.digest,
    library:planned.motion.library,policy:planned.motion.policy,
    creativeStandard:planned.creativeStandard,
    scenePolicy:{status:'not_applicable',reason:'Advanced-motion-v2 prompt controls; no legacy scene policy tag needed.'},
    shots:shots.map(s=>({shotId:s.id,motion_id:s.motion.motion_id,name:s.motion.name,cool:s.motion.cool,
      instruction:'',reason:s.motion.reason}))
  }
  const {load,verifyCheckout}=await import('./studio.mjs')
  check(verifyCheckout()===editRevision,'MOTION_EDIT_CHECKOUT_MISMATCH')
  const studio=name=>load('packages/video-studio/src/'+name)
  const [vendor,api,camera,scene,rhythmApi]=await Promise.all(
    ['vendor-compat','cinematic-skill-policy','narrative-camera-plan','scene-policy','rhythm-plan'].map(studio))
  const matrix=native(resolve('vendor/supermickey/systems/camera-coherence/shot-scale-matrix.js'))
  const {router,registryHash}=vendor.verifiedCinematicRegistry()
  const rows=shots.map(s=>describe(brief,s,api.affirmativeSkillText,matrix))
  const sources=rows.map(row=>row.source)
  const scales=camera.planNarrativeCamera(sources)
  const scenePolicy=sceneAudit(brief,shots,scene,api.affirmativeSkillText)
  const rhythm=rhythmAudit(shots,rhythmApi)
  const blueprint={genre:brief.motion.genre==='action'?'action':'documentary',mood:brief.style}
  const skills=await api.planCinematicSkills(sources,blueprint,router,{registryHash,noCast:shots.every(s=>!s.card.cast)})
  const result=shots.map((s,i)=>advice(api,s,rows[i],skills.get(s.id),scales[i],scenePolicy,blueprint,registryHash))
  return {schema:'edit-mini/motion-edit-v1',editRevision,motionDigest:planned.motion.digest,registryHash,scenePolicy,rhythm,
    scaleRhythm:matrix.analyzeScaleRhythm(result.map(s=>s.scale.original)),shots:result}
}

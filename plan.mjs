import { planMotion } from './motion.mjs'
import { planAdvancedMotion } from './advanced-motion.mjs'
import { evaluateYouth, YOUTH_STANDARD } from './youth.mjs'
import { PROJECT_LIMIT } from './budget.mjs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export const fingerprint = object => sha(JSON.stringify(object))
export const fields = ['purpose','subject','cast','scene','action','framing','camera','lighting','props','line','sound']
export const required = ['subject','cast','scene','action','line']
export const aliases = { dialogue:'line', cameraMovement:'camera', camera_movement:'camera', composition:'framing', audio:'sound', director_instruction:'purpose' }
const own = Object.hasOwn
export function requireThat(ok, code) {
  if (!ok) throw Error(code)
}
function record(o) {
  return o && typeof o === 'object' && !Array.isArray(o) && Object.getPrototypeOf(o) === Object.prototype
}
function clean(s, key) {
  requireThat(typeof s === 'string' && s.isWellFormed() && s.trim().length && s.length <= 1200 &&
    !/[\p{Cc}\p{Zl}\p{Zp}【】]|(?:https?|portrait-set|file|asset):\/\/|data:image|待生成|占位符|^(?:null|undefined|todo)$/iu.test(s.trim()), 'invalid:'+key)
  return s.trim()
}
export function projectOptions(brief) {
  const { language='zh' } = brief
  requireThat(language==='zh' || language==='en','invalid:language')
  const options={language}
  for(const k of ['location','scene']) if(own(brief,k)) options[k]=clean(brief[k],k)
  return options
}

function setting(options, shot) {
  return [options.location && '全片地点：'+options.location,
    options.scene && '全片场景：'+options.scene, shot.scene].filter(Boolean).join('。')
}

// Check visual descriptions only. A denial applies to its noun (or list),
// never to a later affirmative clause. Dialogue and sound are independent.
const human = new RegExp([
  '人物|真人|人像|人体(?!工学)|人脸|人影|人群|路人|行人|游人|人类|(?<!没)有人',
  '(?:[一二两三几多][名位个]?)人(?![称参形])|(?:^|[，,。；;、\\s])人(?=$|走|推|伸|站|坐|手|举|出镜|入镜|入画)',
  '主持人|[男女]主持|主播|演员|模特|[男女](?:子|士|孩|性|生|人|青年)|小孩|孩子|儿童|少年|少女|老人',
  '农民|牧民|牧羊人|村民|店[员主]|[顾乘游]客|厨师|服务员|工作人员',
  '[双左右]手|手部|手指|手臂|一只手|伸手|举手|挥手|手(?:拿|捧|托|伸|举)|面对镜头口播',
  '(?<![其吉])[他她](?=推|走|端|站|坐|举|看|拿|转身|抬头)|(?:身着|身穿)[^，。；,;]{1,15}的人',
  '\\b(?:persons?|people|humans?|men|man|women|woman|boys?|girls?|child|children|actors?|actress(?:es)?|hosts?|presenters?|customers?|staff|chefs?|farmers?|hands?|fingers?|arms?)\\b'
].join('|'),'giu')
const deniedZh = /(?:无|没有|不|未见|看不到|不要|不许|避免|禁止|拒绝|不得|不能|不需要|不允许|非)(?:让|拍(?:到|摄)?|展示|出现|加入|包含|包括|新增|增添|猜测|替换|露出|看到|涉及|安排|允许|使用|可见|任何|其他|出镜|角色|可辨认的|[一二两][名位个]|[、或与和])*$/
const deniedEn = /\b(?:no|not|never|without|avoid|exclude|do not)(?:\s+(?:any|a|an|the|visible|show|showing|include|including|film|other|on[- ]screen))*\s+$/iu
const offscreenBefore = /(?:画外(?:音|旁白)?|旁白|配音)(?:的|由|是|[：:])?$|\b(?:off[- ]screen|off[- ]camera|voice[- ]?over)\s+$/iu
const offscreenAfter = /^(?:(?:不|未|没有)(?:出镜|入画|入镜|出场|出现)|也?没有(?:$|[，,。；;])|仅?在画外|(?:的|仅作|只作|仅有|只做)?(?:画外音|画外旁白|旁白|配音)|\s+(?:(?:is|remains|stays)\s+)?(?:off[- ]screen|off[- ]camera|voice[- ]?over)\b)/iu
const reversed = /(?:不是|并非|并不|不能|不得|不可|禁止|不要|不允许|避免)(?:完全)?(?:没有|无|不(?:让|出现|拍|出镜))(?:任何)?人(?!机|声|参)|\b(?:not|never)\s+(?:without|no)\s+(?:people|humans?|actors?|one)\b/iu
const emptyShot = /^(?:本镜(?:头)?|画面(?:中)?|全片|全程)?(?:无人|无(?:任何)?(?:人物|真人|人类)|没有人)(?:出场|出镜|入画|入镜|出现)?(?:[，,。；;、\s]|$)|^(?:no (?:people|humans?|one)|nobody)(?: (?:in (?:the )?frame|on[- ]screen|appears?))?[.,;! ]*$/iu
function visibleHuman(value) {
  const text=value.normalize('NFKC').replace(/\p{Cf}/gu,'').trim()
  if(reversed.test(text)) return true
  let denialEnd=-1
  for(const match of text.matchAll(human)) {
    const before=text.slice(0,match.index), after=text.slice(match.index+match[0].length)
    const continued=denialEnd>=0 && /^\s*(?:[、和与或]|and|or)?\s*$/iu.test(before.slice(denialEnd))
    if(continued || deniedZh.test(before) || deniedEn.test(before)) {
      denialEnd=match.index+match[0].length
      continue
    }
    if(!offscreenBefore.test(before) && !offscreenAfter.test(after)) return true
  }
  return false
}
function checkCast(card, options, intent) {
  if(card.cast) {
    const full=/^(?:全片|全程|整[部支]片)(?:要求|保持)?无人(?:出镜|出场|入镜|入画)?(?:$|[，,。；;、\s])/u
    const noCast=typeof intent==='string' && intent.split(/[，,。；;、\n]/).some(s=>full.test(s.trim()))
    requireThat(!noCast && ![card.subject,card.scene,card.action,options.scene].some(s=>s && emptyShot.test(s)),'cast conflict: explicit no-cast scene')
    return
  }
  for(const key of ['subject','scene','action','framing','camera','lighting','props','purpose']) {
    requireThat(!visibleHuman(card[key]),'cast conflict: '+key)
  }
  if(options.scene) requireThat(!visibleHuman(options.scene),'cast conflict: project scene')
}
export function normalize(raw) {
  requireThat(record(raw),'expected shot object')
  const input = Object.create(null)
  for (const [name, value] of Object.entries(raw)) {
    const k = own(aliases,name) ? aliases[name] : name
    requireThat(fields.includes(k),'unknown:'+name)
    requireThat(!own(input,k),'duplicate:'+k)
    input[k] = value
  }
  for (const k of required) requireThat(own(input,k),'missing:'+k)
  requireThat(typeof input.cast === 'boolean','invalid:cast')
  const defaults = {
    purpose:'通过可见动作交代主体和环境的关系',
    framing:'主体居中偏上，留出动作空间，下方留字幕安全区',
    camera:'平视稳定机位，动作发生时轻推近',
    lighting:'侧窗漫射光，背景比主体暗半档',
    props:'只保留场景中明确出现的物件',
    sound:'保留轻微现场环境声和动作同期声'
  }
  return Object.fromEntries(fields.map(k => [k, k==='cast' ? input.cast :
    k==='line' && input.line===null ? null : clean(own(input,k) ? input[k] : defaults[k], k)]))
}

// Allocate integer seconds from the actual copy. A single shot cannot absorb unlimited silence.
function allocate(shots, seconds, language) {
  const need=shots.map(({line})=>{
    if (!line) return 3
    const voice=language==='en'
      ? line.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+|[.,]\d+)*/gu).length / 2.5
      : [...line.replace(/[\p{P}\s]/gu,'')].length / 4.2
    return Math.max(2,Math.ceil(voice+0.65))
  })
  const total=need.reduce((a,b)=>a+b,0)
  requireThat(need.every(n=>n<=45) && total<=seconds && seconds<=shots.length*45,'timing: revise dialogue or shot count')
  const lengths=[...need]
  for(let i=total;i<seconds;i++) {
    const scores=need.map((n,j)=>lengths[j]===45 ? -1 : n/(lengths[j]+1))
    lengths[scores.indexOf(Math.max(...scores))]++
  }
  return lengths
}

// Only these creative fields can be supplied by the local planner. In particular, never
// merge a user object into an Edit contract or a provider request.
const motionKeys=['director_instruction','composition','camera_movement','action','depth_of_field','timeline','pacing','transition']
function applyMotion(brief,shots,options) {
  const planned=brief.motion?.version===2 ? planAdvancedMotion(brief,shots) : planMotion(brief,shots)
  requireThat(planned.shots.length===shots.length,'MOTION_STALE shot count')
  for(const [i,s] of shots.entries()) {
    const motion=planned.shots[i], f=motion.fields
    requireThat(motion.shotId===s.id && motion.frames===24*s.seconds && motion.startFrame===24*s.start,
      'MOTION_STALE '+s.id)
    for(const key of motionKeys) {
      clean(f[key],s.id+'.'+key)
      checkCast({...s.card,action:f[key]},options,brief.intent)
    }
    s.card=normalize({...s.card,purpose:f.director_instruction,action:f.action,framing:f.composition,camera:f.camera_movement})
    s.key=fingerprint({original:s.key,schema:planned.schema,motion})
    s.motion=motion
  }
  const {shots:rows,...meta}=planned
  return {...meta,digest:fingerprint({planned,config:brief.motion})}
}

export function plan(brief) {
  requireThat(record(brief) && Number.isSafeInteger(brief.seconds) && brief.seconds>=2 && brief.seconds<=180,'invalid:seconds')
  requireThat(Array.isArray(brief.beats) && brief.beats.length>=1 && brief.beats.length<=90,'invalid:beats')
  const style=clean(brief.style,'style')
  const options=projectOptions(brief)
  const context=options.language!=='zh' || options.location || options.scene ? options : undefined
  if (brief.cast !== undefined) requireThat(Array.isArray(brief.cast) && brief.cast.length===brief.beats.length &&
    brief.cast.every(v=>typeof v==='boolean'),'invalid:cast schedule')
  const lines=brief.approvedLines ?? (brief.product && brief.facts !== undefined ?
    (Array.isArray(brief.facts)?brief.facts:[brief.facts]) : undefined)
  if (lines !== undefined) requireThat(Array.isArray(lines) && lines.every(s=>typeof s==='string' && s.trim()),'invalid:approved lines')
  const shots=brief.beats.map((s,i)=>{
    const id='S'+String(i+1).padStart(2,'0')
    try {
      const card=normalize(s)
      requireThat(!brief.cast || card.cast===brief.cast[i],'cast mismatch')
      requireThat(!lines || card.line===null || lines.includes(card.line),'unapproved line')
      requireThat(!card.cast || (typeof brief.character==='string' && /^[\w-]+$/.test(brief.character) && brief.character!=='none'),'missing:character')
      checkCast(card,options,brief.intent)
      if(card.line) {
        requireThat(!/[{}\\\p{Cf}]/u.test(card.line),'invalid:caption markup')
        if(options.language==='en') {
          requireThat(/[\p{Script=Latin}\d]/u.test(card.line) &&
            !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(card.line),'invalid:English line')
          requireThat(card.line.split(/\s+/u).every(s=>Array.from(s).length<=26),'invalid:English caption word exceeds 26 characters')
        }
      }
      return {id,card,key:fingerprint({card,style,character:card.cast?brief.character:null,context})}
    } catch(e) {
      return {id,error:e.message}
    }
  })
  const valid=shots.every(s=>!s.error)
  if(!valid) return {ready:false,shots}
  requireThat(!brief.character || brief.character==='none' || shots.some(s=>s.card.cast),'requested actor never appears')
  const times=allocate(shots.map(s=>s.card),brief.seconds,options.language)
  let cursor=0
  for (const [i,s] of shots.entries()) {
    s.seconds=times[i]
    s.start=cursor
    cursor+=s.seconds
  }
  const motion=own(brief,'motion') ? applyMotion(brief,shots,options) : null
  const youth=motion?.schema==='edit-mini/motion-v2' ? evaluateYouth(brief,shots,motion) : null
  for(const s of shots) {
    const c=s.card
    s.prompt=[style,c.purpose,c.subject,setting(options,c),c.action,c.props,c.framing,c.camera,c.lighting,
      ...(motion?[s.motion.fields.timeline,s.motion.fields.depth_of_field,s.motion.fields.pacing,s.motion.fields.transition]:[]),
      c.line ? (options.language==='en'?'英语':'')+(c.cast?'同期口播':'画外旁白')+'「'+c.line+'」':'无人声',c.sound].join('。')
  }
  const quoteFen=cursor*30
  const budget={quoteFen,withinDefaultProjectCap:quoteFen<=PROJECT_LIMIT,
    ...(quoteFen>PROJECT_LIMIT?{reason:`Preview only. Exceeds the ${PROJECT_LIMIT} fen project limit.`}:{})}
  return {ready:true,...options,seconds:cursor,budget,shots,...(motion?{motion}:{}),
    ...(youth ? {creativeStandard:YOUTH_STANDARD.schema,youth} : {})}
}

export const dialogueFor = card => card.line
  ? (card.cast?'出镜者面对镜头自然说':'仅画外旁白')+'：「'+card.line+'」' : '无台词'

// Expand only at the Edit boundary. No creative field can inject reference paths or delivery settings.
export function expand(shot, style, actor, portraitIds, raw={}, technique='') {
  const {card:c,seconds} = shot
  const options=projectOptions(raw)
  checkCast(c,options,raw.intent)
  const speech=options.language==='en'?'英语':'普通话'
  const present=c.cast
  if(present) requireThat(actor?.id && actor.wardrobe?.detail && portraitIds?.length,'unbound actor')
  const subject=present? actor.name+'，'+c.subject : '无人物出场，'+c.subject
  const result={
    director_instruction:c.purpose, constraint:'9:16画幅，480p分辨率，24fps，MP4格式',
    baseline:style, scene:setting(options,c), lighting:c.lighting, camera_movement:c.camera,
    character:subject, action:c.action, portraits:present?portraitIds:'NONE', dialogue:dialogueFor(c),
    negative:'无文字无字幕无商标、无水印、无AI生成标识，避免肢体或器物变形，不加镜外配乐，不添加额外对白。',
    consistency:present?'保持参考图同一人的脸型、发型、衣着和配饰，忽略照相背景':'保持主体外形、物体数量和空间朝向稳定',
    composition:c.framing, color_palette:'自然白平衡，保留食物和实物本色，温润低饱和',
    depth_of_field:'焦点锁在主要动作，背景有层次，避免反复拉焦',
    timeline:'0至'+seconds+'秒，'+c.action+'。结尾留半拍供剪辑。',
    mood:style, bright_constraint:'亮部有纹理，暗部保留轮廓',
    character_constraint:present?'只允许同一位主角出镜，口型与'+speech+'一致':'全镜无人入画',
    costume:present?actor.wardrobe.detail:'无角色，不适用',props:c.props,
    pacing:'真实速度，完整呈现动作起止',
    audio:(c.line?'自然成年男声，'+speech+'，温暖松弛，逐字读台词一次，禁用声音模仿。':'无人声。')+c.sound,
    makeup:present?'保留自然皮肤纹理和五官比例':'无角色，不适用',
    transition:'动作收稳后直接切镜，无叠化'
  }
  if(shot.motion) {
    for(const k of motionKeys) result[k]=clean(shot.motion.fields[k],k)
    if(technique) {
      checkCast({...c,action:technique},options,raw.intent)
      result.director_instruction=clean(result.director_instruction+'。'+technique,'director_instruction')
    }
  }
  return result
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const result=plan(JSON.parse(readFileSync(process.argv[2]??0,'utf8')))
    console.log(JSON.stringify(result,null,2))
    if (!result.ready) process.exitCode=2
  } catch(e) {
    console.error(e instanceof SyntaxError?'Invalid JSON':e.message)
    process.exitCode=1
  }
}

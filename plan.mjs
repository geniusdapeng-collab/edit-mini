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
function allocate(shots, seconds) {
  const need=shots.map(s=>s.line ? Math.max(2,Math.ceil([...s.line.replace(/[\p{P}\s]/gu,'')].length/4.2+0.65)) : 3)
  const total=need.reduce((a,b)=>a+b,0)
  requireThat(need.every(n=>n<=45) && total<=seconds && seconds<=shots.length*45,'timing: revise dialogue or shot count')
  const lengths=[...need]
  for(let i=total;i<seconds;i++) {
    const scores=need.map((n,j)=>lengths[j]===45 ? -1 : n/(lengths[j]+1))
    lengths[scores.indexOf(Math.max(...scores))]++
  }
  return lengths
}

export function plan(brief) {
  requireThat(record(brief) && Number.isSafeInteger(brief.seconds) && brief.seconds>=2 && brief.seconds<=180,'invalid:seconds')
  requireThat(Array.isArray(brief.beats) && brief.beats.length>=1 && brief.beats.length<=90,'invalid:beats')
  const style=clean(brief.style,'style')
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
      return {id,card,key:fingerprint({card,style,character:card.cast?brief.character:null})}
    } catch(e) {
      return {id,error:e.message}
    }
  })
  const valid=shots.every(s=>!s.error)
  if(!valid) return {ready:false,shots}
  requireThat(!brief.character || brief.character==='none' || shots.some(s=>s.card.cast),'requested actor never appears')
  const times=allocate(shots.map(s=>s.card),brief.seconds)
  let cursor=0
  for (const [i,s] of shots.entries()) {
    s.seconds=times[i]
    s.start=cursor
    cursor+=s.seconds
    const c=s.card
    s.prompt=[style,c.purpose,c.subject,c.scene,c.action,c.props,c.framing,c.camera,c.lighting,
      c.line ? (c.cast?'同期口播':'画外旁白')+'「'+c.line+'」':'无人声',c.sound].join('。')
  }
  const quoteFen=cursor*30
  const budget={quoteFen,withinDefaultProjectCap:quoteFen<=1000,
    ...(quoteFen>1000?{reason:'Preview only. Exceeds the 1000 fen project limit.'}:{})}
  return {ready:true,seconds:cursor,budget,shots}
}

// Expand only at the Edit boundary. No creative field can inject reference paths or delivery settings.
export function expand(shot, style, actor, portraitIds) {
  const {card:c,seconds} = shot
  const present=c.cast
  if(present) requireThat(actor?.id && actor.wardrobe?.detail && portraitIds?.length,'unbound actor')
  const subject=present? actor.name+'，'+c.subject : '无人物出场，'+c.subject
  const dialogue=c.line ? (present?'出镜者面对镜头自然说':'仅画外旁白')+'：「'+c.line+'」' : '无台词'
  return {
    director_instruction:c.purpose, constraint:'9:16画幅，480p分辨率，24fps，MP4格式',
    baseline:style, scene:c.scene, lighting:c.lighting, camera_movement:c.camera,
    character:subject, action:c.action, portraits:present?portraitIds:'NONE', dialogue,
    negative:'无文字无字幕无商标，避免肢体或器物变形，不加镜外配乐，不添加额外对白。',
    consistency:present?'保持参考图同一人的脸型、发型、衣着和配饰，忽略照相背景':'保持主体外形、物体数量和空间朝向稳定',
    composition:c.framing, color_palette:'自然白平衡，保留食物和实物本色，温润低饱和',
    depth_of_field:'焦点锁在主要动作，背景有层次，避免反复拉焦',
    timeline:'0至'+seconds+'秒，'+c.action+'。结尾留半拍供剪辑。',
    mood:style, bright_constraint:'亮部有纹理，暗部保留轮廓',
    character_constraint:present?'只允许同一位主角出镜，口型与普通话一致':'全镜无人入画',
    costume:present?actor.wardrobe.detail:'无角色，不适用',props:c.props,
    pacing:'真实速度，完整呈现动作起止',
    audio:(c.line?'自然成年男声，普通话，温暖松弛，逐字读台词一次，禁用声音模仿。':'无人声。')+c.sound,
    makeup:present?'保留自然皮肤纹理和五官比例':'无角色，不适用',
    transition:'动作收稳后直接切镜，无叠化'
  }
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

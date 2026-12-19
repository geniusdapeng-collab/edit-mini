// Pure, versioned planning over normalized, timed cards. No model, clock or file access.
// Version 1 remains the compatibility planner; version 2 delegates to the advanced library.
import { validateAdvancedMotion } from './advanced-motion.mjs'
const fps = 24
const own = Object.hasOwn
const record = v => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
const directions = {
  hold:['none'], push:['in'], pull:['out'], tilt:['up','down'],
  pan:['left','right'], slide:['left','right'], follow:['left','right'], orbit:['left','right']
}
const compass = ['left','right','up','down']
const opposite = {left:'right',right:'left',up:'down',down:'up',in:'out',out:'in'}
const has = (v,keys) => keys.some(k=>own(v,k))
function check(ok,where,detail,code='MOTION_INVALID') {
  if (!ok) throw Error(code+' '+where+' '+detail)
}
function shape(value,keys,where) {
  check(record(value),where,'expected object')
  for(const key of Object.keys(value)) check(keys.includes(key),where,'unknown key '+key)
}
function choice(value,key,options,where) {
  if(own(value,key)) check(options.includes(value[key]),where,key+' must be one of '+options.join(', '))
}
function text(value,where) {
  check(typeof value==='string' && value.isWellFormed() && value===value.trim() && value.length>0 &&
    value.length<=160 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}【】{}\\]|:\/\/|data:|待生成|占位符|^(?:null|undefined|todo)$/iu.test(value),
    where,'expected a short plain description')
}
export function validateMotion(config,count) {
  if (record(config) && config.version === 2) return validateAdvancedMotion(config,count)
  shape(config,['version','genre','intensity','shots'],'motion')
  choice(config,'version',[1],'motion')
  choice(config,'genre',['auto','travel','portrait','product','action'],'motion')
  choice(config,'intensity',['calm','balanced','bold'],'motion')
  if (!own(config,'shots')) return
  check(record(config.shots),'motion.shots','expected an object keyed by shot ID')
  for(const [id,o] of Object.entries(config.shots)) {
    check(/^S(?:0[1-9]|[1-8]\d|90)$/.test(id) && (count===undefined || Number(id.slice(1))<=count),id,'unknown shot')
    shape(o,['mode','direction','locked','view','opening','landing','cue','focus','match','subjectDirection','window','modelFields'],id)
    if(own(o,'modelFields')) {
      const a=o.modelFields
      check(Array.isArray(a) && a.length>0 && new Set(a).size===a.length &&
        a.every(k=>['camera','framing','purpose'].includes(k)),id,'invalid model field provenance')
    }
    choice(o,'mode',Object.keys(directions),id)
    choice(o,'direction',[...compass,'none','in','out'],id)
    choice(o,'subjectDirection',[...compass,'none'],id)
    choice(o,'view',['open','single','multi'],id)
    choice(o,'locked',[true,false],id)
    for(const k of ['opening','landing','cue','match']) if(own(o,k)) text(o[k],id+'.'+k)
    check(id!=='S01' || !own(o,'match'),id,'first shot has no incoming cut')
    if(own(o,'focus')) {
      shape(o.focus,['from','to'],id+'.focus')
      text(o.focus.from,id+'.focus.from')
      text(o.focus.to,id+'.focus.to')
      check(o.focus.from!==o.focus.to,id,'focus needs two different targets')
    }
    if(own(o,'window')) {
      const w=o.window
      check(Array.isArray(w) && w.length===2 && Number.isSafeInteger(w[0]) && Number.isSafeInteger(w[1]) &&
        w[0]>=0 && w[1]>w[0] && w[1]<=45*fps,id,'invalid window [startFrame,endFrame)')
    }
    check(!o.mode || !o.direction || directions[o.mode].includes(o.direction),id,'direction conflicts with mode','MOTION_CONFLICT')
  }
}

const cameraWords = {
  hold:/^固定$|固定机位|固定镜头|静止机位|机位锁死|机位(?:保持|贴桌)?(?:固定|不动|静止)|镜头(?:保持)?(?:固定|不动|静止)|静止镜头|锁定机位|\b(?:fixed|static|locked[- ]?off|stationary)\b(?![- ](?:focus|lens|object|subject|background))|camera (?:remains |stays )?still/iu,
  push:/(?:缓|轻|短|前|慢|小幅|迅速|快速)推(?!开|门|车)|推近|推进|推镜|向前推|\b(?:push|dolly|track|zoom)[ -]?in\b/iu,
  pull:/(?:缓|轻|后|慢|小幅)拉(?!焦)|拉远|后退|拉镜|\b(?:pull|dolly|track|zoom)[ -]?(?:back|out)\b/iu,
  tilt:/仰摇|俯摇|[上下]摇|摇(?:向|到)[上下]|抬升镜头|\btilt\b/iu,
  pan:/平摇|[左右]摇|摇(?:向|到)[左右]|横摇|\bpan\b/iu,
  slide:/横移|侧移|平移|[左右]移(?:动|镜)?|\b(?:slide|truck|lateral dolly)\b/iu,
  follow:/跟拍|跟随|追拍|追随|\b(?:follow|tracking shot|track alongside)\b/iu,
  orbit:/环绕|绕拍|绕行|绕到|绕至|转到背面|\b(?:orbit|arc around|circle around)\b/iu
}
const rack = /移焦|转焦|拉焦|焦点.{0,20}(?:移向|转到|移到|转向|转移)|\b(?:rack|shift|pull) focus\b/iu
const focusLock = /锁焦|锁定焦点|焦点(?:始终|全程)?(?:锁定|固定|锁在)|(?:不必|不要|不许|不得|不|切勿|勿|禁止|避免|无需)(?:移焦|转焦|拉焦)|\b(?:fixed|locked) focus\b|\b(?:no|without|avoid) (?:rack|shift|pull) focus\b/iu
function axis(value) {
  if(/\bleft to right\b/i.test(value)) return ['right']
  if(/\bright to left\b/i.test(value)) return ['left']
  const found=[]
  for(const [k,re] of Object.entries({
    left:/向左|往左|右往左|右至左|右到左|左(?:移|摇)|\bleft\b/iu,
    right:/向右|往右|左往右|左至右|左到右|右(?:移|摇)|\bright\b/iu,
    up:/向上|往上|仰摇|上摇|抬升镜头|\bup(?:wards?)?\b/iu,
    down:/向下|往下|俯摇|下摇|\bdown(?:wards?)?\b/iu
  })) if(re.test(value)) found.push(k)
  return found
}
const affirmative = part => part.replace(
  /(?:避免|不(?!动)|禁止|切勿|无需|勿|无须|无(?=推进|拉远|移焦|平摇|环绕)|\b(?:no|never|without|avoid|not|don't)\b).*$/iu,'')
// Classify only the author's camera clause. Never turn an actor's motion, view angle
// or a negated direction into an instruction for the camera.
function classify(raw,id) {
  const clauses=raw.split(/[，,。；;\n]|\b(?:then|but)\b/iu)
  const found=new Set(), axes=new Set()
  for(const part of clauses) {
    const s=affirmative(part)
    const actor=/^(?:主体|人物|主角|物体|小鸟|飞鸟|车辆|演员|the (?:subject|bird|actor|car))/.test(s.trim().toLowerCase())
    if(actor && !/相机|镜头|机位|camera/i.test(s)) continue
    for(const [mode,re] of Object.entries(cameraWords)) if(re.test(s)) {
      found.add(mode)
      if(directions[mode].length>1) for(const a of axis(s)) if(directions[mode].includes(a)) axes.add(a)
    }
  }
  const conflict=(ok,detail)=>check(ok,id,detail,'MOTION_CONFLICT')
  if(found.has('hold') && found.size>1 && /(?:开头|起幅|开始|起初|先|结尾|最后|末尾|落幅|initially|at first|at the end).{0,8}(?:固定机位|固定镜头|机位固定|机位不动|static|fixed)/iu.test(raw) &&
    !/全程|全镜|始终|throughout/i.test(raw)) found.delete('hold')
  conflict(!found.has('hold') || found.size===1,'fixed camera and movement')
  conflict(!(found.has('push') && found.has('pull')),'push and pull')
  for(const a of axes) conflict(!axes.has(opposite[a]),'opposed camera directions')
  const mode=found.size===1 ? [...found][0] : 'custom'
  return {mode,direction:directions[mode]?.length===1 ? directions[mode][0] : mode!=='custom' && axes.size===1 ? [...axes][0] : 'unknown',
    needsSpace:['orbit','slide','follow'].some(k=>found.has(k)),orbit:found.has('orbit')}
}

function describe(brief,shot,i,genre) {
  const {card:c,id,seconds}=shot
  const raw=brief.beats[i], o=brief.motion.shots?.[id]??{}
  const authored=has(raw,['camera','cameraMovement','camera_movement'])
  const framed=has(raw,['framing','composition'])
  const supplied={camera:authored,framing:framed,purpose:has(raw,['purpose','director_instruction'])}
  for(const key of o.modelFields??[]) check(supplied[key],id,'model field missing: '+key)
  const en=brief.language==='en'
  const lng=(zh,english)=>en ? english : zh
  const camera=authored ? classify(c.camera,id) : null
  const mode=o.mode??camera?.mode
  const dir=o.direction??camera?.direction??(directions[mode]?.length===1 ? directions[mode][0] : undefined)
  const view=o.view??'open'
  const conflict=(ok,detail)=>check(ok,id,detail,'MOTION_CONFLICT')
  conflict(!o.locked || mode,'lock requires an explicit camera or mode')
  conflict(!o.direction || mode,'direction requires mode or explicit camera')
  conflict(!o.mode || !camera || camera.mode===o.mode,'mode conflicts with explicit camera')
  conflict(!o.direction || !camera || camera.direction==='unknown' || camera.direction===dir,'direction conflicts with explicit camera')
  conflict(!mode || mode==='custom' && !o.direction || directions[mode]?.includes(dir) ||
    authored && !o.direction && dir==='unknown','missing or incompatible direction')
  const frames=seconds*fps
  check(!o.window || o.window[1]<=frames,id,'window exceeds shot duration')
  const visual=[authored?c.camera:'',c.action,framed?c.framing:''].join('。')
  if(view==='single') {
    const views=[visual,c.purpose,c.scene,c.subject,o.cue,o.match,o.opening,o.landing,o.focus?.from,o.focus?.to].filter(Boolean).join('。').split(/[，,。；;]/u).map(affirmative)
    check(!views.some(f=>/绕至|绕到|画外空间|背面|楼后|背后视角|unseen side|back side|reverse angle|behind the building/iu.test(f)),
      id,'requested unseen space in a single view','MOTION_VIEW_MISMATCH')
  }
  const otherCamera=[c.action,c.purpose,framed?c.framing:'',o.opening,o.landing,o.cue]
    .filter(Boolean).flatMap(v=>v.split(/[，,。；;]/u)).filter(v=>/摄影机|机位|镜头|相机|\bcamera\b/iu.test(v))
  const asserted=otherCamera.map(v=>classify(v,id)).filter(a=>a.mode!=='custom')
  for(const a of asserted) {
    conflict(mode===a.mode && (a.direction==='unknown' || dir===a.direction),
      'keep camera directions in camera or mode and match the other fields')
  }
  const focus=o.focus ? {from:o.focus.from,to:o.focus.to} : null
  const refocus=focus || rack.test(visual.replace(/(?:不必|不要|不许|不得|不|切勿|勿|禁止|避免|无需)(?:反复)?(?:移焦|拉焦|转焦)|(?:no|without|avoid) (?:rack|shift|pull) focus/giu,''))
  conflict(!refocus || !focusLock.test(visual.replace(
    /(?:不必|不要|不许|不得|不|切勿|禁止|避免|无需)(?:锁焦|锁定焦点)|(?:no|without|avoid) (?:fixed|locked) focus/giu,'')),'fixed focus and rack focus')
  const source=[c.subject,c.scene,c.action,has(raw,['purpose','director_instruction']) ? c.purpose : ''].join('。')
  const vertical=/上方|高耸|高塔|楼顶|塔尖|飞檐|檐角|柱顶|山峰|山巅|耸立|tower|summit|spire|canopy|rooftop/i.test(source)
  const detail=/特写|纹理|细节|工艺|边缘|微距|食物|蒸汽|质感|close[- ]up|detail|texture|macro|steam/i.test(source.replace(/(?:不|禁止|无需|避免)特写|no close[- ]up/giu,''))
  const dynamic=/冲刺|奔跑|飞过|越过|驶过|飞掠|疾驰|飞驰|滑行|追赶|sprint|rac(e|ing)|flies|flying|running|speeds past|slides past/i.test(c.action)
  const actor=axis(c.action.replace(/(?:焦点|焦距|相机|镜头|摄影机|\b(?:focus|camera)\b)[^，。；,;]*/giu,''))
  const subjectDirection=o.subjectDirection??(actor.length===1 ? actor[0] : 'unknown')
  conflict(mode!=='follow' || !['left','right'].includes(subjectDirection) || !opposite[dir] ||
    opposite[dir]!==subjectDirection,'tracking direction opposes subject travel')
  const talking=Boolean(c.cast && c.line)
  const spoken=c.line ? (en ? (c.line.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)??[]).length/2.5 :
    [...c.line.replace(/[\p{P}\s]/gu,'')].length/4.2) : 0
  const dense=talking && seconds-spoken<1.5
  const topic=genre!=='auto' ? genre : brief.product ? 'product' : c.cast ? 'portrait' :
    dynamic ? 'action' : detail ? 'product' : 'travel'
  const role=talking ? 'speech' : refocus || detail || topic==='product' ? 'detail' :
    dynamic || topic==='action' ? 'pursuit' : vertical ? 'reveal' :
    i===0 ? 'establish' : i===brief.beats.length-1 ? 'resolve' : 'observe'
  return {i,id,c,o,camera,mode,dir,framed,view,frames,start:shot.start,focus,refocus:Boolean(refocus),lng,
    topic,role,vertical,dynamic,talking,dense,subjectDirection,authored,raw}
}

function nominate(s,intensity) {
  const {mode,dir,camera,authored,frames,talking,view,topic,role,subjectDirection:subject,lng:t}=s
  const candidates=[], rejected=[]
  function offer(m,d,cost,reason) {
    const explicit=Boolean(mode && mode===m && dir===d)
    const invalid=(why,code='MOTION_CONFLICT')=>{
      check(!explicit,s.id,why,code)
      rejected.push({mode:m,direction:d,reason:why})
    }
    if(mode && !explicit) return invalid(t('遵守已指定的运镜','Respect the specified camera'))
    if((m==='orbit' || camera?.orbit) && view!=='multi')
      return invalid(t('环绕需要多视角依据','An orbit needs multiple verified views'),'MOTION_VIEW_MISMATCH')
    if(view==='single' && (['slide','follow','orbit','pull','custom'].includes(m) || camera?.needsSpace))
      return invalid(t('单一视角不能推断画外空间','This move may expose space beyond a single view'),'MOTION_VIEW_MISMATCH')
    if(!explicit && m!=='hold') {
      if(frames<4*fps || s.dense) return invalid(t('短镜或密集口播留给主体','Reserve short or dense shots for the subject'))
      if(s.refocus) return invalid(t('让焦点交接独自完成变化','Give focus the only change'))
      if(talking && !['push','pull'].includes(m)) return invalid(t('口播保留正面视线','Protect the speaking eyeline'))
    }
    if(!explicit && m!=='hold') cost+=intensity==='calm' ? 5 : intensity==='bold' ? -1 : 0
    candidates.push({mode:m,direction:d,cost,reason})
  }
  if(mode) offer(mode,dir,0,authored ? t('保留原稿机位','Preserve the authored camera') :
    t('遵守逐镜指定','Use the specified movement'))
  const still=s.refocus || s.dynamic && topic!=='action' || s.dense
  if(mode!=='hold') offer('hold','none',still ? 0 : talking ? 2 : 4,
    s.refocus ? t('用清晰度交接视线','Transfer attention through focus') :
      talking ? t('让口型与目光稳定','Protect speech and eyeline') :
        t('让画内动作成为重点','Leave the action to the subject'))
  if(mode) {
    if(mode==='hold') rejected.push({mode:'push',direction:'in',reason:t('保留指定的固定机位','Keep the fixed viewpoint')})
    return {candidates,rejected}
  }
  const lateral=subject==='left' || subject==='right' ? subject : null
  const forward=s.i===0 || role==='detail'
  if((topic==='portrait' && s.c.cast) || talking) {
    offer('push','in',forward ? 1 : 4,t('靠近第一处表情变化','Draw closer to a change in expression'))
    offer('pull','out',role==='resolve' ? 0 : 4,t('留出回望环境的距离','Restore the surrounding space'))
  } else if(topic==='portrait') {
    offer('push','in',1,t('从环境靠近细节','Approach an environmental detail'))
  } else if(topic==='action' || s.dynamic) {
    if(lateral) offer('follow',lateral,topic==='action'?0:3,t('保持与主体同向','Travel with the subject'))
    else rejected.push({mode:'follow',direction:'unknown',reason:t('缺少明确横向动作','No horizontal subject direction')})
    offer('pull','out',3,t('露出动作的去向','Reveal the destination'))
  } else if(topic==='product') {
    offer('slide',lateral??'right',1,t('沿轮廓显出表面纹理','Reveal texture along the contour'))
    offer('push','in',1,t('从整体靠近局部','Move from outline to detail'))
    offer('orbit',lateral??'right',intensity==='bold'?0:3,t('以短弧交代立体轮廓','Show volume with a short arc'))
  } else {
    if(s.vertical) offer('tilt','up',0,t('从低处揭示高处结构','Reveal the vertical structure from below'))
    offer('pan',lateral??'right',role==='establish' ? 1 : 3,t('展开可见的横向空间','Reveal the visible breadth'))
    offer('push','in',role==='observe'?1:3,t('从环境引向主体','Lead from setting to subject'))
    if(!s.vertical) offer('pull','out',role==='resolve'?0:3,t('结束时重新交代环境','Return to the wider setting'))
  }
  return {candidates,rejected}
}

function edge(a,b,left,right) {
  const repeats=a.mode===b.mode && a.mode!=='hold' && a.mode!=='custom'
  const reverse=opposite[a.direction]===b.direction
  const crosses=opposite[left.subjectDirection]===right.subjectDirection
  const sustained=a.mode==='follow' && b.mode==='follow' && a.direction===b.direction
  const cut=right.o.match
  const cost=(repeats && !sustained ? 4 : 0)+(reverse && !cut ? 4 : 0)+
    (crosses && !cut && b.mode!=='hold' ? 3 : 0)
  return {cost,repeats,reverse,crosses}
}

// A state keeps the best history ending at this candidate, with or without
// a previous accent. Equal cost keeps the first path in stable nomination order.
function choose(rows,intensity) {
  let prev=[{cost:0,used:false}]
  for(const [i,s] of rows.entries()) {
    const next=new Map()
    for(const [j,option] of s.candidates.entries()) {
      const accent=!s.authored && !s.talking && !s.refocus && s.frames>=4*fps &&
        option.mode!=='hold' && intensity!=='calm' && !s.o.locked
      for(const parent of prev) {
        const cut=i ? edge(parent.option,option,rows[i-1],s) : null
        for(const peak of accent && !parent.used ? [false,true] : [false]) {
          const benefit=peak ? (intensity==='bold' ? 3 : 1)+
            (['reveal','pursuit','detail'].includes(s.role) ? 2 : 0) : 0
          const used=peak || parent.used
          const key=j+'-'+used
          const cost=parent.cost+option.cost+(cut?.cost??0)-benefit
          if(!next.has(key) || next.get(key).cost>cost)
            next.set(key,{parent,option,cost,peak,used,cut})
        }
      }
    }
    prev=[...next.values()]
  }
  let best=prev.reduce((a,b)=>a.cost<=b.cost?a:b)
  const cost=best.cost, path=[]
  while(best.option) {
    path.push(best)
    best=best.parent
  }
  return {cost,path:path.reverse()}
}

function cameraText(s,mode,d,peak,intensity) {
  const {lng:t}=s
  if(s.authored) return s.c.camera
  if(mode==='hold') return t('固定机位，保持画面边缘稳定','Fixed camera with steady frame edges')
  const side={left:t('左','left'),right:t('右','right'),up:t('上','up'),down:t('下','down')}[d]
  const move={
    push:t('向前轻推','push in'),pull:t('向后拉远','pull back'),
    tilt:t(d==='up'?'向上仰摇':'向下俯摇','tilt '+side),
    pan:t('向'+side+'平摇','pan '+side),
    slide:t('向'+side+'短距离横移','slide a short distance '+side),
    follow:t('向'+side+'跟拍，保留前方空间','follow '+side+' with room ahead'),
    orbit:t('向'+side+'短弧环绕','orbit '+side+' in a short arc')
  }[mode]
  const within=s.view==='single' ? t('只在已见范围内，','Stay within the visible view. ') : ''
  const pace=peak && intensity==='bold' ? t('明确而平顺地','Decisively ') :
    peak ? t('平顺地','Smoothly ') : t('克制地','Gently ')
  return within+pace+move+t('，接近落幅时减速',' and ease into the final frame')
}

function frameWindow(s) {
  if(s.o.window) return [...s.o.window]
  const n=s.frames
  const cue=s.o.cue, line=s.c.line
  const position=cue && line ? line.indexOf(cue) : -1
  const start=position<0 ? Math.round(n*(s.refocus ? .38 : .18)) :
    Math.min(n-24,Math.max(8,Math.round(n*position/line.length)))
  const end=s.refocus || position>=0 ? Math.min(n-6,start+Math.max(12,Math.round(n*(s.refocus ? .18 : .35)))) :
    Math.round(n*.78)
  return [start,end]
}

function project(s,prev,selection,intensity) {
  const {option,peak,cut}=selection
  const {mode,direction}=option
  const {c,o,lng:t,frames:n,focus,topic,role}=s
  const moving=mode!=='hold' && mode!=='custom'
  const camera=cameraText(s,mode,direction,peak,intensity)
  const [a,b]=frameWindow(s)
  const framing=s.framed ? c.framing :
    s.talking ? t('平视中近景，眼睛清晰，嘴部无遮挡','Eye-level medium close-up with clear eyes and mouth') :
    topic==='product' ? t('近景，保留轮廓和细节，留出字幕区','Close view with legible outlines and caption space') :
    topic==='action' ? t('中景，运动方向前方留白','Medium view with lead room') :
    topic==='portrait' && c.cast ? t('中景，眼睛靠近上三分线','Medium view with eyes near the upper third') :
    t('全景，近处轮廓与远处层次分明','Wide view with distinct near and far planes')
  const opening=o.opening??(focus ? focus.from+t('清晰，两个目标均可见',' in focus with both targets visible') : framing)
  const landing=o.landing??(focus ? focus.to+t('清晰，维持至切点',' clear until the cut') :
    moving ? ({
      push:t('主体细节可辨','Subject detail is legible'),pull:t('主体与环境同框','Subject in its surroundings'),
      tilt:direction==='up'?t('上方轮廓清晰','Upper contour is clear') :
        direction==='down'?t('下方轮廓清晰','Lower contour is clear'):t('落幅轮廓清晰','Final contour is clear'),
      pan:t('下一处空间关系清楚','The newly visible space is legible'),slide:t('侧面层次清楚','Depth across the edge is clear'),
      follow:t('主体前方仍有空间','Lead room remains'),orbit:t('保持已知轮廓','Keep the established contours')
    })[mode] : framing)
  const composition=s.framed ? framing :
    o.opening || o.landing || focus ? t('起幅','Start with ')+opening+t('，落幅',' and finish with ')+landing : framing
  const incoming=prev ? {from:prev.id,...cut,match:o.match??null} : null
  const transition=!prev ? t('首镜直接开始','Open directly') :
    o.match ? t('沿用上一镜的','Match the previous ')+o.match+t('，直接切入',' with a straight cut') :
    cut.reverse || cut.crosses ? t('方向改变前看清空间关系，停稳后直切','Reestablish spatial direction before a settled straight cut') :
    t('延续上一镜的视线落点，直接切入','Carry the point of attention through a straight cut')
  const depth=focus ? t('焦点从','Shift focus once from ')+focus.from+t('一次移至',' to ')+focus.to+t('，不回跳',' without hunting') :
    s.refocus ? t('遵循原稿的焦点交接，避免回跳','Follow the written focus transfer without hunting') :
    s.talking ? t('保持眼睛与口型清晰','Keep eyes and lips sharp') :
    t('主体动作清晰，背景层次稳定','Keep the action clear against stable background layers')
  const beats=[]
  function beat(phase,lo,hi,instruction) {
    if(hi>lo) beats.push({phase,frames:[lo,hi],instruction})
  }
  beat('prepare',0,a,t('起幅','Start on ')+opening)
  const action=mode==='custom' ? t('按原稿机位拍摄','Keep the authored camera') :
    moving ? camera : t('机位保持稳定','Keep the camera still')
  const limit=s.authored && s.view==='single' ? t('保持在已见范围内','Stay within the visible view') : ''
  const moreDirection=s.camera?.direction==='unknown' && o.direction
  const axisNote=moreDirection ? t('镜头向'+({left:'左',right:'右',up:'上',down:'下'})[o.direction],'Camera moves '+o.direction) : ''
  const trigger=o.cue ? t('以“'+o.cue+'”为节拍','Cue on “'+o.cue+'”') : ''
  beat('move',a,b,[a===0 && o.opening,trigger,c.action,action,axisNote,limit,s.refocus && depth,b===n && o.landing]
    .filter(Boolean).join(t('。','. ')))
  beat('settle',b,n,t('落幅','End on ')+landing)
  const seconds=f=>String(Number((f/fps).toFixed(3)))+t('秒','s')
  const timeline=beats.map(({frames:[lo,hi],instruction})=>seconds(lo)+t('至',' to ')+seconds(hi)+t('，',', ')+instruction).join(t('。','. '))
  const pacing=s.talking ? t('以口播为先，表情自然，尾音留白','Protect speech, expression and the last syllable') :
    peak ? t('主动作清楚，落幅减速','Make the main change legible and ease out') :
    t('保持真实速度，保留动作起落','Natural speed with a readable start and finish')
  const intent={
    speech:t('用目光与表情托住口播','Keep attention on the expression during speech'),
    detail:t('让细节的变化清楚可辨','Make the change in detail legible'),
    pursuit:t('交代动作方向与去向','Show the direction and destination of the action'),
    reveal:t('借近处轮廓揭示空间层次','Reveal depth using the near contour'),
    establish:t('建立主体与环境的关系','Establish the subject in its setting'),
    resolve:t('在动作结束处留出停顿','Leave a pause at the end of the action'),
    observe:t('让观众看清动作的起止','Make the whole action readable')
  }[role]
  const purpose=has(s.raw,['purpose','director_instruction']) ? c.purpose : intent
  const fields={camera_movement:camera,composition,action:c.action,depth_of_field:depth,timeline,pacing,
    director_instruction:purpose,transition}
  const sourceOf=(key,written)=>written ? (o.modelFields?.includes(key)?'model':'authored') : 'planned'
  const origin=!s.authored && s.mode ? 'specified' : sourceOf('camera',s.authored)
  const rejected=[...s.rejected,...s.candidates.filter(k=>k!==option).map(({mode,direction,cost})=>({
    mode,direction,reason:cost>option.cost ? t('本镜适配成本更高','Higher local cost') :
      t('比较相邻切点与全片重点后按稳定次序择优','Compared cuts and emphasis, then applied the stable tie break')
  }))]
  const sources={camera:origin,composition:sourceOf('framing',s.framed),
    purpose:sourceOf('purpose',has(s.raw,['purpose','director_instruction'])),
    window:o.window?'specified':o.cue && c.line?.includes(o.cue)?'line-estimate':'estimate'}
  const risks=[
    mode==='custom' && 'CHECK_CAMERA_PATH', direction==='unknown' && 'CHECK_DIRECTION',
    cut?.reverse && 'REVERSED_CAMERA',cut?.crosses && 'REVERSED_SUBJECT',
    cut?.repeats && 'REPEATED_MOVE',s.refocus && 'CHECK_FOCUS_TIMING',
    s.talking && moving && 'CHECK_LIP_VISIBILITY',s.view!=='open' && 'CHECK_VISIBLE_SPACE'
  ].filter(Boolean)
  const fallback=s.refocus ? t('维持两个目标同时清晰，用主体变化交接视线','Keep both targets sharp and cue with subject action') :
    moving ? t('缩小运动幅度，保留起落幅的可见重点','Shorten the move and preserve visible endpoints') :
    t('保留机位，简化主体动作','Preserve the viewpoint and simplify the subject action')
  return {shotId:s.id,sources,risks,fallback,startFrame:s.start*fps,frames:n,mode,direction,origin,locked:o.locked??false,view:s.view,
    role,genre:topic,peak,opening,landing,subjectDirection:s.subjectDirection,cue:o.cue??null,focus,beats,
    reason:option.reason,candidates:s.candidates,rejected,incoming,fields}
}

export function planMotion(brief,shots) {
  check(Array.isArray(shots) && shots.length>0 && shots.length<=90 && Array.isArray(brief?.beats) &&
    brief.beats.length===shots.length,'motion','expected 1 to 90 timed shots')
  validateMotion(brief.motion,shots.length)
  const {genre='auto',intensity='balanced'}=brief.motion
  let cursor=0
  const rows=shots.map((shot,i)=>{
    check(shot?.id==='S'+String(i+1).padStart(2,'0') && record(shot.card) && record(brief.beats[i]) &&
      shot.start===cursor && Number.isSafeInteger(shot.seconds) && shot.seconds>=2 && shot.seconds<=45,
      shot?.id??i,'expected normalized, consecutive timed shots')
    cursor+=shot.seconds
    const row=describe(brief,shot,i,genre)
    return {...row,...nominate(row,intensity)}
  })
  check(cursor===brief.seconds && cursor<=180,'motion','total length differs from the brief')
  const {cost,path}=choose(rows,intensity)
  const planned=rows.map((s,i)=>project(s,rows[i-1],path[i],intensity))
  return {schema:'edit-mini/motion-v1',fps,frames:cursor*fps,intensity,genre,cost,shots:planned}
}

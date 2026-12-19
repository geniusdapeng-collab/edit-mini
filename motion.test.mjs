import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { plan,expand } from './plan.mjs'
import { planMotion,validateMotion } from './motion.mjs'

function input(cards=[{}],motion={},options={}) {
  const beats=cards.map(c=>({subject:'青石桥',scene:'远山与水面',action:'水波泛起',cast:false,line:null,...c}))
  const draft={beats,seconds:6*beats.length,style:'写实',...options}
  const {ready,shots}=plan(draft)
  assert.equal(ready,true)
  return [{...draft,motion},shots]
}
const run=(...params)=>planMotion(...input(...params))
const shot=(o={},c={},options={})=>run([c],{shots:{S01:o}},options).shots[0]

test('pure, deterministic planning and eight complete Edit fields',()=>{
  const args=input([{}, {subject:'山峰'}, {action:'云雾散开'}],{version:1})
  const before=structuredClone(args)
  const result=planMotion(...args)
  assert.deepEqual(args,before)
  assert.deepEqual(result,planMotion(...args))
  assert.deepEqual(result,JSON.parse(JSON.stringify(result)))
  assert.equal(result.schema,'edit-mini/motion-v1')
  assert.equal(result.frames,432)
  assert.equal(result.shots.filter(s=>s.peak).length,1)
  for(const [i,s] of result.shots.entries()) {
    assert.equal(s.startFrame,i*144)
    assert.equal(s.incoming?.from,result.shots[i-1]?.shotId)
    assert.deepEqual(Object.keys(s.fields).sort(),['action','camera_movement','composition','depth_of_field',
      'director_instruction','pacing','timeline','transition'])
    assert.ok(Object.values(s.fields).every(v=>typeof v==='string' && v.trim()))
    assert.ok(s.candidates.length<=4 && s.candidates.some(k=>k.mode===s.mode))
    assert.ok(s.rejected.every(k=>k.reason))
  }
})

test('a locked future shot changes an earlier choice, preserving the stronger cut',()=>{
  const top={subject:'山峰'}
  const alone=run([top]).shots[0]
  const together=run([top,top],{shots:{S02:{mode:'tilt',direction:'up',locked:true}}})
  assert.equal(alone.mode,'tilt')
  assert.equal(together.shots[0].mode,'pan')
  assert.equal(together.shots[1].mode,'tilt')
  assert.equal(together.shots[1].locked,true)
  assert.equal(together.shots[1].peak,false)
  assert.ok(together.shots[0].candidates.find(k=>k.mode==='tilt').cost <
    together.shots[0].candidates.find(k=>k.mode==='pan').cost)
})

test('explicit camera and framing survive aliases and exact default wording',()=>{
  const framing='近景，保留杯口轮廓'
  for(const key of ['camera','cameraMovement','camera_movement']) {
    const camera='平视稳定机位，动作发生时轻推近'
    const s=shot({locked:true},{[key]:camera,composition:framing})
    assert.equal(s.origin,'authored')
    assert.equal(s.mode,'push')
    assert.equal(s.fields.camera_movement,camera)
    assert.equal(s.fields.composition,framing)
  }
  assert.equal(shot().origin,'planned')
  assert.equal(shot({mode:'hold'}).origin,'specified')
  assert.equal(shot({}, {camera:'低角度仰拍，匾额不特写'}).mode,'custom')
  assert.equal(shot({}, {camera:'镜头不动，小鸟向右移动'}).mode,'hold')
  assert.equal(shot({}, {camera:'固定机位，不要推进'}).mode,'hold')
  assert.equal(shot({direction:'left'}, {camera:'轻轻平摇'}).direction,'left')
  assert.match(shot({direction:'left'}, {camera:'轻轻平摇'}).fields.timeline,/向左/)
  assert.equal(shot({}, {camera:'fixed focus, pan left'}).mode,'pan')
  assert.equal(shot({}, {camera:'no pan right, static camera'}).mode,'hold')
})

test('conflicts fail closed with the affected shot ID',()=>{
  for(const [o,c={}] of [
    [{locked:true}], [{direction:'right'}], [{mode:'tilt'}], [{mode:'pan',direction:'up'}],
    [{mode:'pull'},{camera:'固定机位'}], [{direction:'left'},{camera:'向右平摇'}],
    [{mode:'hold'},{camera:'低机位仰拍'}], [{focus:{from:'露珠',to:'叶片'}},{camera:'固定机位，焦点锁定'}],
    [{},{camera:'全程固定机位，同时轻推近'}], [{},{camera:'镜头不动，同时推进'}],
    [{},{camera:'向左平摇，向右平摇'}], [{},{camera:'push in and pull back'}],
    [{},{camera:'fixed camera, pan right'}], [{},{camera:'locked focus and rack focus'}]
  ]) assert.throws(()=>shot(o,c),/MOTION_CONFLICT S01/)
})

test('rack focus is independent of camera movement, uses a bounded frame interval and an incoming match',()=>{
  const config={shots:{S02:{mode:'hold',window:[54,78],focus:{from:'露珠',to:'杯沿'},cue:'看杯子',match:'玻璃弧线'}}}
  const s=run([{line:'露珠。'}, {action:'热气升起',line:'看杯子。'}],config).shots[1]
  assert.equal(s.mode,'hold')
  assert.equal(s.startFrame,144)
  assert.deepEqual(s.beats.map(({phase,frames})=>[phase,frames]),[
    ['prepare',[0,54]],['move',[54,78]],['settle',[78,144]]
  ])
  assert.match(s.fields.timeline,/2\.25秒至3\.25秒.*看杯子.*露珠.*杯沿/)
  assert.match(s.fields.depth_of_field,/露珠.*一次移至.*杯沿/)
  assert.equal(s.fields.action,'热气升起')
  assert.match(s.fields.transition,/玻璃弧线/)
  assert.equal(s.incoming.match,'玻璃弧线')
  assert.equal(shot({focus:config.shots.S02.focus}).mode,'hold')
  assert.equal(shot({}, {camera:'机位贴桌固定，单次移焦'}).mode,'hold')
  const full=shot({mode:'tilt',direction:'down',window:[0,144],opening:'山峰',landing:'湖面'})
  assert.equal(full.beats.length,1)
  assert.match(full.fields.timeline,/山峰.*向下俯摇.*减速.*湖面/)
})

test('space constraints reject unsupported views and retain a visible alternative',()=>{
  for(const o of [{mode:'orbit',direction:'right'}, {mode:'slide',direction:'left',view:'single'},
    {mode:'pull',view:'single'}, {mode:'follow',direction:'right',view:'single'}])
    assert.throws(()=>shot(o),/MOTION_VIEW_MISMATCH S01/)
  assert.throws(()=>shot({view:'single'},{camera:'低视角绕至背面'}),/MOTION_VIEW_MISMATCH/)
  assert.throws(()=>shot({view:'single'},{camera:'神秘轨迹'}),/MOTION_VIEW_MISMATCH/)
  assert.equal(shot({view:'single'},{camera:'向上仰摇，不绕到背面'}).mode,'tilt')
  assert.equal(shot({mode:'orbit',direction:'left',view:'multi'}).mode,'orbit')
  const s=shot({view:'single'},{subject:'陶瓷纹理'})
  assert.equal(s.mode,'push')
  assert.match(s.fields.camera_movement,/只在已见范围内/)
  assert.ok(s.rejected.some(k=>k.mode==='slide' && k.reason.includes('单一视角')))
})

test('genre, intensity, speech and short-shot protection affect the actual choice',()=>{
  const one=(genre,intensity)=>run([{}],{genre,intensity}).shots[0]
  assert.equal(one('travel','calm').mode,'hold')
  assert.equal(one('travel','bold').mode,'pan')
  assert.equal(one('product','balanced').mode,'slide')
  assert.equal(one('portrait','balanced').mode,'push')
  const speech=shot({}, {cast:true,line:'今天让我们一起尝一碗热腾腾的浓汤。'}, {seconds:5,character:'host'})
  assert.equal(speech.mode,'hold')
  assert.equal(speech.peak,false)
  assert.equal(speech.role,'speech')
  assert.match(speech.fields.depth_of_field,/眼睛与口型/)
  assert.equal(shot({}, {}, {seconds:3}).mode,'hold')
  assert.equal(shot({mode:'push'}, {}, {seconds:3}).mode,'push')
})

test('English subject travel, camera direction and cuts are tracked separately',()=>{
  const opts={language:'en'}
  const card={subject:'A bicycle',scene:'Track',action:'It speeds past from left to right',line:'Watch it fly.'}
  const second={...card,action:'It speeds past from right to left'}
  const follow=run([card,card],{genre:'action'},opts).shots
  assert.ok(follow.every(k=>k.mode==='follow' && k.direction==='right'))
  assert.equal(follow[1].incoming.cost,0)
  assert.match(follow[0].fields.timeline,/0s to .*follow right.*6s/)
  const result=run([card,second],{shots:{S01:{mode:'pan',direction:'left'},S02:{mode:'pan',direction:'right'}}},opts)
  const [a,b]=result.shots
  assert.equal(a.subjectDirection,'right')
  assert.equal(a.direction,'left')
  assert.ok(b.incoming.reverse && b.incoming.crosses && b.incoming.cost>0)
  assert.match(b.fields.transition,/direction/)
  assert.equal(a.fields.action,card.action)
})

test('invalid shapes, keys, special characters and unbounded windows are rejected',()=>{
  for(const config of [null,[],{version:3},{extra:1},{intensity:'max'},{genre:'unknown'},{shots:null},
    {shots:{S02:{}}},{shots:{S00:{}}},{shots:{S1:{}}},JSON.parse('{"__proto__":{}}')])
    assert.throws(()=>validateMotion(config,1),/MOTION_INVALID/)
  for(const o of [null,{motion:true},{mode:'fly'},{direction:'around'},{locked:1},{view:'unseen'},{match:'x'},
    {window:[1,145]},{window:[5,4]},{window:[.5,12]},{window:[0,0]},{window:[-1,3]},
    {cue:'https://example.test'},{landing:'【运镜】'},{opening:'a\nb'},{cue:'  '},{cue:'x'.repeat(161)},
    {focus:{from:'x'}},{focus:{from:'x',to:'x'}},{focus:{from:'x',to:'y',untrusted:true}}])
    assert.throws(()=>shot(o),/MOTION_INVALID/)
  const [draft,shots]=input()
  assert.throws(()=>planMotion(draft,[]),/MOTION_INVALID/)
  assert.throws(()=>planMotion(draft,[{...shots[0],start:1}]),/MOTION_INVALID/)
  assert.throws(()=>planMotion({...draft,seconds:5},shots),/MOTION_INVALID/)
})

test('the 90-shot limit and 45-second cards have contiguous, complete frame coverage',()=>{
  for(const result of [run(Array(90).fill({line:'风。'}),{}, {seconds:180}),run([{}],{}, {seconds:45})]) {
    let cursor=0
    for(const s of result.shots) {
      assert.equal(s.startFrame,cursor)
      let end=0
      for(const beat of s.beats) {
        assert.equal(beat.frames[0],end)
        assert.ok(beat.frames[1]>end)
        end=beat.frames[1]
      }
      assert.equal(end,s.frames)
      cursor+=s.frames
    }
    assert.equal(cursor,result.frames)
  }
})

test('visible space, direction and timing provenance are independently checked',()=>{
  assert.throws(()=>shot({view:'single',landing:'露出楼阁背面'}),/MOTION_VIEW_MISMATCH/)
  assert.throws(()=>shot({mode:'follow',direction:'right',subjectDirection:'left'}),/MOTION_CONFLICT/)
  const cue=shot({cue:'杯子'}, {line:'待会看看杯子。'})
  assert.equal(cue.sources.window,'line-estimate')
  assert.ok(cue.beats[1].frames[0]>50)
  assert.equal(shot({cue:'第一滴落下'}).sources.window,'estimate')
  const explicit=shot({view:'single',window:[12,108]}, {camera:'向上仰摇，不绕到背面'})
  assert.equal(explicit.sources.window,'specified')
  assert.equal(explicit.fields.camera_movement,'向上仰摇，不绕到背面')
  assert.match(explicit.fields.timeline,/保持在已见范围内/)
})

test('the documented draft projects one focus window into the preview and the Edit contract',()=>{
  const guide=readFileSync(new URL('./MOTION-PLAN.md',import.meta.url),'utf8')
  const draft=JSON.parse(guide.split('~~~json')[1].split('~~~')[0])
  const result=plan(draft)
  const s=result.shots[1]
  assert.equal(result.ready,true)
  assert.equal(s.start,6)
  assert.equal(s.seconds,6)
  const fields=expand(s,draft.style,null,[],draft)
  assert.match(fields.timeline,/2\.25秒至3\.25秒/)
  assert.ok(s.prompt.includes(fields.timeline))
  assert.ok(fields.camera_movement.includes('固定机位'))
  assert.deepEqual(s.motion.fields,Object.fromEntries(Object.keys(s.motion.fields).map(k=>[k,fields[k]])))
})

test('all structured moves remain well formed across language, intensity, view and duration',()=>{
  const modes={hold:['none'],push:['in'],pull:['out'],tilt:['up','down'],
    pan:['left','right'],slide:['left','right'],follow:['left','right'],orbit:['left','right']}
  for(const [mode,dirs] of Object.entries(modes)) for(const direction of dirs) for(const view of ['single','open','multi'])
    for(const language of ['zh','en']) for(const intensity of ['calm','balanced','bold']) for(const seconds of [2,3,6,45]) {
      const spec={mode,direction,view}
      const card=language==='en' ? {subject:'Tea',action:'Steam rises',scene:'Window',line:'Tea.',cast:false} :
        {subject:'茶',action:'热气升起',scene:'靠窗',line:'茶。',cast:false}
      const draft={style:'Natural',seconds,language,beats:[card],motion:{intensity,shots:{S01:spec}}}
      if((view==='single' && ['pull','slide','follow','orbit'].includes(mode)) || (view!=='multi' && mode==='orbit')) {
        assert.throws(()=>plan(draft),/MOTION_VIEW_MISMATCH/)
        continue
      }
      const p=plan(draft)
      assert.ok(p.ready)
      const s=p.shots[0]
      assert.equal(s.motion.mode,mode)
      assert.equal(s.motion.direction,direction)
      const fields=expand(s,draft.style,null,[],draft)
      assert.ok(fields.timeline.includes(fields.action))
      assert.equal(Object.keys(fields).length,25)
      assert.ok(!JSON.stringify(fields).includes('undefined'))
      assert.ok(plan({...draft,beats:[{...card,camera:fields.camera_movement}]}).ready)
    }
})

test('single-view focus, cross-field directions and negated focus locks',()=>{
  const hold={mode:'hold',view:'single'}
  const focus={from:'杯沿',to:'茶叶'}
  assert.throws(()=>shot({...hold,focus:{from:'楼前',to:'楼后背面'}}),/MOTION_VIEW_MISMATCH/)
  assert.throws(()=>shot(hold,{purpose:'镜头绕至建筑背面'}),/MOTION_VIEW_MISMATCH/)
  assert.throws(()=>shot(hold,{action:'摄影机向右横移，云雾掠过'}),/MOTION_CONFLICT/)
  assert.throws(()=>shot({mode:'push'},{framing:'固定机位的全景'}),/MOTION_CONFLICT/)
  assert.throws(()=>shot({...hold,focus},{camera:'固定机位，禁止移焦'}),/MOTION_CONFLICT/)
  assert.equal(shot({...hold,focus},{camera:'固定机位，不要锁焦'}).mode,'hold')
  for(const phrase of ['禁止转焦','不得移焦','不许移焦','避免反复移焦']) {
    assert.equal(shot(hold,{camera:'固定机位，'+phrase}).mode,'hold')
  }
  assert.doesNotMatch(run([{}],{genre:'portrait'}).shots[0].fields.composition,/眼睛/)
  assert.equal(shot({},{camera:'轻轻抬升镜头'}).direction,'up')
  assert.doesNotMatch(shot({},{camera:'gently tilt'},{language:'en'}).landing,/Lower|Upper/)
})

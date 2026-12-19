import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNoWatermark, captionText, render, validate, wordLines } from './post.mjs'
import { expand, fingerprint, plan } from './plan.mjs'
import { Ledger } from './ledger.mjs'
import { processShot } from './dispatch.mjs'
import { currentDraft, currentEdit, immutable } from './revisions.mjs'
import { reviewedSources } from './task-post.mjs'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'portrait cut-')))
const first = join(dir, "one ' & $(false).mp4")
const second = join(dir, 'second.mp4')
const silent = join(dir, 'no audio.mp4')
const music = join(dir, 'loop.wav')
const spec = { clips: [{ file:first, seconds:2 }, { file:second, seconds:2 }],
  title: '听见春天\n遇见好时光', kicker: '清晨 · 每日一刻',
  captions: [{ start:0, end:1.2, text:'风吹过树梢的声音。' },
    { start:2.1, end:3.5, text:'有时只需要停一停，\n就能听见这座城市的心跳。' }] }

function ff(...args) {
  return execFileSync('ffmpeg', ['-nostdin','-v','error','-xerror', ...args], { timeout: 60000 })
}

before(() => {
  for (const [file,color,hz] of [[first,'0x809596',440], [second,'0x534732',660], [silent,'black',0]]) {
    const sound = hz ? ['-f','lavfi','-i','sine=duration=2:frequency=' + hz,'-c:a','aac'] : []
    ff('-f','lavfi','-i','color=size=480x832:duration=2:rate=24:color=' + color,
      ...sound,'-c:v','libx264','-preset','ultrafast',file)
  }
  ff('-f','lavfi','-i','sine=duration=1:frequency=220:sample_rate=48000',music)
})
after(() => rmSync(dir, { recursive:true, force:true }))

test('timeline, 24 fps frame alignment, exact limits and special characters', () => {
  assert.equal(validate(spec), 4)
  assert.equal(validate({ ...spec, title:'风'.repeat(16), kicker:'100% [x]: "test"',
    captions:[{start:0,end:4,text:'唱'.repeat(30)}] }),4)
  for (const patch of [{ clips:[] }, { clips:[{seconds:0}] }, { clips:[{seconds:2.01}] },
    { title:'空\n\n行' }, { credit:'   ' }, { kicker:'a\nb' }, { title:'x'.repeat(17) },
    { title:'{\\pos(0,0)}' }, { title:'\\N' }, { title:'\rDialogue:' }, { credit:'\u202E' },
    { captions:[{start:-1,end:3,text:'早'}] }, { captions:[{start:1,end:4.2,text:'晚'}] },
    { captions:[{start:1,end:1,text:'零'}] }, { captions:[spec.captions[0],spec.captions[0]] }]) {
    assert.throws(() => validate({ ...spec, ...patch }))
  }
})

test('watermark fields and AI-generated labels are forbidden in every post spec', () => {
  assert.equal(assertNoWatermark(spec), true)
  for (const key of ['credit','watermark','watermarkText','logo','badge','aiLabel','aiBadge','stamp']) {
    assert.throws(() => validate({ ...spec, [key]: 'AI 生成' }), new RegExp('WATERMARK_FORBIDDEN ' + key))
  }
  for (const patch of [{ title: 'AI 生成' }, { kicker: '由 AI 生成' }, { title: 'AI-generated film' },
    { captions: [{ ...spec.captions[0], text: '本片由人工智能生成' }] }]) {
    assert.throws(() => validate({ ...spec, ...patch }), /WATERMARK_FORBIDDEN/)
  }
})

test('title placement, zero-based still index and optional clip digest have strict boundaries', () => {
  assert.equal(validate({ ...spec, titlePosition:'lower', coverFrame:95 }), 4)
  assert.equal(validate({ ...spec, titlePosition:'upper', coverFrame:0 }), 4)
  for (const titlePosition of ['left','',null,1]) {
    assert.throws(() => validate({ ...spec, titlePosition }), /titlePosition/)
  }
  for (const coverFrame of [-1, 96, 1.1, '6', null, NaN]) {
    assert.throws(() => validate({ ...spec, coverFrame }), /coverFrame/)
  }
  for (const sha256 of [null, '', 1, 'g'.repeat(64), '0'.repeat(63), 'a'.repeat(65)]) {
    assert.throws(() => validate({ ...spec, clips:[{ ...spec.clips[0], sha256 }] }), /sha256/)
  }
})

test('English caption and title layout respects spaces, apostrophes, two-line limits and explicit breaks',()=>{
  const text="We're ready now. Enjoy the morning breeze."
  const rows=wordLines(text,26)
  assert.equal(rows.length,2)
  assert.ok(rows.every(s=>s.length<=26))
  assert.equal(rows.join(' '),text)
  assert.deepEqual(wordLines("It's clear.\nLet's go.",26),["It's clear.","Let's go."])
  const en={...spec,language:'en',title:'The Early Morning',captions:[{start:0,end:1,text}]}
  assert.equal(validate(en),4)
  for(const invalid of ['X'.repeat(27),'X'.repeat(24)+' YYY '+'Z'.repeat(23),'\\N','{text}',text.repeat(2)]) {
    assert.throws(()=>validate({...en,captions:[{start:0,end:1,text:invalid}]}))
  }
  assert.throws(()=>validate({...en,language:'fr'}),/language/)
  assert.throws(()=>validate({...en,title:'w'.repeat(15)}),/splitting a word/)
})

test('only display captions lose punctuation, with no empty row or fused words', () => {
  for (const [raw, visible] of [
    ['山水之间。', '山水之间'], ['“你好！”——再见……', '你好 再见'],
    ['慢一点，听风。', '慢一点 听风'], ['风，\n吹来了！', '风\n吹来了'],
    ['…\n风。', '风'], ['……？！', ''], ['Already clean', 'Already clean'],
    ["We're here;let’s go!", 'Were here lets go'], ['A/B, 3.5', 'A B 3 5']
  ]) {
    assert.equal(captionText(raw), visible)
    assert.doesNotMatch(visible, /\p{P}/u)
  }
  for (const text of ['{hidden}', '\\N', 'a\n\nb', 'a\u202eb']) {
    assert.throws(() => validate({ ...spec, captions:[{start:0, end:1, text}] }), /Invalid caption/)
  }
})

function digest(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

// Isolated synthetic video, review and ledger. No account or live task is used.
async function filmFixture(language, incomplete=false, advanced=false) {
  const home=mkdtempSync(join(dir,'fixture-'))
  const task=join(home,'task')
  mkdirSync(join(task,'private'),{recursive:true,mode:0o700})
  const ledger=join(home,'.workloom','edit-mini','ledger.sqlite')
  const projectId='fixture-101'
  const line=language==='en' ? "It's morning. Slowly enjoy your tea." : '茶香满屋，喝一杯早茶吧。'
  const raw=JSON.parse(readFileSync(new URL('./example.json',import.meta.url)))
  raw.seconds=7
  raw.language=language
  raw.beats[1].line=line
  const data={'brief.json':raw,'private/authority.json':{projectId},'route.json':{},'facts.json':{}}
  const files={}
  for(const [name,value] of Object.entries(data)) {
    immutable(join(task,name),value)
    files[name]=digest(join(task,name))
  }
  immutable(join(task,'private/input-pin.json'),{schema:'edit-mini/input-v1',editRevision:currentEdit,files})
  const draft=currentDraft(task)
  const shots=plan(raw).shots.map(s=>({shotId:s.id,seconds:s.seconds,start:s.start,line:s.card.line,
    fields:expand(s,raw.style,null,null,raw),payloadHash:fingerprint(s)}))
  const candidate={schema:'edit-mini/review-v1',projectId,language,brief:{duration:raw.seconds},
    editRevision:currentEdit,draftRevision:0,draftHash:draft.previous,shots,summary:[],promptsSha256:fingerprint(shots)}
  // Only the delivery gate sees this marker in this fixture: it must stop before
  // attempting any motion measurement when no signed acceptance exists.
  if(advanced) candidate.motion={schema:'edit-mini/motion-v2',digest:'f'.repeat(64)}
  const pin=fingerprint(candidate)
  const reviews=shots.map(({shotId,payloadHash})=>({shotId,payloadHash}))
  const approval={reviewer:'test fixture',digest:pin,shots:reviews}
  for(const key of ['facts','theme','requirements','continuity','delivery']) approval[key]={pass:true,reason:'Offline test fixture'}
  const source={projectId,promptsSha256:candidate.promptsSha256,
    shots:shots.map(({shotId,seconds,fields})=>({shotId,durationSec:seconds,fields}))}
  const g7={schema:'edit-mini/g7-v1',source,digest:pin,reviewer:approval.reviewer,contracts:[],
    reviewSha256:fingerprint(approval)}
  const permissions=reviews.map((row,i)=>({...row,fen:shots[i].seconds*30}))
  const binding={project:projectId,digest:fingerprint({evidence:fingerprint(g7),permissions}),
    capFen:300,otherFen:0,taskCapFen:300,expiresAt:new Date(Date.now()+60000).toISOString()}
  immutable(join(task,'candidate.'+pin+'.json'),candidate)
  immutable(join(task,'review.'+pin+'.json'),approval)
  immutable(join(task,'g7.json'),g7)
  immutable(join(task,'production-shots.json'),source)
  immutable(join(task,'authorization-receipt.json'),{binding,permissions})
  const db=new Ledger(ledger)
  const clips=[]
  try {
    db.bind(binding)
    for(const [i,permission] of permissions.entries()) {
      const {shotId,fen}=permission
      const {seconds}=shots[i]
      const file=join(task,shotId+'.mp4')
      await processShot(db,projectId,permission,async()=>({taskId:'fixture-'+shotId}),task)
      ff('-f','lavfi','-i','color=size=480x832:duration='+seconds+':rate=24:color=0x809596',
        '-f','lavfi','-i','sine=duration='+seconds+':frequency='+(i?440:660),'-c:v','libx264','-c:a','aac',file)
      const sha256=digest(file)
      clips.push({file,seconds,sha256})
      if(incomplete && i===1) continue
      db.settle(projectId,shotId,fen,sha256)
      immutable(join(task,shotId+'.receipt.json'),{shotId,seconds,...db.get(projectId,shotId)})
    }
  } finally {db.close()}
  const cut={title:'Morning Rituals',kicker:'Tea',clips,
    captions:[{shotId:'S02',start:3.1,end:6.9,text:line}]}
  return {home,task,cut,ledger,pin}
}

test('formal CLI checks settled sources, renders two English rows and keeps the ledger read-only',async()=>{
  const {home,task,cut,ledger,pin}=await filmFixture('en')
  const out=join(home,'master'), input=join(home,'post.json')
  const before=digest(ledger)
  // Redirect userInfo only inside this CLI test child so it cannot access the real Mini ledger.
  const setup=join(home,'fixture-home.mjs')
  writeFileSync(setup, "import os from 'node:os'\nimport {syncBuiltinESMExports} from 'node:module'\n"+
    "os.userInfo=()=>({homedir:import.meta.dirname})\nsyncBuiltinESMExports()\n")
  const run=()=>JSON.parse(execFileSync(process.execPath,['--import',setup,
    fileURLToPath(new URL('./post.mjs',import.meta.url)),input,out,'--task',task],
    {env:{PATH:process.env.PATH,HOME:home},encoding:'utf8',timeout:60000,stdio:'pipe'}))
  const cue=cut.captions[0]
  writeFileSync(input,JSON.stringify({...cut,captions:[{...cue,text:'Other copy.'}]}))
  assert.throws(run,/Caption source mismatch S02/)
  assert.ok(!existsSync(out))
  writeFileSync(input,JSON.stringify(cut))
  const receipt=run()
  assert.equal(receipt.source.digest,pin)
  assert.equal(receipt.source.language,'en')
  assert.equal(receipt.source.captionsSha256,fingerprint(cut.captions))
  assert.deepEqual(receipt.source.media.map(row=>row.sha256),cut.clips.map(c=>c.sha256))
  assert.equal(receipt.frames,168)
  const final=frame(join(out,'final.mp4'),4)
  const bare=frame(join(out,'clean.mp4'),4)
  for(const y of [600,632]) assert.ok(diff(final,bare,y,y+30)>5)
  assert.ok(diff(final,bare,580,680,0,20)<3 && diff(final,bare,580,680,460,480)<3)
  writeFileSync(cut.clips[0].file,readFileSync(cut.clips[1].file))
  rmSync(out,{recursive:true})
  assert.throws(run,/SHA-256 mismatch/)
  assert.ok(!existsSync(out))
  assert.equal(digest(ledger),before)
})

test('formal advanced-motion v2 post is blocked without a post-generation motion acceptance',async()=>{
  const {home,task,cut}=await filmFixture('zh',false,true)
  const out=join(home,'master-advanced'), input=join(home,'post-advanced.json')
  writeFileSync(input,JSON.stringify(cut))
  const setup=join(home,'fixture-home.mjs')
  writeFileSync(setup, "import os from 'node:os'\nimport {syncBuiltinESMExports} from 'node:module'\n"+
    "os.userInfo=()=>({homedir:import.meta.dirname})\nsyncBuiltinESMExports()\n")
  assert.throws(()=>execFileSync(process.execPath,['--import',setup,
    fileURLToPath(new URL('./post.mjs',import.meta.url)),input,out,'--task',task],
    {env:{PATH:process.env.PATH,HOME:home},encoding:'utf8',timeout:60000,stdio:'pipe'}),
  /MOTION_ACCEPTANCE_REQUIRED/)
  assert.equal(existsSync(out),false)
})

test('formal cuts reject missing, altered, reordered, extra or misplaced dialogue and stale media evidence',async t=>{
  const {task,cut,ledger,pin}=await filmFixture('zh')
  const db=new Ledger(ledger,{readOnly:true})
  t.after(()=>db.close())
  const verify=patch=>reviewedSources({...cut,...patch},task,db)
  const cue=cut.captions[0]
  const pair=[{...cue,end:4.5,text:'茶香满屋，'},{...cue,start:4.6,text:'喝一杯\n早茶吧。'}]
  assert.equal(verify({captions:pair}).language,'zh')
  for(const captions of [[],[...pair].reverse(),[cue,cue],[{...cue,shotId:'S01'}],
    [{...cue,shotId:'S03'}],[{...cue,shotId:undefined}],[{...cue,start:2.9}],[{...cue,end:7.1}],
    [{...cue,text:'茶香满屋，喝两杯早茶吧。'}],[{...cue,text:'茶香满屋喝一杯早茶吧。'}],
    [{shotId:'S01',start:0,end:1,text:'多出的台词'},cue]]) {
    assert.throws(()=>verify({captions}),/Caption/)
  }
  const [a,b]=cut.clips
  for(const clips of [[b,a],[a],[a,{...b,sha256:a.sha256}],[a,{...b,seconds:4.25}],
    [a,{...b,file:a.file}],[a,{...b,shotId:'S01'}]]) assert.throws(()=>verify({clips}),/Clip|count/)
  assert.throws(()=>verify({language:'en'}),/language/)
  for(const name of ['brief.json','candidate.'+pin+'.json','review.'+pin+'.json','production-shots.json',
    'g7.json','authorization-receipt.json','S02.receipt.json','private/S02.dispatch.json']) {
    const path=join(task,name), original=readFileSync(path)
    const data=JSON.parse(original)
    if(name==='authorization-receipt.json') data.binding.digest='a'.repeat(64)
    else if(name==='private/S02.dispatch.json') data.record.taskId='other'
    else if(name==='S02.receipt.json') data.sha256='b'.repeat(64)
    else data.changed=true
    writeFileSync(path,JSON.stringify(data))
    assert.throws(()=>verify({}),name)
    writeFileSync(path,original)
  }
  assert.equal(verify({}).digest,pin)
})

test('a task with an accepted but unsettled shot cannot be used for a formal film',async t=>{
  const {task,cut,ledger}=await filmFixture('en',true)
  const db=new Ledger(ledger,{readOnly:true})
  t.after(()=>db.close())
  assert.throws(()=>reviewedSources(cut,task,db),/unsettled ledger entry S02/)
})

test('a same-size portrait with a different digest blocks the entire cut before any output', () => {
  const out = join(dir,'wrong-source')
  const clips = [spec.clips[0], { ...spec.clips[1], sha256:digest(first) }]
  assert.throws(() => render({ ...spec, clips }, out), /SHA-256 mismatch for clip 2/)
  assert.ok(!existsSync(out))
  assert.throws(() => render({ ...spec, clips:[{ ...clips[1], file:'remote:clip' }], captions:[] }, out), /absolute local/)
  assert.ok(!existsSync(out))
})

test('missing audio, mismatched duration, network input, invalid BGM and unreadable data fail before publication', () => {
  const corrupt = join(dir,'bad.mp4')
  writeFileSync(corrupt,'not media')
  const target = join(dir,'blocked')
  for (const [file,seconds,reason] of [[silent,2,/Missing audio/],[first,3,/duration mismatch/],
    ['https://example.invalid/media',2,/absolute local/],[corrupt,2,/ffprobe/]]) {
    assert.throws(() => render({ ...spec, clips:[{ file, seconds }], captions:[] }, target), reason)
  }
  assert.throws(() => render({ ...spec, bgm:silent },target),/Missing audio/)
  assert.ok(!existsSync(target))
})

function frame(file, second) {
  return ff('-ss',String(second),'-i',file,'-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1')
}

function diff(a,b,y1,y2,x1=0,x2=480) {
  let delta = 0
  for (let y=y1; y<y2; y++) for (let x=x1; x<x2; x++) {
    const i = 480*y + x
    delta += Math.abs(a[i] - b[i])
  }
  return delta / ((y2-y1)*(x2-x1))
}

// Measure a sinusoid in a decoded, half-second mono window.
function level(file, second, hz) {
  const samples = ff('-ss',String(second),'-i',file,'-t','0.5','-vn','-ac','1','-ar','8000','-f','f32le','pipe:1')
  let re = 0, im = 0
  for (let i=0; i<samples.length/4; i++) {
    const angle = 2*Math.PI*hz*i/8000
    const v = samples.readFloatLE(4*i)
    re += v*Math.cos(angle)
    im += v*Math.sin(angle)
  }
  return Math.hypot(re,im)*8/samples.length
}

test('CLI preserves programme audio, loops music and burns captions without a fixed badge or extra title segment', () => {
  const input = join(dir,'edit.json')
  const out = join(dir,'delivery')
  writeFileSync(input, JSON.stringify({ ...spec, bgm:music }))
  const receipt = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('./post.mjs',import.meta.url)),input,out
  ], { encoding:'utf8',timeout:60000 }))
  assert.deepEqual([receipt.width,receipt.height,receipt.fps,receipt.frames,receipt.seconds],[480,832,24,96,4])
  assert.deepEqual([receipt.titlePosition,receipt.coverFrame,receipt.verifiedClips],['upper',0,0])
  assert.equal(receipt.watermarkFree,true)
  assert.deepEqual(readdirSync(out).sort(),['clean.mp4','cover.png','final.mp4'])
  const clean = join(out,'clean.mp4')
  const final = join(out,'final.mp4')
  const cover = join(out,'cover.png')
  const opening = frame(final,0.5)
  const later = frame(final,1.5)
  const bare = frame(clean,0.5)
  assert.equal(opening.length,480*832)
  assert.ok(diff(opening,bare,105,250)>10, 'title visible')
  assert.ok(diff(opening,bare,600,680)>4, 'caption visible')
  assert.ok(diff(frame(cover,0),opening,0,280)<4, 'title in cover')
  assert.ok(diff(frame(cover,0),bare,600,680)<3, 'caption omitted from cover')
  assert.ok(diff(later,bare,105,250)<3, 'title gone')
  assert.ok(diff(later,bare,31,56,372,446)<3,'no fixed badge after opening')
  assert.ok(diff(later,bare,31,56,35,150)<3,'no persistent credit or watermark after opening')
  assert.ok(diff(frame(final,3.95),frame(clean,3.95),300,480)>25, 'fade to black')
  for (const [time,hz] of [[0.5,440],[2.5,660]]) {
    const voice = level(final,time,hz)
    const bgm = level(final,time,220)
    assert.ok(voice>0.02 && bgm>0.001 && bgm<voice*0.4, 'audible programme above music')
    assert.ok(level(clean,time,hz)>0.02 && level(clean,time,220)<0.001, 'clean audio retained')
  }
  const previous = readFileSync(final)
  assert.throws(() => render(spec,out),/already exists/)
  assert.deepEqual(readFileSync(final),previous)
})

test('punctuated input matches clean caption pixels and punctuation alone paints no panel', () => {
  const raw = { ...spec, titlePosition:'lower', captions:[
    {start:0,end:1.2,text:'放慢脚步，听一听风的声音……！'},
    {start:1.3,end:1.9,text:'……'},
    {start:2,end:3.9,text:'茶香满屋。'}
  ] }
  const original = structuredClone(raw)
  const expected = { ...spec, titlePosition:'lower', captions:[
    {start:0,end:1.2,text:'放慢脚步 听一听风的声音'},
    {start:2,end:3.9,text:'茶香满屋'}
  ] }
  const a = join(dir,'with-marks'), b = join(dir,'display')
  render(raw,a)
  render(expected,b)
  assert.deepEqual(raw,original)
  for (const time of [0.5,1.6,2.5]) {
    assert.deepEqual(frame(join(a,'final.mp4'),time),frame(join(b,'final.mp4'),time))
  }
  assert.ok(diff(frame(join(a,'final.mp4'),1.6),frame(join(a,'clean.mp4'),1.6),590,690)<3)
})

test('single clip with no music or captions preserves the source tone', () => {
  const out = join(dir,'single')
  const receipt = render({ ...spec, clips:[spec.clips[0]], captions:[] },out)
  assert.equal(receipt.bgm,false)
  assert.equal(receipt.frames,48)
  assert.ok(level(join(out,'final.mp4'),0.5,440)>0.02)
})

test('lower title leaves the face clear, keeps motion and sound, and uses only frame 132 for the cover', () => {
  const moving = join(dir,'moving.mp4')
  // One bright frame in the second clip, at absolute index 48 + 84.
  ff('-f','lavfi','-i',"color=size=480x832:duration=4:rate=24:color=black,drawbox=color=white:t=fill:enable='eq(n,84)'",
    '-f','lavfi','-i','sine=duration=4:frequency=660','-c:v','libx264','-c:a','aac',moving)
  const intro = join(dir,'intro.mp4')
  ff('-f','lavfi','-i','color=size=480x832:duration=2:rate=24:color=white,fade=in:n=35',
    '-f','lavfi','-i','sine=duration=2:frequency=440','-c:v','libx264','-c:a','aac',intro)
  const out = join(dir,'lower')
  const clips = [{file:intro,seconds:2,sha256:digest(intro).toUpperCase()},
    {file:moving,seconds:4,sha256:digest(moving)}]
  const receipt = render({ ...spec, clips, titlePosition:'lower', coverFrame:132,
    captions:[{start:0,end:1.15,text:'路过湖边，\n听见风声。'}] },out)
  assert.deepEqual([receipt.titlePosition,receipt.coverFrame,receipt.verifiedClips,
    receipt.titleOverlaySeconds,receipt.frames,receipt.seconds],['lower',132,2,1.4,144,6])
  assert.deepEqual(readdirSync(out).sort(),['clean.mp4','cover.png','final.mp4','title-overlay.png'])
  const clean = join(out,'clean.mp4')
  const final = join(out,'final.mp4')
  const overlay = join(out,'title-overlay.png')
  const still = frame(join(out,'cover.png'),0)
  const selected = frame(clean,5.5)
  const early = frame(final,0.25)
  const later = frame(final,1)
  const bare = frame(clean,1)
  // RGB PNG and YUV video round white differently in a grayscale decode.
  assert.ok(diff(still,selected,80,340)<3 && diff(still,frame(clean,5.45),80,340)>200, 'exact still')
  assert.ok(diff(still,selected,450,590)>20, 'full title present on late still')
  assert.ok(diff(early,later,80,340)>85 && diff(later,bare,80,340)<2, 'moving face area')
  assert.ok(diff(later,bare,31,56,372,446)<3, 'no badge over the moving opening')
  assert.ok(diff(still,selected,31,56,372,446)<3, 'no badge on cover')
  assert.ok(diff(later,bare,450,590)>15, 'lower title present')
  assert.ok(diff(frame(final,1.42),frame(clean,1.42),450,590)<2, 'lower title cleared')
  assert.ok(level(final,0,440)>0.02 && level(final,2.5,660)>0.02, 'native audio throughout')
  const alpha = ff('-i',overlay,'-vf','alphaextract','-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1')
  assert.equal(alpha.length,480*832)
  for (let y=31;y<56;y++) assert.ok(alpha.subarray(y*480+372,y*480+446).every(v=>v===0))
  assert.ok(alpha.subarray(80*480,340*480).every(v => v === 0), 'transparent over face')
  assert.ok(alpha.subarray(450*480,585*480).some(v => v > 248), 'opaque title')
  assert.ok(alpha.subarray(595*480).every(v => v < 210), 'no title glyphs in caption area')
  const composite = ff('-i',clean,'-i',overlay,'-filter_complex',
    '[0:v]trim=start_frame=24,setpts=PTS-STARTPTS[base];[base][1:v]overlay',
    '-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1')
  assert.ok(diff(composite,later,450,585)<5, 'transparent artwork matches programme')
  assert.ok(diff(composite,later,595,668)>5, 'captions in programme only')
})

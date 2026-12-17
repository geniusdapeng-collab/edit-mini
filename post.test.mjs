import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { render, validate } from './post.mjs'

const dir = mkdtempSync(join(tmpdir(), 'portrait cut-'))
const first = join(dir, "one ' & $(false).mp4")
const second = join(dir, 'second.mp4')
const silent = join(dir, 'no audio.mp4')
const music = join(dir, 'loop.wav')
const spec = { clips: [{ file:first, seconds:2 }, { file:second, seconds:2 }],
  title: '听见春天\n遇见好时光', kicker: '清晨 · 每日一刻', credit: '旅途记录',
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

function digest(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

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

test('CLI preserves programme audio, loops music quietly, burns captions and AI label without adding a title segment', () => {
  const input = join(dir,'edit.json')
  const out = join(dir,'delivery')
  writeFileSync(input, JSON.stringify({ ...spec, bgm:music }))
  const receipt = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('./post.mjs',import.meta.url)),input,out
  ], { encoding:'utf8',timeout:60000 }))
  assert.deepEqual([receipt.width,receipt.height,receipt.fps,receipt.frames,receipt.seconds],[480,832,24,96,4])
  assert.deepEqual([receipt.titlePosition,receipt.coverFrame,receipt.verifiedClips],['upper',0,0])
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
  assert.ok(diff(later,bare,31,56,372,446)>10,'AI label remains')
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

test('single clip with no music, captions or credit preserves the source tone', () => {
  const out = join(dir,'single')
  const receipt = render({ ...spec, credit:undefined, clips:[spec.clips[0]], captions:[] },out)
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
  const receipt = render({ ...spec, clips, titlePosition:'lower', coverFrame:132, credit:undefined,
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
  assert.ok(diff(later,bare,31,56,372,446)>10, 'AI badge')
  assert.ok(diff(later,bare,450,590)>15, 'lower title present')
  assert.ok(diff(frame(final,1.42),frame(clean,1.42),450,590)<2, 'lower title cleared')
  assert.ok(level(final,0,440)>0.02 && level(final,2.5,660)>0.02, 'native audio throughout')
  const alpha = ff('-i',overlay,'-vf','alphaextract','-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1')
  assert.equal(alpha.length,480*832)
  assert.ok(alpha.subarray(80*480,340*480).every(v => v === 0), 'transparent over face')
  assert.ok(alpha.subarray(450*480,585*480).some(v => v > 248), 'opaque title')
  assert.ok(alpha.subarray(595*480).every(v => v < 210), 'no title glyphs in caption area')
  const composite = ff('-i',clean,'-i',overlay,'-filter_complex',
    '[0:v]trim=start_frame=24,setpts=PTS-STARTPTS[base];[base][1:v]overlay',
    '-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1')
  assert.ok(diff(composite,later,450,585)<5, 'transparent artwork matches programme')
  assert.ok(diff(composite,later,595,668)>5, 'captions in programme only')
})

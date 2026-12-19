import test from 'node:test'
import assert from 'node:assert/strict'
import { plan, expand } from './plan.mjs'
import { validateMotion } from './motion.mjs'
import { validateAdvancedMotion } from './advanced-motion.mjs'
import { compareMotion } from './motion-preview.mjs'
import { write } from './write.mjs'
import { assertYouthPlan, evaluateYouth, verifyYouthReview, YOUTH_STANDARD } from './youth.mjs'
import { COOL_MOTION_IDS, COOL_MIN_SHARE, MOTION_LIBRARY, MOTION_BY_ID } from './motion-library.mjs'

const nanchang = () => ({
  intent: '来南昌玩，跟着我冲！', style: '清晨有朝气的城市旅行', seconds: 30, language: 'zh',
  location: '南昌', character: 'host', cast: [true, false, false, false, true],
  motion: { version: 2, genre: 'travel', intensity: 'bold' },
  beats: [
    { subject: '李大鹏', cast: true, scene: '清晨热闹的街道', action: '笑着向镜头招手，转身往前带路',
      line: '我是李大鹏！今天带你冲进南昌的烟火气！', purpose: '用行动和笑意把观众拉进现场' },
    { subject: '南昌拌粉和瓦罐汤', cast: false, scene: '街边餐桌', action: '筷子挑起油亮的米粉，热气从瓦罐里冒出来',
      line: '先嗦一口拌粉，再喝一勺热汤！' },
    { subject: '滕王阁', cast: false, scene: '滕王阁外立面', action: '飞檐和朱柱在阳光里闪亮，云影掠过屋脊',
      line: '现在登滕王阁，把一城风光尽收眼底！' },
    { subject: '赣江江面', cast: false, scene: '滕王阁上看赣江日落', action: '江面波光跳动，白鹭从左边飞向右边',
      line: '看，赣江的落日正给南昌镀金！' },
    { subject: '李大鹏', cast: true, scene: '灯火亮起的江边', action: '转身对镜头笑，向江边伸手指路',
      line: '别宅了，来南昌，把江风装进口袋！' }
  ]
})

const simple = (n, extra = {}) => ({
  intent: '来南昌玩，跟我一起冲！', style: '有朝气的城市旅行', seconds: 6 * n, language: 'zh', location: '南昌',
  motion: { version: 2, genre: 'travel', intensity: 'bold' },
  beats: Array.from({ length: n }, () => ({ subject: '南昌街道', cast: false, scene: '清晨街边', action: '车流和笑声向前涌动', line: null })),
  ...extra
})

test('the advanced library is the complete, versioned and machine-readable camera list', () => {
  assert.equal(MOTION_LIBRARY.motions.length, 31)
  assert.deepEqual(MOTION_LIBRARY.motions.map(m => m.motion_id),
    ['A1','A2','A3','A4','A5','A6','A7','A8','B1','B2','B3','B4','B5','B6','B7','B8','B9','B10','B11','B12','B13','B14','B15','B16','D1','D2','D3','D4','D5','D6','D7'])
  assert.equal(COOL_MOTION_IDS.length, 27)
  assert.equal(COOL_MIN_SHARE, 0.3)
  for (const id of ['A1','A2','A3','A8']) assert.equal(MOTION_BY_ID[id].cool, false)
  for (const id of ['A4','A5','A6','A7','B1','B2','B16','D1','D7']) assert.equal(MOTION_BY_ID[id].cool, true)
  for (const m of MOTION_LIBRARY.motions) {
    for (const key of ['motion_id','name','category','trajectory','speed_profile','lens_device','start_end','continuity','control','fallback','qc','tags'])
      assert.ok(m[key] !== undefined, `${m.motion_id} missing ${key}`)
    assert.ok(MOTION_BY_ID[m.fallback], `${m.motion_id} fallback must be a motion id`)
    assert.ok(m.qc.trajectory_error_pct <= 5 && m.qc.subject_lock_error_pct <= 10)
    assert.ok(m.control.prompt && m.control.prompt_en && m.control.prompt_tags.length)
  }
  assert.deepEqual(MOTION_LIBRARY.continuityRules.map(x => x.id), ['E1','E2','E3'])
  assert.ok(MOTION_LIBRARY.overlays.some(x => x.mode === 'restrict') && MOTION_LIBRARY.overlays.some(x => x.mode === 'exclude'))
  for (const bad of [{version:2, shots:{S01:{motion_id:'Z9'}}}, {version:2, shots:{S01:{locked:true}}},
    {version:2, shots:{S01:{motion_id:'B8',mode:'push'}}}, {version:2, extra:true, shots:{}}])
    assert.throws(() => validateAdvancedMotion(bad, 1), /MOTION_INVALID|MOTION_CONFLICT/)
})

test('version 2 auto-selects the best advanced motion per brief and satisfies the 30% cool quota', () => {
  const brief = nanchang()
  const before = structuredClone(brief)
  const result = plan(brief)
  assert.equal(result.ready, true)
  assert.deepEqual(brief, before)
  assert.equal(result.creativeStandard, YOUTH_STANDARD.schema)
  assert.equal(result.youth.pass, true)
  assert.equal(result.motion.schema, 'edit-mini/motion-v2')
  assert.equal(result.motion.policy.minimum, Math.ceil(5 * .3))
  assert.equal(result.motion.policy.satisfied, true)
  assert.ok(result.motion.policy.count >= 2)
  assert.deepEqual(result.motion.policy.countedMotionIds, ['D6','B8','D1'])
  assert.deepEqual(result.shots.map(s => s.motion.motion_id), ['A8','D6','B8','D1','A8'])
  assert.equal(result.shots[1].motion.name, '移轴焦点平面运动')
  assert.equal(result.shots[2].motion.name, '升降横移环境建立')
  assert.equal(result.shots[3].motion.name, 'FPV穿越（倾角耦合）')
  for (const s of result.shots) {
    const m = s.motion
    assert.equal(m.mode, 'custom')
    assert.equal(m.direction, 'unknown')
    assert.ok(m.fields.timeline.includes(m.beats.find(b => b.phase === 'move').instruction))
    assert.ok(m.control.keyframes.length >= 3 && m.trajectory.type && m.speed_profile && m.lens_device)
    assert.ok(m.continuity && m.fallback && m.qc && m.tags.length)
    assert.ok(m.candidates.some(c => c.motion_id === m.motion_id))
    assert.ok(m.rejected.every(c => c.reason))
    assert.equal(m.match ?? m.incoming?.match ?? null, m.incoming?.match ?? null)
  }
  const fields = expand(result.shots[2], brief.style, null, [], brief)
  assert.equal(Object.keys(fields).length, 25)
  assert.match(fields.camera_movement, /B8|升降横移/)
  assert.ok(fields.timeline.includes(result.shots[2].motion.fields.timeline))
  assert.ok(result.shots[0].motion.fields.director_instruction.includes('行动'))
  assert.doesNotThrow(() => assertYouthPlan(result.youth))
  // The preview is still pure and shows the advanced taxonomy for every intensity.
  const preview = compareMotion({ ...brief, motion: { ...brief.motion } })
  assert.ok(preview.variants.every(v => v.shots.every(s => s.motion_id) && v.policy?.satisfied))
})

test('cool quota is measured in shots and enforced even when every shot is authored or constrained', () => {
  for (const n of [1,2,3,4,5,8]) {
    const result = plan(simple(n))
    assert.equal(result.motion.policy.minimum, Math.ceil(n * .3))
    assert.ok(result.motion.policy.count >= Math.ceil(n * .3))
    assert.equal(result.shots.length, n)
    assert.ok(result.shots.every(s => s.motion.cool))
  }
  const locked = simple(5)
  locked.motion.shots = Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['S0' + (i + 1), { motion_id: 'A1', locked: true, view: 'open' }]))
  assert.throws(() => plan(locked), /MOTION_COOL_QUOTA.*need 2\/5/)
})

test('hard visibility, cast, short-shot, focus and speech-safety constraints are not bypassed for quota', () => {
  const singleOrbit = nanchang()
  singleOrbit.motion.shots = { S02: { motion_id: 'B2', view: 'single' } }
  assert.throws(() => plan(singleOrbit), /MOTION_VIEW_MISMATCH S02 B2/)
  const noCast = nanchang()
  noCast.motion.shots = { S02: { motion_id: 'D2' } }
  assert.throws(() => plan(noCast), /MOTION_CONFLICT S02 D2 requires/)
  const shortLots = simple(5, { seconds: 15 })
  shortLots.beats.forEach(b => { b.action = '车流向前涌动' })
  // Shorter shots may be auto-selected only with motions whose minimum is met.
  const short = plan({ ...shortLots, motion: { version: 2, genre: 'travel', intensity: 'calm' } })
  for (const s of short.shots) assert.ok(s.seconds <= 4)
  const dense = simple(5)
  dense.beats = dense.beats.map((b, i) => ({ ...b, cast: true, line: '现在就跟我一起冲进南昌的清晨看烟火和江风',
    scene: i === 0 ? '清晨的街口' : '南昌的街头', subject: '李大鹏' }))
  dense.character = 'host'
  dense.cast = [true,true,true,true,true]
  dense.seconds = 30
  const safe = plan(dense)
  assert.ok(safe.shots.every(s => ['A8','D2'].includes(s.motion.motion_id)))
  assert.ok(safe.motion.policy.count >= 2)
})

test('handcrafted motion_id, focus and view choices remain explicit and invalid input fails closed', () => {
  const brief = nanchang()
  brief.motion.shots = { S02: { motion_id: 'B4', view: 'single', window: [12, 96], opening: '米粉在画面下方', landing: '热气停在罐口' } }
  const selected = plan(brief)
  assert.equal(selected.shots[1].motion.motion_id, 'B4')
  assert.equal(selected.shots[1].motion.origin, 'specified')
  assert.equal(selected.shots[1].motion.locked, false)
  assert.deepEqual(selected.shots[1].motion.beats.find(b => b.phase === 'move').frames, [12, 96])
  assert.match(selected.shots[1].motion.opening, /米粉/)
  const locked = structuredClone(brief)
  locked.motion.shots.S02.locked = true
  assert.equal(plan(locked).shots[1].motion.locked, true)
  const authored = structuredClone(brief)
  authored.beats[1].camera = '轻推近'
  assert.throws(() => plan(authored), /MOTION_CONFLICT S02 version 2 selects by motion_id/)
  for (const bad of [{motion_id:'B2',view:'single'},{motion_id:'D2'}]) {
    const b = structuredClone(brief); b.motion.shots = { S02: bad }
    assert.throws(() => plan(b), /MOTION_/)
  }
})

test('youth positioning is a working gate and not a slogan: scoring, writing prompt and review are wired', async () => {
  const solid = plan(nanchang())
  assert.equal(solid.youth.schema, 'edit-mini/youth-assessment-v1')
  assert.ok(solid.youth.score >= 70)
  assert.deepEqual(solid.youth.issues, [])
  assert.match(solid.shots[1].motion.fields.director_instruction, /细节|发现|靠近/)
  const flat = structuredClone(nanchang())
  flat.intent = '谱写南昌宣传新篇章，赋能城市形象建设'
  flat.beats[0].line = '我们着力推动高质量发展，赋能城市形象建设。'
  flat.beats.forEach((b, i) => { b.purpose = '彰显担当，谱写新篇章'; b.action = '画面缓慢展示城市风貌' })
  const scored = plan(flat)
  assert.equal(scored.youth.pass, false)
  assert.ok(scored.youth.dimensions.officialese.length > 0)
  assert.throws(() => assertYouthPlan(scored.youth), /YOUTH_STANDARD/)
  const { beats: _beats, ...request } = nanchang()
  const prompt = await write({ ...request, facts: [] })
  assert.match(prompt, /高级运镜 v2/)
  assert.match(prompt, /至少 30%/)
  assert.match(prompt, /制作适合年轻人喜欢内容的系统/)
  const review = { standard: YOUTH_STANDARD.schema, pass: true, reason: '具体动作有朝气，台词像同行邀请', evidence: '转身往前带路' }
  assert.equal(verifyYouthReview(solid, { youth: review }).pass, true)
  for (const bad of [{}, { ...review, pass: false }, { ...review, reason: '' }, { ...review, evidence: '' }])
    assert.throws(() => verifyYouthReview(solid, { youth: bad }), /Youth standard review/)
  assert.equal(validateMotion({version:2}, 0), undefined)
})

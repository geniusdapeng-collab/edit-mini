import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Offline only: mounts the pinned Edit native compiler, uses no network/provider.
async function exercise(mini, assert, fs, path, os) {
  process.umask(0o077)
  globalThis.fetch = async () => assert.fail('unexpected network')
  const { main } = await import(mini + '/service.mjs')
  const { init } = await import(mini + '/init.mjs')
  const { prepare, approve } = await import(mini + '/studio.mjs')
  const { withTaskLock, currentDraft } = await import(mini + '/revisions.mjs')
  const { fingerprint, plan } = await import(mini + '/plan.mjs')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mini-advanced-workflow-')))
  const dir = path.join(root, 'job'), brief = path.join(root, 'brief.json'), authority = path.join(root, 'authority.json')
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
  const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 })
  const fixture = {
    intent: '来南昌玩，跟我一起冲！', style: '清晨有朝气的城市旅行短片', seconds: 24, language: 'zh', location: '南昌',
    motion: { version: 2, genre: 'travel', intensity: 'bold' },
    beats: [
      { subject: '南昌街口', cast: false, scene: '清晨街口', action: '晨光掠过街口，车流和笑声向前涌动', line: '跟我来，一起冲进南昌的早晨！' },
      { subject: '南昌拌粉', cast: false, scene: '街边木桌', action: '筷子挑起油亮的米粉，热气在碗边打转', line: '先嗦一口拌粉，再喝一勺热汤！' },
      { subject: '滕王阁', cast: false, scene: '滕王阁外立面', action: '飞檐翘角在阳光下闪亮，云影移过屋脊', line: '现在登滕王阁，把一城风光尽收眼底！' },
      { subject: '赣江江面', cast: false, scene: '滕王阁上看赣江日落', action: '江面波光铺开，白鹭飞向远方', line: '别宅了，来南昌，把江风装进口袋！' }
    ]
  }
  try {
    save(brief, fixture)
    save(authority, { uid: process.getuid(), projectId: 'offline-advanced-test', intent: fixture.intent,
      authority: '合成离线流程测试，禁止真实生成', capFen: 720 })
    const route = init({ brief, authority, dir })
    assert.equal(route.previewOnly, true)
    const preview = await main('prepare', dir)
    const candidate = read(preview.file)
    const form = read(preview.form)
    assert.equal(preview.digest, fingerprint(candidate))
    assert.equal(candidate.creativeStandard, 'edit-mini/youth-v1')
    assert.equal(candidate.youth.pass, true)
    assert.equal(candidate.motion.schema, 'edit-mini/motion-v2')
    assert.equal(candidate.motion.policy.satisfied, true)
    assert.ok(candidate.motion.policy.count >= 2)
    assert.equal(candidate.motion.advice.schema, 'edit-mini/motion-edit-v2')
    assert.equal(candidate.motion.edit, fingerprint({ ...candidate.motion.advice, shots: candidate.shots.map(s => s.technique) }))
    assert.equal(candidate.motion.advice.motionDigest, candidate.motion.digest)
    assert.equal(candidate.shots.length, 4)
    assert.ok(candidate.shots.every(s => s.motion.motion_id && s.motion.fields.camera_movement.includes('高级运镜')))
    assert.equal(form.youth?.pass, null)
    assert.match(form.youth?.question ?? '', /年轻|行动感|朝气/)
    assert.equal(form.shots.length, 4)
    assert.ok(form.shots.every((s, i) => s.motion?.digest === candidate.motion.digest && s.payloadHash === candidate.shots[i].payloadHash))
    const opinion = structuredClone(form)
    opinion.reviewer = 'synthetic-advanced-offline-test'
    for (const key of ['facts','theme','requirements','continuity','delivery']) opinion[key] = { pass: true, reason: '仅用于离线校验高级流程' }
    for (const [i, row] of opinion.shots.entries()) {
      const fields = candidate.shots[i].fields
      Object.assign(row.motion, { pass: true, evidence: fields.timeline, reason: '已核对自动选型、时间窗和上下切点' })
      row.commonSense = [{ field: 'action', evidence: fields.action, expectation: '动作在真实物理里成立', verdict: 'plausible' }]
      for (const c of row.checks) { c.field = form.questions[c.id].fields[0]; c.evidence = fields[c.field]; c.pass = true }
    }
    opinion.youth = { ...form.youth, pass: true, evidence: fixture.beats[0].action + ' / ' + fixture.beats[0].line,
      reason: '具体动作、短句和同行邀请都有朝气，不是空喊口号' }
    // A missing or stale youth review cannot reach frozen G7.
    const missing = structuredClone(opinion); missing.youth = { ...form.youth }
    await assert.rejects(withTaskLock(dir, async () => { save(preview.review, missing); return approve(await prepare(dir)) }), /Youth standard review/)
    assert.equal(fs.existsSync(path.join(dir, 'g7.json')), false)
    await withTaskLock(dir, async () => { save(preview.review, opinion); return approve(await prepare(dir)) })
    const frozen = read(path.join(dir, 'g7.json'))
    assert.equal(frozen.digest, preview.digest)
    assert.equal(frozen.reviewSha256, fingerprint(opinion))
    assert.equal((await main('status', dir)).stage, 'g7_locked')
    assert.equal(fs.existsSync(path.join(dir, 'authorization-receipt.json')), false)
    // The v1 planner remains untouched and a v2 raw draft does not author a camera.
    const planned = plan(currentDraft(dir).raw)
    assert.ok(planned.shots.every(s => s.motion.motion_id && s.motion.control && s.motion.fallback))
  } finally { fs.rmSync(root, { recursive: true }) }
}

const edit = resolve(process.env.EDIT_ROOT ?? (existsSync('packages/video-studio/src/vendor-compat.ts')
  ? process.cwd() : join(import.meta.dirname, '../edit-pinned')))
test('advanced-motion v2 and youth gate compile through the real native Edit prompt pipeline without dispatch',
  { skip: existsSync(join(edit, 'node_modules/tsx/package.json')) ? false : 'Set EDIT_ROOT to the pinned Edit checkout with dependencies' }, () => {
    const source = 'import assert from "node:assert/strict";import fs from "node:fs";import path from "node:path";import os from "node:os";' +
      'await (' + exercise.toString() + ')(' + JSON.stringify(import.meta.dirname) + ',assert,fs,path,os)'
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], {
      cwd: edit, encoding: 'utf8', timeout: 180000, env: { PATH: process.env.PATH, HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR, TSX_DISABLE_CACHE: '1', HAPPYWAN_WORKSPACE_ID: 'offline-test-only' }
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0, child.stderr)
  })

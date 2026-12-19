import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fingerprint } from './plan.mjs'
import { MOTION_ACCEPTANCE_SCHEMA, motionAcceptanceTemplate, needsMotionAcceptance,
  verifyMotionAcceptance } from './motion-gate.mjs'

const digest = 'a'.repeat(64)
const motionDigest = 'b'.repeat(64)
const candidate = {
  motion: { schema: 'edit-mini/motion-v2', digest: motionDigest,
    policy: { satisfied: true, count: 1, total: 2, minimum: 1 } },
  shots: [
    { shotId: 'S01', motion: { motion_id: 'A8', name: '手持有机晃动', cool: false } },
    { shotId: 'S02', motion: { motion_id: 'B1', name: '长焦压缩动态视差', cool: true } }
  ]
}
const reportBody = {
  schema: 'edit-mini/measurement-v1',
  shots: [{ shotId: 'S01', status: 'UNVERIFIED' }, { shotId: 'S02', status: 'UNVERIFIED' }],
  source: { digest },
  motionDigest,
  visualReview: 'required',
  paidCalls: 0
}
const report = { ...reportBody, reportDigest: fingerprint(reportBody) }

function signed(reportInput = report) {
  const value = motionAcceptanceTemplate(candidate, reportInput, digest)
  value.reviewer = 'offline gate test'
  value.reviewedAt = '2026-12-19T08:00:00.000Z'
  for (const shot of value.shots) {
    shot.pass = true
    shot.evidence = '0.4–2.0秒看到画面运动与主体位移，逐帧核对过实际材质。'
    shot.reason = '实际回放与运镜目标逐段对照，时间窗内运动成立。'
  }
  return value
}

test('advanced v2 is gated and its template names every planned shot and measured status', () => {
  assert.equal(needsMotionAcceptance(candidate), true)
  assert.equal(needsMotionAcceptance({ motion: { version: 1 } }), false)
  const template = motionAcceptanceTemplate(candidate, report, digest)
  assert.equal(template.schema, MOTION_ACCEPTANCE_SCHEMA)
  assert.equal(template.digest, digest)
  assert.equal(template.reportDigest, report.reportDigest)
  assert.deepEqual(template.shots.map(s => [s.shotId, s.motionId, s.cool, s.measurementStatus, s.pass]),
    [['S01', 'A8', false, 'UNVERIFIED', null], ['S02', 'B1', true, 'UNVERIFIED', null]])
})

test('a complete signed acceptance passes and is bound to the exact report', () => {
  const acceptance = signed()
  const out = verifyMotionAcceptance({ candidate, report, acceptance, digest })
  assert.equal(out.accepted, true)
  assert.equal(out.reviewer, 'offline gate test')
  assert.equal(out.reportDigest, report.reportDigest)
  assert.equal(out.acceptanceSha256, fingerprint(acceptance))
  assert.deepEqual(out.shots.map(s => s.measurementStatus), ['UNVERIFIED', 'UNVERIFIED'])
})

test('missing, stale, rejected or incomplete acceptance can never open the gate', () => {
  for (const [label, mutate, pattern] of [
    ['missing', a => null, /ACCEPTANCE_REQUIRED_OR_STALE/],
    ['old digest', a => ({ ...a, digest: 'c'.repeat(64) }), /ACCEPTANCE_REQUIRED_OR_STALE/],
    ['old report', a => ({ ...a, reportDigest: 'd'.repeat(64) }), /ACCEPTANCE_REQUIRED_OR_STALE/],
    ['no reviewer', a => ({ ...a, reviewer: '' }), /REVIEWER_REQUIRED/],
    ['no timestamp', a => ({ ...a, reviewedAt: 'not a date' }), /REVIEWED_AT_REQUIRED/],
    ['one shot missing', a => ({ ...a, shots: a.shots.slice(0, 1) }), /ACCEPTANCE_SCOPE/],
    ['rejected shot', a => { a.shots[1].pass = false; return a }, /ACCEPTANCE_REJECTED S02/],
    ['no pass', a => { a.shots[0].pass = null; return a }, /ACCEPTANCE_REJECTED S01/],
    ['short evidence', a => { a.shots[0].evidence = '看起来对'; return a }, /ACCEPTANCE_EVIDENCE S01/],
    ['untimed evidence', a => { a.shots[0].evidence = '画面里确实有运镜的样子'.repeat(3); return a }, /ACCEPTANCE_EVIDENCE S01/],
    ['no reason', a => { a.shots[0].reason = '可以'; return a }, /ACCEPTANCE_REASON S01/],
    ['wrong status', a => { a.shots[0].measurementStatus = 'CONSISTENT'; return a }, /ACCEPTANCE_SCOPE S01/],
    ['wrong motion', a => { a.shots[1].motionId = 'D6'; return a }, /ACCEPTANCE_SCOPE S02/],
    ['wrong cool flag', a => { a.shots[1].cool = false; return a }, /ACCEPTANCE_SCOPE S02/]
  ]) {
    assert.throws(() => verifyMotionAcceptance({
      candidate, report, acceptance: mutate(signed()), digest
    }), pattern, label)
  }
})

test('a measured DEVIATION is a hard reject even with a signed acceptance', () => {
  const body = { ...reportBody, shots: [
    { shotId: 'S01', status: 'UNVERIFIED' },
    { shotId: 'S02', status: 'DEVIATION' }
  ] }
  const deviationReport = { ...body, reportDigest: fingerprint(body) }
  assert.throws(() => verifyMotionAcceptance({
    candidate, report: deviationReport, acceptance: signed(deviationReport), digest
  }), /MOTION_DEVIATION S02/)
})

test('a changed report body invalidates its digest', () => {
  const forged = { ...report, shots: [
    { shotId: 'S01', status: 'CONSISTENT' }, report.shots[1]
  ] }
  assert.throws(() => verifyMotionAcceptance({
    candidate, report: forged, acceptance: signed(), digest
  }), /MOTION_REPORT_DIGEST/)
})

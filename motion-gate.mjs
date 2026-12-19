// Delivery gate for the advanced-motion cool quota.
//
// `planAdvancedMotion` can prove that enough cool shots were *selected*. It cannot
// prove that the generated clips contain those camera movements. A v2 project must
// therefore pass a post-generation motion measurement and have a named reviewer
// accept every shot before `post.mjs --task` may publish anything.
import { fingerprint, requireThat as check } from './plan.mjs'

export const MOTION_ACCEPTANCE_SCHEMA = 'edit-mini/motion-acceptance-v1'

export function needsMotionAcceptance(candidate) {
  return candidate?.motion?.schema === 'edit-mini/motion-v2'
}

/** Used by motion-report.mjs to expose a fill-in template beside the fresh report. */
export function motionAcceptanceTemplate(candidate, report, digest) {
  check(needsMotionAcceptance(candidate), 'not an advanced-motion v2 project')
  check(report?.reportDigest && Array.isArray(report.shots) &&
    report.shots.length === candidate.shots.length, 'motion report scope mismatch')
  return {
    schema: MOTION_ACCEPTANCE_SCHEMA,
    digest,
    motionDigest: candidate.motion.digest,
    reportDigest: report.reportDigest,
    reviewer: null,
    reviewedAt: null,
    shots: candidate.shots.map((shot, i) => {
      const motion = shot.motion
      return {
        shotId: shot.shotId,
        motionId: motion.motion_id,
        name: motion.name,
        cool: motion.cool === true,
        measurementStatus: report.shots[i].status,
        pass: null,
        evidence: '',
        reason: ''
      }
    })
  }
}

/**
 * Validate a completed post-generation motion review against the fresh measurement.
 * Returns a small receipt body; callers must not call render() unless this succeeds.
 */
export function verifyMotionAcceptance({ candidate, report, acceptance, digest }) {
  check(needsMotionAcceptance(candidate), 'MOTION_ACCEPTANCE_NOT_APPLICABLE')
  check(candidate.motion.policy?.satisfied === true,
    'MOTION_COOL_QUOTA_NOT_SATISFIED')
  check(report && report.source?.digest === digest && report.motionDigest === candidate.motion.digest &&
    Array.isArray(report.shots) && report.shots.length === candidate.shots.length,
    'MOTION_REPORT_SCOPE')
  const { reportDigest, acceptanceTemplate, ...reportBody } = report
  check(typeof reportDigest === 'string' && /^[a-f0-9]{64}$/.test(reportDigest) &&
    fingerprint(reportBody) === reportDigest, 'MOTION_REPORT_DIGEST')

  const bad = report.shots.filter(s => s.status === 'DEVIATION').map(s => s.shotId)
  check(bad.length === 0, 'MOTION_DEVIATION ' + bad.join(','))

  check(acceptance && acceptance.schema === MOTION_ACCEPTANCE_SCHEMA &&
    acceptance.digest === digest && acceptance.motionDigest === candidate.motion.digest &&
    acceptance.reportDigest === reportDigest, 'MOTION_ACCEPTANCE_REQUIRED_OR_STALE')
  check(typeof acceptance.reviewer === 'string' && acceptance.reviewer.trim().length > 0,
    'MOTION_ACCEPTANCE_REVIEWER_REQUIRED')
  check(typeof acceptance.reviewedAt === 'string' && !Number.isNaN(Date.parse(acceptance.reviewedAt)),
    'MOTION_ACCEPTANCE_REVIEWED_AT_REQUIRED')
  check(Array.isArray(acceptance.shots) && acceptance.shots.length === candidate.shots.length,
    'MOTION_ACCEPTANCE_SCOPE')

  for (const [i, shot] of candidate.shots.entries()) {
    const a = acceptance.shots[i]
    const m = shot.motion
    const measured = report.shots[i]
    check(a?.shotId === shot.shotId, 'MOTION_ACCEPTANCE_SHOT ' + shot.shotId)
    check(a.motionId === m.motion_id && a.cool === (m.cool === true) &&
      a.measurementStatus === measured.status, 'MOTION_ACCEPTANCE_SCOPE ' + shot.shotId)
    check(a.pass === true, 'MOTION_ACCEPTANCE_REJECTED ' + shot.shotId)
    check(typeof a.evidence === 'string' && a.evidence.trim().length >= 24 &&
      /\d/.test(a.evidence), 'MOTION_ACCEPTANCE_EVIDENCE ' + shot.shotId)
    check(typeof a.reason === 'string' && a.reason.trim().length >= 12,
      'MOTION_ACCEPTANCE_REASON ' + shot.shotId)
  }

  return {
    schema: 'edit-mini/motion-gate-v1',
    accepted: true,
    reviewer: acceptance.reviewer,
    reviewedAt: acceptance.reviewedAt,
    reportDigest,
    acceptanceSha256: fingerprint(acceptance),
    shots: candidate.shots.map((shot, i) => ({
      shotId: shot.shotId,
      motionId: shot.motion.motion_id,
      cool: shot.motion.cool === true,
      measurementStatus: report.shots[i].status
    }))
  }
}

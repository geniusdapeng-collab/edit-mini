// The system-level editorial standard: make short films that young audiences want to watch.
// It is deliberately not a slang generator. It rewards momentum, direct address, active
// visible action and compact speech, and rejects officialese or cringe trends.
export const YOUTH_STANDARD = Object.freeze({
  schema: 'edit-mini/youth-v1',
  name: '年轻力内容标准',
  positioning: '制作适合年轻人喜欢内容的系统',
  version: 1,
  threshold: 70,
  motto: '朝气、真诚、行动感；不端架子，不堆烂梗，不说教。',
  principles: Object.freeze([
    '开头就要有动静：前五秒出现明确的动作、表情或视觉钩子。',
    '镜头跟着行动走：自动选型优先考虑动势与空间变化，酷炫镜头必须服务内容，至少30%镜头进入高能酷炫层级。',
    '说话像同行：短句、第一人称、直接对观众说；动词优先，少一点背景介绍和完成式总结。',
    '尊重年轻人：不贴标签、不制造焦虑、不拿“年轻人”当流量口号，不复读网络烂梗。',
    '拒绝公文腔与说教：不用“赋能、抓手、闭环、砥砺前行、谱写新篇章”等套话代替具体画面。',
    '留下参与感：结尾给观众一个想出发、想尝一口、想和朋友分享的理由。'
  ]),
  reviewQuestion: '这是否是一条年轻人愿意看完、愿意转给朋友的片子？请指出具体镜头或台词中的朝气、行动感、真实感；如果只是换了热词或更吵闹，请说明并退回。',
  writingGuide: '这是一套“制作适合年轻人喜欢内容的系统”。写稿要有朝气与真实的行动感：用短句、第一人称邀请和动词驱动画面，前5秒给出动作或视觉钩子，不说教、不端架子、不堆网络烂梗，不用公文套话。让“跟我来/现在就出发/尝一口/别急着走”这类同行感来自具体动作和场景，而不是空喊口号。'
})

const officialese = /赋能|抓手|闭环|打通|沉淀|对齐颗粒度|砥砺前行|赓续|擘画|奋力谱写|谱写.{0,8}篇章|奏响.{0,8}乐章|彰显.{0,8}担当|贡献.{0,8}力量|推进高质量|着力打造|焕发.{0,6}活力|凝聚.{0,6}力量|新时代.{0,8}篇章/g
const energy = /冲|闯|跑|跳|蹦|飞|燃|嗨|笑|玩|逛|尝|喝|嗦|吃|打卡|解锁|出发|起飞|追|发现|惊喜|转身|抬|举|挑|搅|冒|滚|闪|亮|风|云|光|人潮|欢呼|举杯|碰|跳上|踏上|醒来|启程|现在|别宅|跟我|一起|尽情|自由|快/iu
const direct = /我|你|咱|大家|带你|跟我|一起|来.{0,4}(?:吧|玩|吃|看|走)/u

function phrases(pattern, text) {
  return [...new Set((text.match(pattern) ?? []).map(x => String(x)))]
}

export function evaluateYouth(brief, shots, motion) {
  const total = shots.length
  const cool = motion?.policy?.count ?? shots.filter(s => s.motion?.cool).length
  const coolShare = total ? cool / total : 0
  const motionIds = shots.map(s => s.motion?.motion_id).filter(Boolean)
  const distinct = new Set(motionIds).size
  const seconds = shots.reduce((sum, s) => sum + s.seconds, 0)
  const averageSeconds = total ? seconds / total : 0
  const spoken = shots.map(s => s.card?.line).filter(Boolean)
  const display = shots.map(s => [s.card?.action, s.card?.line, s.card?.purpose].filter(Boolean).join(' '))
  const energeticCount = display.filter(x => energy.test(x)).length
  const energeticShare = total ? energeticCount / total : 0
  const directAddress = direct.test([brief.intent,brief.style,...spoken,...display].join(' '))
  const longestLine = spoken.length ? Math.max(...spoken.map(x => [...x.replace(/[\p{P}\s]/gu,'')].length)) : 0
  const averageLine = spoken.length ? spoken.reduce((sum, x) => sum + [...x.replace(/[\p{P}\s]/gu,'')].length, 0) / spoken.length : 0
  const cliches = phrases(officialese, [brief.intent, brief.style, ...shots.flatMap(s => [s.card?.line ?? '', s.card?.action ?? '', s.card?.purpose ?? '']), ...shots.flatMap(s => s.motion ? Object.values(s.motion.fields ?? {}) : [])].join(' '))
  const hook = Boolean(shots[0]?.motion?.cool) || energy.test([shots[0]?.card?.action, shots[0]?.card?.line].filter(Boolean).join(' '))

  let score = 40
  score += Math.round(coolShare * 30)
  score += Math.round(Math.min(distinct / 3, 1) * 10)
  score += averageSeconds <= 8 ? 10 : averageSeconds <= 12 ? 5 : 0
  score += Math.round(energeticShare * 15)
  score += directAddress ? 5 : 0
  score += spoken.length && longestLine <= 32 ? 5 : 0
  score += hook ? 5 : 0
  score -= cliches.length * 20
  score = Math.max(0, Math.min(100, score))

  const issues = []
  if (coolShare < .3) issues.push('酷炫运镜不足30%：让自动选型接管可自由规划的镜头，或解锁已锁定镜头。')
  if (distinct < 2) issues.push('镜头运动过于单一：增加至少一种不同的摄影机路径。')
  if (averageSeconds > 8) issues.push('平均镜长偏慢：用更短的动作节拍提高开场和转场速度。')
  if (energeticShare < .5) issues.push('动作和台词缺少可见的动词与现场能量：写具体动作、表情或声音，不要只写气氛。')
  if (!directAddress) issues.push('缺少对观众的邀请感：用“我/你/咱们/跟我/带你”把观众拉进现场。')
  if (spoken.length && longestLine > 32) issues.push('有口播过长：把长句拆成短句，一句只推进一步。')
  if (!hook) issues.push('开场钩子不够明确：前五秒给出动作、变化或有记忆点的近景。')
  if (cliches.length) issues.push('发现公文腔/空口号：' + cliches.join('、') + '。改成具体画面或删掉。')
  const pass = score >= YOUTH_STANDARD.threshold && cliches.length === 0
  if (!pass && !issues.length) issues.push('年轻力综合得分未到门槛，请提升动作和节奏的具体性。')

  return {
    schema: 'edit-mini/youth-assessment-v1',
    standard: YOUTH_STANDARD.schema,
    pass,
    score,
    band: score >= 85 ? '朝气充沛' : score >= YOUTH_STANDARD.threshold ? '有活力' : '需要加劲',
    threshold: YOUTH_STANDARD.threshold,
    dimensions: {
      coolQuota: { value: Number(coolShare.toFixed(3)), target: .3, pass: coolShare >= .3 },
      motionVariety: { distinct, pass: distinct >= 2 },
      pace: { averageShotSeconds: Number(averageSeconds.toFixed(2)), pass: averageSeconds <= 8 },
      activeLanguage: { share: Number(energeticShare.toFixed(3)), matches: energeticCount, pass: energeticShare >= .5 },
      directAddress,
      compactSpeech: { lines: spoken.length, longestCleanChars: longestLine, averageCleanChars: Number(averageLine.toFixed(1)), pass: !spoken.length || longestLine <= 32 },
      hook,
      officialese: cliches
    },
    issues,
    decision: pass ? '青春表达通过；仍需审阅人核对真实感、尊重与具体语境。' : '未过年轻力标准：在 prepare/终审前按 issues 改稿。'
  }
}

export function assertYouthPlan(youth) {
  if (!youth?.pass) throw Error('YOUTH_STANDARD ' + (youth?.issues?.join('；') || '年轻力评审未通过'))
  return youth
}

export function verifyYouthReview(candidate, approval) {
  const v = approval?.youth
  const ok = candidate?.creativeStandard === YOUTH_STANDARD.schema && candidate?.youth?.pass === true &&
    v && v.standard === YOUTH_STANDARD.schema && v.pass === true &&
    typeof v.reason === 'string' && v.reason.trim().length >= 6 &&
    typeof v.evidence === 'string' && v.evidence.trim().length >= 4
  if (!ok) throw Error('Youth standard review missing, stale or rejected')
  return v
}

export function youthWritingGuide() {
  return YOUTH_STANDARD.writingGuide
}

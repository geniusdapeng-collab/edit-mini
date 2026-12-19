// No project access, model, provider, or persistent output. Compare the same authored draft.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { plan, requireThat as check } from './plan.mjs'
import { decode } from './write.mjs'

export function compareMotion(brief) {
  const original=plan(brief)
  check(original.ready,'Correct invalid cards with plan.mjs before comparing')
  const variants=['calm','balanced','bold'].map(intensity=>{
    const {motion,shots}=plan({...brief,motion:{...brief.motion,intensity}})
    return {intensity,digest:motion.digest,cost:motion.cost,
      ...(motion.policy?{policy:motion.policy}:{}),
      shots:shots.map(({id,seconds,motion:m})=>({
        id,seconds,mode:m.mode,direction:m.direction,peak:m.peak,locked:m.locked,
        ...(m.motion_id?{motion_id:m.motion_id,name:m.name,cool:m.cool}:{}),
        camera:m.fields.camera_movement,focus:m.fields.depth_of_field,timeline:m.fields.timeline,
        incoming:m.incoming,risks:m.risks,sources:m.sources,reason:m.reason,fallback:m.fallback
      }))}
  })
  return {schema:'edit-mini/motion-preview-v1',seconds:brief.seconds,
    current:original.motion?.intensity??'legacy',variants,paidCalls:0}
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    check(process.argv.length===3,'Usage: node motion-preview.mjs DRAFT.json')
    const file=process.argv[2]
    console.log(JSON.stringify(compareMotion(decode(readFileSync(file==='-'?0:file,'utf8'))),null,2))
  } catch(error) {
    console.error(error instanceof SyntaxError?'Invalid JSON':error.message)
    process.exitCode=1
  }
}

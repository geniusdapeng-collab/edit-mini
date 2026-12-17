// Run from the pinned Edit checkout with its tsx loader. No credentials or requests.
import assert from 'node:assert/strict'
import { plan, normalize, expand, fields, required } from '../plan.mjs'
import { readFileSync } from 'node:fs'
import { load, verifyCheckout, video } from '../studio.mjs'
import { write } from '../write.mjs'
verifyCheckout()
const { compilePromptShot } = await load('packages/video-studio/src/prompt-compiler')
const { getModel } = await video('gen/catalog')
const { compileProviderRequest, verifiedProviderPrompt } = await video('gen/compiled-request')
const { verifyHappyWanMedia } = await video('gen/happywan-reference')
const model = getModel('happywan')
const conf = {
  delivery:{aspectRatio:'9:16',resolution:'480p',fps:24,format:'mp4',generateAudio:true},titleCard:false,
  model:{modelId:model.id,provider:model.provider,providerModel:model.providerModel,version:'offline',
    modes:model.modes,...model.limits,cameraFixedSupported:false}
}
const brief = JSON.parse(readFileSync(new URL('../example.json',import.meta.url)))
const input={seconds:brief.seconds,style:brief.style,intent:'记录一次清晨泡茶',facts:[]}
const optional=fields.filter(k=>!required.includes(k))
const report={variants:0,compiledShots:0,verifiedBodies:0,mandatoryDeletions:0,isolatedRepairs:0}
const baseline=await write(input,{response:brief.beats})
for(let mask=0;mask<2**optional.length;mask++) {
  const response=brief.beats.map(s=>Object.fromEntries(Object.entries(normalize(s)).filter(([k])=>
    required.includes(k) || (mask&(1<<optional.indexOf(k))))))
  const result=plan(await write(input,{response}))
  assert.equal(result.seconds,input.seconds)
  report.variants++
  for(const shot of result.shots) {
    const values=expand(shot,input.style)
    const {prompt,hardErrors,contract}=compilePromptShot({
      shotId:shot.id,sceneType:'content',duration:shot.seconds,fields:values,portraits:values.portraits
    },conf)
    assert.deepEqual(hardErrors,[])
    assert.equal(contract.fieldCount,25)
    report.compiledShots++
    const wire=compileProviderRequest(model.provider,{
      refId:shot.id,estimatedUnits:shot.seconds,prompt,params:{
        providerModel:model.providerModel,durationSec:shot.seconds,resolution:'480p',aspectRatio:'9:16',
        generateAudio:true,outputFormat:'mp4',referenceImageUrls:[],negativePrompt:values.negative
      }
    },{workspaceId:'offline'})
    const text=verifiedProviderPrompt(wire,wire.payloadHash,prompt)
    assert.ok(text.includes(shot.card.action))
    verifyHappyWanMedia(JSON.parse(wire.bodyJson),[])
    report.verifiedBodies++
  }
}
for(const k of required) {
  const response=structuredClone(brief.beats)
  const value=response[1][k]
  delete response[1][k]
  await assert.rejects(write(input,{response}),new RegExp('S02.*'+k))
  report.mandatoryDeletions++
  assert.equal(plan({...brief,beats:response}).shots[0].key,plan(brief).shots[0].key)
  const repaired=await write(input,{response,fix:{S02:{[k]:value}}})
  assert.deepEqual(repaired,baseline)
  report.isolatedRepairs++
}
console.log(JSON.stringify({scope:'Local compilation and request identity only. No model call, approval or paid request.',...report},null,2))

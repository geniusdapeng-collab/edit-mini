// Run in the Edit checkout under the original tsx loader. No services or API keys.
// Synthetic fixtures exercise only in-memory reviewer error handling, never production decisions.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
const gate=await import(pathToFileURL(resolve('apps/server/src/video/prompt-quality-gate.ts')));
const fields = {
  director_instruction:'记录蓝边碗里的汤花。',
  constraint:'9:16画幅，480p分辨率，24fps，MP4格式',
  baseline:'写实，食物纹理可见。',
  scene:'木桌上的汤碗，石墙背景。',
  lighting:'窗光从左侧照向碗沿。',
  camera_movement:'缓慢推进，保持碗沿在画内。',
  character:'无人物出场，热汤位于画面中央。',
  action:'热汤注入碗中，葱花随水流轻动。',
  portraits:'NONE',
  dialogue:'无台词',
  negative:'禁止字幕、水印、镜外配乐。',
  consistency:'保持蓝色碗沿和木桌位置。',
  composition:'碗在画面下半部，蒸汽自然上升。',
  color_palette:'清淡乳白，深褐色背景。',
  depth_of_field:'浅景深，焦点在碗沿。',
  timeline:'0–3秒汤水注入，3–5秒停稳。',
  mood:'平和舒缓',
  bright_constraint:'白瓷细节清晰。',
  character_constraint:'禁止人物入镜。',
  costume:'无角色出场，不适用',
  props:'蓝边碗，葱花，热汤。',
  pacing:'从快到慢。',
  audio:'仅留注水声。',
  makeup:'无角色出场，不适用',
  transition:'直接硬切。'
};
const compile = {
  delivery:{aspectRatio:'9:16',resolution:'480p',fps:24,format:'mp4',generateAudio:true},
  model:{modelId:'happywan',provider:'happywan',providerModel:'happywan',version:'offline-test',modes:['t2v','r2v'],durationSec:{min:2,max:45},aspectRatios:['9:16'],resolutions:['480p'],maxReferenceImages:50,maxPromptChars:3000,cameraFixedSupported:false}
};
const entry = shotId=>({source:{shotId,sceneType:'content',duration:5,fields:structuredClone(fields)},compile});
const A=entry('A'), B=entry('B');
const missing=entry('A');
delete missing.source.fields.makeup;
const fixture = (id, bad = false) => ({
  shotId:id,
  commonSense:[{field:'action',evidence:'热汤注入碗中',expectation:'水流会推动表面漂浮的葱花',verdict:'plausible'}],
  checks:gate.SEMANTIC_QUALITY_CHECK_IDS.map(code=>{
    const field=gate.SEMANTIC_QUALITY_QUESTION[code].fields[0];
    const check={id:code,field,pass:true,evidence:fields[field]};
    if (bad && code==='SQ4_LIGHT_COLOR') return {...check,pass:false,failureCode:'SYNTHETIC_BAD_LIGHT',repair:'消除模拟的主光歧义。'};
    return check;
  })
});
const trial = async (shots, mock) => {
  const calls = [];
  const reviewer = mock && {
    model:'offline-error-fixture',
    async review({contract,attempt}) {
      calls.push(['review',contract.shotId,attempt]);
      return mock(contract.shotId,attempt);
    },
    async repair({contract}) {
      calls.push(['repair',contract.shotId]);
      return {changes:[{field:'lighting',value:fields.lighting,reason:'模拟原样退回，无实际修改'}]};
    }
  };
  const r=await gate.evaluatePromptPackage({mode:'enforce',projectId:'SYNTHETIC',runId:'OFFLINE',stageRunId:'LOCAL',revision:1,shots,reviewer});
  assert.equal(r.renderEligible,false);
  assert.equal(r.g6Eligible,false);
  return {status:r.status,calls,shotOutcomes:r.shotOutcomes,errors:r.semanticReports.flatMap(report=>report.errors),repairReason:r.repairAttempt?.reason};
};
const results={
  missingOne:await trial([missing,B],id=>fixture(id)),
  missingReviewer:await trial([A]),
  badJson:await trial([A],()=>'{'),
  absentPhysicalEvidence:await trial([A],id=>({...fixture(id),commonSense:[]})),
  emptyRepairOnPass:await trial([A],id=>{const x=fixture(id);x.checks[0].repair='';return x;}),
  unchangedRepair:await trial([A],id=>fixture(id,true))
};
assert.equal(results.missingOne.status,'rejected');
assert.deepEqual(results.missingOne.calls,[['review','B',1]]);
assert.equal(results.missingOne.shotOutcomes[0].nextAction,'fix_upstream');
assert.equal(results.missingOne.shotOutcomes[1].status,'accepted');
assert.equal(results.badJson.status,'stalled');
assert.equal(results.badJson.calls.length,2);
assert.equal(results.unchangedRepair.repairReason,'REPAIR_HASH_UNCHANGED');
assert.equal(results.absentPhysicalEvidence.errors[0],'SEMANTIC_REVIEW_COMMON_SENSE_MISSING');
assert.ok(results.emptyRepairOnPass.errors.some(code=>code.startsWith('SEMANTIC_REVIEW_PASS_HAS_FAILURE')));
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
console.log(JSON.stringify({sha,scope:'Original evaluatePromptPackage, synthetic errors with local reviewer doubles, no requests or production tickets. Native reviewer retry policy was not exercised.',results},null,2));

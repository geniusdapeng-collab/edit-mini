// Run with node --experimental-transform-types baseline.mjs /path/to/edit [path/to/zod/index.js]
// The only loader adaptation is Node's TS source resolution. No implementation is replaced.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {existsSync, readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {resolve,relative} from 'node:path';
const root = resolve(process.argv[2] || '../edit');
const src = resolve(root,'packages/video-studio/src');
const zod = resolve(process.argv[3] || resolve(root,'packages/video-studio/node_modules/zod/index.js'));
if (!existsSync(zod)) throw new Error('Missing Edit dependency zod');
const sha = execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const loaded = new Set();
registerHooks({resolve(spec,context,next) {
  if (spec.startsWith('./') && spec.endsWith('.js') && context.parentURL) {
    const url = new URL(spec.replace(/\.js$/,'.ts'),context.parentURL);
    if (existsSync(url)) return next(url.href,context);
  }
  if (spec === 'zod') return next(pathToFileURL(zod).href,context);
  return next(spec,context);
},load(url,context,next) {
  if (url.startsWith(pathToFileURL(root+'/').href) && !url.includes('/node_modules/')) loaded.add(relative(root,decodeURIComponent(new URL(url).pathname)));
  return next(url,context);
}});
const {compilePromptShot} = await import(pathToFileURL(resolve(src,'prompt-compiler.ts')));
const {promptFieldPolicy, SHOT_FIELD_SCHEMA_V2, validatePromptContract} = await import(pathToFileURL(resolve(src,'prompt-contract.ts')));
const fields = {
  director_instruction:'写实食物特写，第一次翻滚后把焦点移向碗边。',
  constraint:'9:16画幅，480p分辨率，24fps，MP4格式',
  baseline:'自然纹理，曝光稳定',
  scene:'木桌上放着一只蓝边白瓷汤碗，深褐色石墙作为背景。',
  lighting:'左侧窗光透过蒸汽，瓷碗内壁柔和反光。',
  camera_movement:'缓慢前推，最后一秒停稳。',
  character:'无人物出场，画面主体是白瓷碗和热汤。',
  action:'汤汁从画面上沿注入碗中，葱花在水面起伏。',
  portraits:'NONE',
  dialogue:'无台词',
  negative:'禁止水印、字幕、画面文字和镜外配乐。',
  consistency:'白瓷碗的蓝边形状与桌面木纹不变。',
  composition:'碗口略低于画面中线，蒸汽向上升起。',
  color_palette:'乳白汤色，蓝色碗沿，深褐石墙。',
  depth_of_field:'浅景深，焦点从汤面移至碗边。',
  timeline:'0–2秒汤水注入，2–5秒汤面微晃后趋稳。',
  mood:'安静温暖',
  bright_constraint:'汤面亮部有细节，背景有层次。',
  character_constraint:'禁止人物入镜。',
  costume:'无角色出场，不适用',
  props:'蓝边白瓷碗，葱花，热汤。',
  pacing:'先快后慢，结尾停稳。',
  audio:'仅保留汤水声和瓷碗轻响。',
  makeup:'无角色出场，不适用',
  transition:'在蒸汽上升时硬切。'
};
const base = {shotId:'SC01',sceneType:'content',duration:5,fields};
const opts = {
  delivery:{aspectRatio:'9:16',resolution:'480p',fps:24,format:'mp4',generateAudio:true},
  model:{modelId:'happywan',provider:'happywan',providerModel:'happywan',version:'offline-test',modes:['t2v','r2v'],durationSec:{min:2,max:45},aspectRatios:['9:16'],resolutions:['480p'],maxReferenceImages:50,maxPromptChars:3000,cameraFixedSupported:false}
};
const policy = promptFieldPolicy(SHOT_FIELD_SCHEMA_V2,false).fields;
assert.deepEqual(Object.keys(fields),policy.map(def=>def.key));
const run = (shot,options=opts) => {
  const r = compilePromptShot(shot,options);
  return {
    passed:r.hardErrors.length===0,
    errors:r.hardErrors.map(({code,field})=>[code,field]),
    fieldCount:r.contract.fieldCount,
    bindings:r.contract.bindings.length,
    containsUndefined:r.prompt.includes('undefined'),
    characters:r.prompt.length
  };
};
const baseline = run(base);
assert.ok(baseline.passed);
const mutations = [];
for (const {key,tier} of policy) {
  for (const change of ['removed','space','emptyArray','object','alias']) {
    const clean=structuredClone(base);
    if (change==='removed') delete clean.fields[key];
    if (change==='space') clean.fields[key]=' ';
    if (change==='emptyArray') clean.fields[key]=[];
    if (change==='object') clean.fields[key]={string:fields[key]};
    if (change==='alias') {
      const camel=key.replace(/_([a-z])/g,(_,c)=>c.toUpperCase());
      if (camel===key) continue;
      clean.fields[camel]=clean.fields[key]; delete clean.fields[key];
    }
    mutations.push({key,tier,change,...run(clean)});
  }
}
const summary=Object.fromEntries([...new Set(mutations.map(m=>m.change))].map(change=>{
  const list=mutations.filter(m=>m.change===change);
  return [change,{trials:list.length,blocked:list.filter(m=>!m.passed).length,passed:list.filter(m=>m.passed).map(m=>m.key)}];
}));
assert.deepEqual(summary.removed.passed,['portraits']);
const withFields = (delta) => ({...base,fields:{...fields,...delta}});
const cases = {
  p0Only:run({...base,fields:Object.fromEntries(Object.entries(fields).slice(0,12))}),
  noDialogueWithPositiveAudio:run(withFields({audio:'人声对话清晰可辨，环境低噪。'})),
  durationOverflow:run(withFields({timeline:'0–6秒汤水注入。'})),
  wrongRatio:run(withFields({constraint:'16:9画幅，480p分辨率，24fps，MP4格式'})),
  resolutionDrift:run(withFields({constraint:'9:16画幅，1080p分辨率，24fps，MP4格式'})),
  legacyTemplate:run(withFields({constraint:'9:16画幅，8K分辨率，24fps，MP4格式'})),
  aliasAndCanonical:run(withFields({cameraMovement:fields.camera_movement})),
  dialogueWithNoAudio:run(withFields({dialogue:'小火慢慢炖。'}),{...opts,delivery:{...opts.delivery,generateAudio:false}}),
  portraitWithoutBytes:run(withFields({character:'厨师面向镜头',portraits:['portrait-set://chef/v1/front']})),
  opening:run({...base,sceneType:'opening'}),
  openingWithoutTitleCard:run({...base,sceneType:'opening'},{...opts,titleCard:false}),
  textPlaceholder:run(withFields({makeup:'待生成'})),
  staleTopLevelAlias:run({...withFields({action:''}),action:'改成另一碗汤'})
};
assert.equal(cases.p0Only.errors.length,13);
assert.equal(cases.opening.errors.length,5);
assert.equal(cases.openingWithoutTitleCard.passed,true);
assert.equal(cases.wrongRatio.passed,false);
assert.equal(cases.durationOverflow.passed,false);
assert.equal(cases.portraitWithoutBytes.passed,false);
const tampered=compilePromptShot(base,opts).contract;
tampered.prompt+='新增未审台词';
const tamperErrors=validatePromptContract(tampered).errors;
assert.ok(tamperErrors.some(e=>e.code==='HARD_PROMPT_HASH_MISMATCH'));
const sourceHashes=Object.fromEntries([...loaded].sort().map(path=>[path,createHash('sha256').update(readFileSync(resolve(root,path))).digest('hex')]));
console.log(JSON.stringify({scope:'Synthetic single-shot compiler tests, no network, model, gate review, billing or video generation',sha,sourceHashes,baseline,summary,cases,tamperErrors,mutations},null,2));

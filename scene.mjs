// Local operator only. The creative brief never selects an inbox, a grant, a key or a command.
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { userInfo } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { fingerprint, plan, requireThat as check, sha } from './plan.mjs'
import { assertUnlocked, checkBudget, currentDraft, currentEdit, immutable, privateDir, readLocal, withTaskLock } from './revisions.mjs'
import { load, validateRoute, verifyCheckout } from './studio.mjs'
import { Ledger, ledgerPath } from './ledger.mjs'

const present = path => !!lstatSync(path,{throwIfNoEntry:false})
const hex = value => typeof value==='string' && /^[0-9a-f]{64}$/.test(value)
const jsonHash = data => sha(JSON.stringify(data,null,2)+'\n')
const number = n => String(n).padStart(8,'0')
const studio = name => load('packages/video-studio/src/scene-'+name)
const folder = (dir,create) => {
  if(create && !present(dir)) mkdirSync(dir,{mode:0o700})
  privateDir(dir)
  return dir
}

function task(dir) {
  const {raw,editRevision}=currentDraft(dir)
  check(editRevision===currentEdit && verifyCheckout()===currentEdit,'SCENE_EDIT_REVISION_REQUIRED')
  const owner=readLocal(join(dir,'private/authority.json'))
  const route=readLocal(join(dir,'route.json'))
  const config=validateRoute(route,raw)
  const {uid,projectId}=owner
  check(uid===process.getuid() && typeof projectId==='string' && /^[\w-]{8,120}$/.test(projectId) && owner.intent===raw.intent &&
    typeof owner.authority==='string' && owner.authority.trim() && config.style===raw.style &&
    route.capabilityId==='edit.video.workflow.plan' && route.previewOnly===true && route.delivered===false &&
    route.paidCalls===0,'SCENE_SCOPE_MISMATCH')
  const result=plan(raw)
  check(result.ready && result.budget.quoteFen<=owner.capFen && result.budget.withinDefaultProjectCap,'SCENE_PLAN_INVALID')
  const scope={tenantId:'local-'+uid,workspaceId:'edit-mini-'+uid,projectId}
  const request={...scope,aspectRatio:config.aspectRatio,modelId:config.videoModelId,
    shots:result.shots.map(({id,card,motion})=>({
      shotId:id,scene:[raw.location,raw.scene,card.scene].filter(Boolean).join('。'),
      camera:motion ? [card.camera,motion.fields.timeline,motion.fields.depth_of_field].join('。') : card.camera,
      composition:card.framing,action:card.action,lighting:card.lighting,
      subject:card.subject,props:card.props
    }))}
  return {dir,owner,scope,shots:result.shots,request,requestSha256:jsonHash(request)}
}

const base = dir => join(dir,'private/scenes')
const history = dir => join(dir,'private/scene-requests')
const roundRoot = (dir,n) => n===1 ? base(dir) : join(base(dir),'round-'+number(n))

// A marker outside the inbox makes loss of the selected archive a hard failure.
function rounds(dir) {
  const path=history(dir)
  if(!present(path)) {
    check(!present(base(dir)),'SCENE_HISTORY_MISSING')
    return []
  }
  privateDir(path)
  let prior=null
  const items=readdirSync(path).filter(n=>n.endsWith('.json')).sort().map((file,i)=>{
    const item=readLocal(join(path,file))
    check(file===number(i+1)+'.json' && item.round===i+1 && hex(item.requestSha256) &&
      item.previous===prior && hex(item.inputSha256),'SCENE_HISTORY_INVALID')
    prior=fingerprint(item)
    return item
  })
  if(present(base(dir))) {
    privateDir(base(dir))
    check(items.length && !readdirSync(base(dir)).some(name=>/^round-\d+$/.test(name) &&
      Number(name.slice(6))>items.length),'SCENE_HISTORY_MISSING')
  }
  return items
}

function selected(ctx,items,which) {
  const current=which===undefined ? items.at(-1) : items[Number(which)-1]
  check(current && current.inputSha256===fingerprint(readLocal(join(ctx.dir,'private/input-pin.json'))) &&
    (which!==undefined || current.requestSha256===ctx.requestSha256),'SCENE_REQUEST_CHANGED')
  check(present(roundRoot(ctx.dir,current.round)),'SCENE_HISTORY_MISSING')
  privateDir(base(ctx.dir))
  const root=folder(roundRoot(ctx.dir,current.round),false)
  const file=join(root,'request.json')
  check(jsonHash(readLocal(file))===current.requestSha256 &&
    sha(readFileSync(file))===current.requestSha256,'SCENE_REQUEST_CHANGED')
  return {...current,root}
}

async function pinFor(ctx,round) {
  check(present(join(round.root,'approved.json')),'SCENE_APPROVAL_REQUIRED')
  const {approvedSceneManifest}=await studio('handoff')
  const pin=approvedSceneManifest(round.root,ctx.requestSha256)
  const {resolveScenePlan}=await studio('archive')
  const {shots}=resolveScenePlan({...ctx.scope,aspectRatio:'9:16',modelId:'happywan',
    shotIds:ctx.shots.map(s=>s.id),manifest:pin})
  return {pin,shots}
}

// prepare() already holds the task lock. An ordinary text or portrait task creates no scene files.
export async function scenePin(dir,scope,shots) {
  if(!present(history(dir)) && !present(base(dir))) return undefined
  const ctx=task(dir)
  check(isDeepStrictEqual(ctx.scope,scope) && isDeepStrictEqual(ctx.shots,shots),'SCENE_SCOPE_MISMATCH')
  const items=rounds(dir)
  const current=selected(ctx,items)
  await reconcile(ctx,items)
  return (await pinFor(ctx,current)).pin
}

async function reconcile(ctx,items) {
  const ledger=await imageLedger(ctx,items)
  check(!ledger.unmatched.length && !ledger.unpaired.length && !ledger.outstanding.length,'IPE_UNRESOLVED_CHARGE')
  check(ledger.remainingFen>=0 && ledger.holds.length<=100,'IPE_LIMIT')
}

async function initialize(ctx,items,expect) {
  const {dir,request,requestSha256}=ctx
  const previous=items.at(-1)
  const inputSha256=fingerprint(readLocal(join(dir,'private/input-pin.json')))
  if(previous) check(inputSha256===previous.inputSha256,'SCENE_SCOPE_MISMATCH')
  if(expect!==undefined) {
    const current=selected(ctx,items)
    const {approvedSceneManifest}=await studio('handoff')
    // Grants can expire. Reopening requires the original receipt, even when the image is unusable.
    check(approvedSceneManifest(current.root,requestSha256).sha256===expect,'SCENE_APPROVAL_MISMATCH')
  }
  const next=!previous || previous.requestSha256!==requestSha256 || expect!==undefined
  const round=next ? items.length+1 : items.length
  if(next) immutable(join(folder(history(dir),true),number(round)+'.json'),{
    round,requestSha256,inputSha256,previous:previous ? fingerprint(previous) : null,
    ...(expect ? {replaces:expect} : {})
  })
  folder(base(dir),true)
  const root=folder(roundRoot(dir,round),true)
  immutable(join(root,'request.json'),request)
  // A second review of the same request must not invite another imagegen call.
  // Copy only identical job claims. Originals, reviews and grants stay in their original rounds.
  for(const prior of items.filter(r=>r.round!==round && r.requestSha256===requestSha256)) {
    const source=selected(ctx,items,prior.round).root
    for(const name of readdirSync(source)) {
      const id=/^ipe-imagegen-([a-f0-9]{64})\.json$/.exec(name)?.[1]
      if(!id) continue
      const claim=readLocal(join(source,name))
      check(fingerprint(claim)===id && claim.requestSha256===requestSha256,'IPE_CLAIM_CHANGED')
      const file=join(root,name)
      if(!present(file)) immutable(file,claim)
      check(fingerprint(readLocal(file))===id,'IPE_CLAIM_CHANGED')
    }
  }
  const draft=join(root,'inventory.json')
  if(!present(draft)) {
    const {shots,...scope}=request
    immutable(draft,{schemaVersion:'workloom.scene-inventory/v1',scope,revision:1,requestSha256,
      spaces:[],views:[],shots:shots.map(({shotId})=>({shotId,need:'unassigned'}))})
  }
  const {readSceneDraft}=await studio('archive')
  const {privateFile}=await studio('image')
  const shotIds=request.shots.map(s=>s.shotId)
  const inventory={path:draft,sha256:sha(privateFile(root,'inventory.json',4*1024*1024))}
  const parsed=readSceneDraft({...request,shotIds,requestSha256,inventory})
  check(parsed.requestSha256===requestSha256,'SCENE_REQUEST_CHANGED')
  return {initialized:true,round,root,requestSha256,shotIds,inventory:'inventory.json',
    approved:present(join(root,'approved.json')),paidCalls:0}
}

const make=['inventory','demand','provider','model','seed','instruction','ref']
const commands={
  init:[],reopen:['expect'],needs:['inventory'],plan:['inventory'],preview:['inventory'],
  run:[...make,'query','limit','source','proxy','search-only'],reuse:['inventory','demand','view'],
  generate:[...make,'confirm'],complete:['inventory','demand','job','tool-ref','instruction','ref'],
  review:['inventory','demand','candidate'],admit:['inventory','demand','candidate','review'],
  batch:[],status:['round'],ledger:[],recover:[...make,'job','round'],fingerprint:['file'],
  lock:['inventory','expect','handoff'],verify:['revision','sha256','handoff']
}
function optionsFor(command,args) {
  check(Object.hasOwn(commands,command),'SCENE_ARGUMENT_INVALID')
  const options=Object.fromEntries(commands[command].map(name=>[name,{
    type:['handoff','search-only'].includes(name)?'boolean':'string',
    multiple:['ref','source'].includes(name)
  }]))
  const {values,tokens}=parseArgs({options,args,tokens:true})
  for(const {kind,name} of tokens) {
    check(kind==='option' && (options[name].multiple || tokens.filter(t=>t.name===name).length===1),'SCENE_ARGUMENT_INVALID')
  }
  check(Object.values(values).flat().every(Boolean),'SCENE_ARGUMENT_INVALID')
  if(values.round) check(/^[1-9]\d{0,7}$/.test(values.round),'SCENE_ARGUMENT_INVALID')
  if(values.inventory) check(/^inventory(?:-[A-Za-z0-9_-]{1,100})?\.json$/.test(values.inventory),'SCENE_INVENTORY_NAME_INVALID')
  if(values.confirm) check(values.provider==='aliyun' && hex(values.confirm),'IPE_CONFIRMATION_INVALID')
  if(command==='recover') check(values.provider==='aliyun' && hex(values.job),'IPE_RECOVERY_INVALID')
  if(command==='reopen' || command==='lock') check(hex(values.expect),'SCENE_SELECTION_REQUIRED')
  return values
}

function native(command,root,options) {
  const archive=['lock','preview','verify','fingerprint'].includes(command)
  const script=archive ? 'scene-archive' : command==='plan' ? 'scene-supply' : 'scene-ipe'
  const args=['--import','tsx','scripts/tools/'+script+'.mts',command,'--root',root]
  if(archive && command!=='fingerprint') args.push('--project',join(root,'request.json'))
  if(command==='lock') args.push('--handoff')
  for(const [name,value] of Object.entries(options)) {
    if(name==='round' || (name==='handoff' && command==='lock') ||
      (archive && name==='inventory' && value==='inventory.json')) continue
    for(const item of [value].flat()) args.push('--'+name+(item===true ? '' : '='+item))
  }
  const env={PATH:process.env.PATH,TMPDIR:process.env.TMPDIR}
  if(options.provider==='aliyun') {
    env.IPE_ALIYUN_WORKSPACE_ID=process.env.IPE_ALIYUN_WORKSPACE_ID
    if(command==='generate' && options.confirm) env.IPE_ALIYUN_API_KEY=process.env.IPE_ALIYUN_API_KEY
  }
  const child=spawnSync(process.execPath,args,{env,encoding:'utf8',maxBuffer:16*1024*1024,
    timeout:command==='batch'?21_600_000:900_000})
  if(child.error || ![0,2].includes(child.status)) {
    const code=child.stderr?.match(/^((?:SCENE|IPE)_[A-Z0-9_]+(?:[: ]+S\d+)?)[\r\n]*$/m)?.[1]
    throw Error(code ?? 'SCENE_NATIVE_COMMAND_FAILED')
  }
  const result=JSON.parse(child.stdout)
  check(child.status===0 || (['preview','plan'].includes(command) && result.ready===false),'SCENE_NATIVE_COMMAND_FAILED')
  return result
}

// Paid media for a project belongs to one private task directory. Store digests only.
// Both video submission and paid image confirmation bind this before making a claim.
export function assertImageAccount(dir,owner,bind=false) {
  privateDir(dir)
  check(owner.uid===process.getuid() && typeof owner.projectId==='string' &&
    /^[\w-]{8,120}$/.test(owner.projectId),'IPE_ACCOUNT_INVALID')
  const home=userInfo().homedir
  let root=home
  for(const name of ['.workloom','edit-mini','media',sha(owner.projectId)]) {
    root=join(root,name)
    if(!present(root)) {
      if(!bind) return null
      try { mkdirSync(root,{mode:0o700}) }
      catch(error) { if(error.code!=='EEXIST') throw error }
    }
    if(name==='.workloom') {
      const st=lstatSync(root)
      check(st.isDirectory() && st.uid===owner.uid && !(st.mode&0o022) && realpathSync(root)===root,'IPE_ACCOUNT_INVALID')
    } else privateDir(root)
  }
  const file=join(root,'binding.json')
  const expected={schema:'edit-mini/media-v1',directory:sha(dir),authority:fingerprint(owner)}
  if(!present(file)) {
    // A crash between mkdir and publication is recoverable only before any hold exists.
    check(readdirSync(root).every(name=>/^\.pending-[a-f0-9-]{36}$/.test(name)),'IPE_LEDGER_MISMATCH')
    if(!bind) return null
    immutable(file,expected)
  }
  check(present(file) && isDeepStrictEqual(readLocal(file),expected),'IPE_PROJECT_ALREADY_BOUND')
  if(readdirSync(root).some(name=>name.startsWith('hold-'))) {
    check(present(base(dir)) && present(history(dir)),'IPE_LEDGER_MISMATCH')
  }
  return root
}

function checkVideoLedger(projectId) {
  const file=ledgerPath()
  if(!present(file)) return
  const db=new Ledger(file,{readOnly:true})
  try { check(!db.binding(projectId),'IPE_VIDEO_ALREADY_BOUND') }
  finally { db.close() }
}

async function imageLedger(ctx,items) {
  const account=assertImageAccount(ctx.dir,ctx.owner)
  const {generationLedger}=await import(pathToFileURL(resolve('scripts/tools/lib/ipe-generate.mts')))
  const entries=[], outstanding=[]
  let settledFen=0
  for(const {round} of items) {
    const {root}=selected(ctx,items,round)
    const ledger=generationLedger(root)
    entries.push(...ledger.entries.map(e=>({...e,round})))
    outstanding.push(...ledger.outstanding)
    settledFen+=ledger.settledFen
  }
  // A power loss before the native claim still blocks the allowance. Neither a different
  // inbox nor a copy/reset of the native ledger can restore those funds automatically.
  const holds=account ? readdirSync(account).filter(n=>n.startsWith('hold-')).sort().map((name,i)=>{
    const item=readLocal(join(account,name))
    check(name==='hold-'+number(i+1)+'.json' && hex(item.jobId) && hex(item.wireSha256) &&
      hex(item.workspaceSha256) && Number.isSafeInteger(item.round) && item.round>0 &&
      Number.isSafeInteger(item.priceFen) && item.priceFen>0,'IPE_ACCOUNT_HOLD_INVALID')
    return item
  }) : []
  const unpaired=[]
  for(const hold of holds) {
    const entry=entries.find(e=>e.jobId===hold.jobId)
    if(!entry) {
      unpaired.push(hold)
      outstanding.push(hold.jobId)
    } else check(entry.round===hold.round && entry.wireSha256===hold.wireSha256 &&
      entry.priceFen===hold.priceFen,'IPE_LEDGER_MISMATCH')
  }
  const unmatched=entries.filter(e=>!holds.some(h=>h.jobId===e.jobId))
  for(const rows of [entries,holds]) {
    check(new Set(rows.map(e=>e.jobId)).size===rows.length &&
      new Set(rows.map(e=>e.wireSha256)).size===rows.length,'IPE_LEDGER_MISMATCH')
  }
  check(new Set(holds.map(h=>h.workspaceSha256)).size<=1,'IPE_WORKSPACE_CHANGED')
  const totalFen=[...entries,...unpaired].reduce((sum,e)=>sum+e.priceFen,0)
  const imageCapFen=ctx.owner.imageCapFen??0
  return {entries,holds,unpaired,unmatched,outstanding,settledFen,reservedFen:totalFen-settledFen,
    totalFen,imageCapFen,remainingFen:imageCapFen-totalFen}
}

function budgetFor(ctx) {
  for(const key of ['VIDEO_DAILY_CAP_CNY','VIDEO_MONTHLY_CAP_CNY']) {
    check(!process.env[key] || process.env[key]==='0','IPE_SHARED_ACCOUNT_LIMIT_REQUIRED')
  }
  check(ctx.owner.imageCapFen>0,'IPE_BUDGET_DENIED')
  const {capFen,taskCapFen,imageCapFen,otherFen,expiresAt}=checkBudget(ctx.owner)
  check(imageCapFen>0 && Date.parse(expiresAt)>Date.now() && Date.parse(expiresAt)<=Date.now()+86400000,
    'IPE_BUDGET_DENIED')
  return {requestSha256:ctx.requestSha256,taskTotalFen:taskCapFen,otherReservedFen:capFen+otherFen,
    maxFen:imageCapFen,maxImages:100,expiresAt,evidenceId:'mini-'+fingerprint(ctx.owner)}
}

// The quote comes from the exact pinned transport. The aggregate check spans revisions.
export function imageHold(ledger,offer,round) {
  const {jobId,quote,confirmation}=offer
  check(offer.status==='quote' && hex(jobId) && hex(confirmation) && hex(quote?.requestSha256) &&
    hex(quote.workspaceSha256) && Number.isSafeInteger(quote.costFen) && quote.costFen>0,'IPE_QUOTE_INVALID')
  check(!ledger.unmatched.length && !ledger.unpaired.length && !ledger.outstanding.length,'IPE_UNRESOLVED_CHARGE')
  check(ledger.holds.every(h=>h.workspaceSha256===quote.workspaceSha256),'IPE_WORKSPACE_CHANGED')
  check(!ledger.holds.some(h=>h.wireSha256===quote.requestSha256 || h.jobId===jobId),'IPE_DUPLICATE_REQUEST')
  check(ledger.remainingFen>=quote.costFen && ledger.holds.length<100,'IPE_LIMIT')
  return {round,jobId,priceFen:quote.costFen,wireSha256:quote.requestSha256,workspaceSha256:quote.workspaceSha256}
}

async function aliyun(ctx,items,current,command,values) {
  const {dir,owner}=ctx
  const {root,round}=current
  const {confirm,...estimate}=values
  const budget=budgetFor(ctx)
  checkVideoLedger(owner.projectId)
  check(process.env.IPE_ALIYUN_WORKSPACE_ID,'IPE_ALIYUN_WORKSPACE')
  const ledger=await imageLedger(ctx,items)
  const budgetFile=join(root,'ipe-budget.json')
  if(!present(budgetFile)) immutable(budgetFile,budget)
  check(isDeepStrictEqual(readLocal(budgetFile),budget),'IPE_BUDGET_CHANGED')
  const offer=native(command,root,estimate)
  if(offer.status==='review-required' && offer.provider==='aliyun') return offer
  if(command==='run' && offer.status!=='quote') return offer
  const hold=imageHold(ledger,offer,round)
  if(!confirm) return {...offer,remainingFen:ledger.remainingFen,priorImages:ledger.holds.length,
    reservedFen:ledger.reservedFen}
  check(command==='generate' && confirm===offer.confirmation,'IPE_CONFIRMATION_INVALID')
  const {aliyunCredentialsReady}=await import(pathToFileURL(resolve('scripts/tools/lib/ipe-aliyun.mts')))
  check(aliyunCredentialsReady(process.env.IPE_ALIYUN_API_KEY),'IPE_ALIYUN_CREDENTIALS')
  assertUnlocked(dir)
  check(task(dir).requestSha256===current.requestSha256,'SCENE_REQUEST_CHANGED')
  const account=assertImageAccount(dir,owner,true)
  checkVideoLedger(owner.projectId)
  check(isDeepStrictEqual(budgetFor(ctx),budget),'IPE_BUDGET_CHANGED')
  writeFileSync(join(account,'hold-'+number(ledger.holds.length+1)+'.json'),
    JSON.stringify(hold)+'\n',{flag:'wx',mode:0o600,flush:true})
  const result=native('generate',root,values)
  const after=await imageLedger(ctx,items)
  check(result.jobId===hold.jobId && result.status==='review-required' && result.provider==='aliyun' &&
    !after.outstanding.length && !after.unmatched.length && after.totalFen===ledger.totalFen+hold.priceFen,
    'IPE_LEDGER_MISMATCH')
  return result
}

export function verifyMotionViews(shots,preview) {
  check(preview.shots.length===shots.length,'SCENE_SCOPE_MISMATCH')
  for(const [i,row] of preview.shots.entries()) {
    const shot=shots[i]
    check(shot.id===row.shotId,'SCENE_SCOPE_MISMATCH')
    if(shot.motion && (row.status==='selected' || row.need==='required')) {
      check(shot.motion.view==='single','SCENE_MOTION_VIEW_MISMATCH '+shot.id)
    }
  }
}

async function dispatch(command,dir,values) {
  const ctx=task(dir)
  const items=rounds(dir)
  const readOnly=['ledger','status','needs','plan','preview','fingerprint'].includes(command) ||
    (command==='verify' && !values.handoff)
  if(!readOnly) assertUnlocked(dir)
  if(command==='init' || command==='reopen') return initialize(ctx,items,values.expect)
  if(command==='ledger') return imageLedger(ctx,items)
  const current=selected(ctx,items,values.round)
  const {root}=current
  if(command==='verify' && !values.revision && !values.sha256 && !values.handoff) {
    const {pin,shots}=await pinFor(ctx,current)
    return {verified:true,handoff:true,sha256:pin.sha256,shots:shots.map(({shotId,scene})=>({
      shotId,...(scene ? {viewId:scene.viewId,bindingSha256:scene.bindingSha256,sha256:scene.sha256} : {})
    }))}
  }
  if(!readOnly) check(!present(join(root,'approved.json')),'IPE_ALREADY_APPROVED')
  const supplying=ctx.shots[0].motion && ['run','generate','batch'].includes(command)
  if(command==='preview' || command==='lock' || supplying) {
    const {privateFile}=await studio('image')
    const batch=command==='batch' ? JSON.parse(privateFile(root,'ipe-batch.json',4*1024*1024).toString('utf8')) : null
    const inventory=values.inventory??batch?.inventory??'inventory.json'
    check(typeof inventory==='string' && /^inventory(?:-[A-Za-z0-9_-]{1,100})?[.]json$/.test(inventory),
      'SCENE_INVENTORY_NAME_INVALID')
    const draft=JSON.parse(privateFile(root,inventory,4*1024*1024).toString('utf8'))
    check(draft?.requestSha256===ctx.requestSha256,'SCENE_REQUEST_CHANGED')
    if(ctx.shots[0].motion) {
      verifyMotionViews(ctx.shots,draft)
      const preview=native('preview',root,{inventory})
      verifyMotionViews(ctx.shots,preview)
      if(command==='preview') return preview
      if(command==='lock') check(preview.selectionSha256===values.expect,'SCENE_SELECTION_CHANGED')
    }
  }
  if(command==='lock' || (command==='verify' && values.handoff)) await reconcile(ctx,items)
  if(command==='reuse') {
    const {reuseIpeCandidate}=await studio('ipe')
    return {status:'reused',...reuseIpeCandidate({root,inventory:values.inventory,
      demandId:values.demand,viewId:values.view})}
  }
  if(values.provider==='aliyun' && command!=='recover') return aliyun(ctx,items,current,command,values)
  const result=native(command,root,values)
  if(command==='lock' || (command==='verify' && values.handoff)) {
    const {pin}=await pinFor(ctx,current)
    check(result.handoff && result.sha256===pin.sha256,'SCENE_APPROVAL_MISMATCH')
  }
  return result
}

export async function sceneCommand(command,dir,...args) {
  check(typeof dir==='string' && dir.length && !dir.startsWith('-'),'SCENE_TASK_DIRECTORY_REQUIRED')
  dir=resolve(dir)
  const values=optionsFor(command,args)
  return withTaskLock(dir,()=>dispatch(command,dir,values))
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  try {
    const result=await sceneCommand(...process.argv.slice(2))
    console.log(JSON.stringify(result,null,2))
    if(['preview','plan'].includes(process.argv[2]) && !result.ready) process.exitCode=2
  } catch(error) {
    const code=error.message?.match(/^((?:SCENE|IPE)_[A-Z0-9_]+(?:[: ]+S\d+)?)/)?.[1]
    console.error(code ?? (error.message?.startsWith('Task busy')?'SCENE_TASK_BUSY':
      error.message?.startsWith('locked project')?'SCENE_PROJECT_LOCKED':'SCENE_IO_OR_ARGUMENT_INVALID'))
    process.exitCode=1
  }
}

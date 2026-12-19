import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { plan, requireThat as check, sha } from './plan.mjs'
import { envForTools, privateDir, validateRoute, verifyCheckout, verifyFacts } from './studio.mjs'
import { decode } from './write.mjs'
import { checkBudget, currentEdit } from './revisions.mjs'
import { PROJECT_LIMIT } from './budget.mjs'

const own = Object.hasOwn
const exists = file => lstatSync(file,{throwIfNoEntry:false}) !== undefined
const utf8 = bytes => new TextDecoder('utf-8',{fatal:true}).decode(bytes)
const encoded = value => Buffer.from(JSON.stringify(value,null,2)+'\n')
const object = bytes => {
  check(/^[\t\n\r ]*\{/.test(bytes.toString('utf8')),'Expected plain UTF-8 JSON object')
  const value = decode(utf8(bytes))
  check(value && typeof value === 'object' && !Array.isArray(value),'Expected a JSON object')
  return value
}

function input(file, secret=false) {
  const path = resolve(file)
  if (secret) privateDir(dirname(path))
  check(realpathSync(path) === path,'Input path contains a symlink')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const s = fstatSync(fd)
    check(s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= 4194304,'Expected a nonempty regular file up to 4 MiB')
    check(!secret || (s.uid === process.getuid() && !(s.mode & 0o077)),'Expected private file (0600)')
    const bytes = readFileSync(fd)
    check(bytes.length === s.size,'Input changed while reading')
    return bytes
  } finally { closeSync(fd) }
}

function validateOwner(owner, raw, budget) {
  check(owner.uid === process.getuid() && owner.intent === raw.intent &&
    typeof owner.authority === 'string' && owner.authority.trim() &&
    typeof owner.projectId === 'string' && /^[\w-]{8,120}$/.test(owner.projectId),'Owner, intent or project mismatch')
  check(Number.isSafeInteger(owner.capFen) && budget.withinDefaultProjectCap &&
    budget.quoteFen <= owner.capFen && owner.capFen <= PROJECT_LIMIT,'Project budget exceeded')
  // Preview-only fixtures cannot pass service.qualify. Never populate a missing spending grant.
  if (!['taskCapFen','otherFen','expiresAt','imageCapFen'].some(k=>own(owner,k))) return
  const {expiresAt} = checkBudget(owner)
  const ms = Date.parse(expiresAt), now = Date.now()
  check(typeof expiresAt === 'string' && ms > now && ms <= now + 86400000 &&
    [new Date(ms).toISOString(),new Date(ms).toISOString().replace('.000Z','Z')].includes(expiresAt),'Invalid or expired authorization')
}

function evidencePack(raw, directory, files) {
  if (directory === undefined) {
    check(!raw.product && (raw.facts === undefined || (Array.isArray(raw.facts) && !raw.facts.length)),
      'Provide --evidence for a product or factual claims')
    return {sources:[],limits:'仅作虚构叙事或空镜，未提供外部事实依据，禁止新增商品及现实主张。'}
  }
  const root = resolve(directory)
  const facts = object(input(join(root,'facts.json')))
  verifyFacts(root,facts,raw.product)
  check(facts.sources.length || (!raw.product && !raw.facts?.length),'Missing factual sources')
  // Use controlled names. A source named review.json must never install a review.
  const sources = facts.sources.map((source,i) => {
    const data = input(join(root,source.file))
    check(!utf8(data).includes('\0') && sha(data) === source.sha256,'Invalid or changed text evidence')
    const file = 'source-'+(i+1)+extname(source.file)
    files.set(file,data)
    return {...source,file}
  })
  return {...facts,sources}
}

function portraitPin(path, character, intent, owner) {
  const bytes = input(path,true)
  const item = object(bytes)
  const consent = item.realPersonConsent
  check(consent?.tenantId === 'local-'+owner.uid && consent.workspaceId === 'edit-mini-'+owner.uid &&
    consent.taskId === owner.projectId && consent.modelId === 'happywan' && consent.purpose === 'video-reference-only' &&
    item.approvedSelection?.rawIntent === intent && item.characters?.length === 1 &&
    item.characters[0].id === character,'Portrait task, scope, intent or character mismatch')
  const digest = sha(bytes)
  const env = {...envForTools(), HR_PORTRAIT_REUSE_MANIFEST:path,
    HR_REAL_PORTRAIT_TASK_ID:owner.projectId, HR_REAL_PORTRAIT_MANIFEST_SHA256:digest}
  const code = `import {loadPortraitReuseManifest} from './apps/server/src/video/portrait-reuse-acceptance.ts'
    loadPortraitReuseManifest(process.env.HR_PORTRAIT_REUSE_MANIFEST, process.env.HR_REAL_PORTRAIT_MANIFEST_SHA256)`
  const result = spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',code],
    {env,stdio:'ignore',timeout:60000})
  check(result.status === 0,'Edit rejected portrait evidence or its runtime is unavailable')
  return digest
}

function nativePlan(raw, owner, facts, manifest) {
  const editRevision = verifyCheckout()
  if(raw.motion) check(editRevision===currentEdit,'Motion requires the current Edit checkout')
  const brief = {
    duration:raw.seconds, style:raw.style, character:raw.character ?? 'none',
    videoModelId:'happywan', aspectRatio:'9:16', audio:true,
    productionRequirements:{resolution:'480p', frameRate:24, subtitleMode:'burned', nativeAudio:true,
      openWithCover:true, titleCard:false, durationToleranceFrames:1}
  }
  for (const key of ['location','scene','language']) if (own(raw,key)) brief[key]=raw[key]
  if (raw.product) {
    const bytes = input(join('bundles/ai-video/library/products',raw.product,'profile.json'))
    const profile = object(bytes)
    check(sha(bytes) === facts.productSha256 && profile.id === raw.product && profile.displayName,'Product profile mismatch')
    brief.productId = profile.id
    brief.product = profile.displayName
  }
  if (manifest) brief.constraints = {portraitReuseSha256:portraitPin(manifest,brief.character,raw.intent,owner)}
  const capability = 'edit.video.workflow.plan'
  const child = spawnSync(process.execPath,['scripts/edit-agent.mjs','invoke',capability,'--input-file','-'],
    {input:JSON.stringify({intent:raw.intent,brief}),encoding:'utf8',env:envForTools(),timeout:60000})
  if (child.error) throw child.error
  if (child.status !== 0) {
    const code = child.stderr.match(/"code":"([A-Z0-9_]+)"/)?.[1]
    throw Error('Edit workflow.plan failed '+(code ?? 'without a receipt'))
  }
  const route = decode(child.stdout)
  check(route?.capabilityId === capability && route.previewOnly === true && route.delivered === false &&
    route.paidCalls === 0 && route.input?.route === 'auto' && isDeepStrictEqual(validateRoute(route,raw),brief),
    'Unexpected Edit plan receipt')
  return {route,editRevision}
}

export function init({brief, authority, dir, evidence, manifest}) {
  check(brief && authority && dir,'Usage: init.mjs --brief FILE --authority FILE --dir DIR [--evidence DIR] [--manifest FILE]')
  const root = resolve(dir), secrets = join(root,'private')
  check([process.cwd(),import.meta.dirname].every(repo=>root !== repo && !root.startsWith(repo+sep)),
    'Use a task directory outside both checkouts')
  if (exists(root)) privateDir(root)
  else privateDir(dirname(root))
  if (exists(secrets)) privateDir(secrets)
  const rawBytes = input(brief), raw = object(rawBytes)
  check(typeof raw.intent === 'string' && raw.intent.trim(),'Missing original intent')
  check(!own(raw,'product') || (typeof raw.product === 'string' && /^[a-z0-9-]+$/.test(raw.product)), 'Invalid product ID')
  check(!own(raw,'character') || (typeof raw.character === 'string' && /^[\w-]+$/.test(raw.character)),'Invalid character ID')
  check(!own(raw,'approvedLines') || Array.isArray(raw.approvedLines),'Invalid approved lines')
  check(!own(raw,'facts') || [raw.facts].flat().every(s=>typeof s === 'string' && s.trim()),'Invalid facts')
  check(Object.keys(raw).every(k=>['intent','seconds','style','character','product','facts','approvedLines','cast','beats','location','scene','language','motion'].includes(k)),
    'Unsupported Mini brief fields')
  const result = plan(raw)
  check(result.ready && raw.seconds >= 5,'Invalid shots or duration. Check plan.mjs and the Edit five-second minimum.')
  check(!raw.product || raw.approvedLines || raw.facts || result.shots.every(s=>s.card.line===null),'Missing approved product lines')
  const ownerBytes = input(authority,true), owner = object(ownerBytes)
  validateOwner(owner,raw,result.budget)
  const target = join(secrets,'manifest.json')
  if (raw.character && raw.character !== 'none') {
    check(manifest && resolve(manifest) === target,'Use the existing task manifest in DIR/private/manifest.json')
  } else check(manifest === undefined && !exists(target),'Unexpected portrait manifest for text-only input')
  const files = new Map([['private/authority.json',ownerBytes],['brief.json',rawBytes]])
  const facts = evidencePack(raw,evidence,files)
  const {route,editRevision} = nativePlan(raw,owner,facts,manifest ? target : undefined)
  files.set('facts.json',encoded(facts))
  const pinned = Object.fromEntries([...files].map(([file,bytes])=>[file,sha(bytes)]))
  pinned['route.json']=sha(encoded(route))
  files.set('private/input-pin.json',encoded({schema:'edit-mini/input-v1',editRevision,files:pinned}))
  files.set('route.json',encoded(route))
  // Any interrupted initialization can continue only with byte-identical inputs. Publish the route last.
  const initialized = exists(join(root,'route.json'))
  if (initialized && !exists(join(secrets,'input-pin.json'))) throw Error('Legacy project. Resume with its original version.')
  for (const [name,bytes] of files) {
    const file = join(root,name)
    if (initialized || exists(file)) check(input(file,true).equals(bytes),'Existing task input differs: '+name)
  }
  for (const path of [root,secrets]) {
    if (!exists(path)) mkdirSync(path,{mode:0o700})
    privateDir(path)
  }
  for (const [name,bytes] of files) {
    const file = join(root,name)
    if (!exists(file)) writeFileSync(file,bytes,{flag:'wx',mode:0o600,flush:true})
    check(input(file,true).equals(bytes),'Input changed during initialization')
  }
  verifyFacts(root,facts,raw.product)
  return {dir:root,projectId:owner.projectId,seconds:result.seconds,shots:result.shots.length,
    mode:manifest?'R2V':'T2V',previewOnly:true,paidCalls:0}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  try {
    const options = Object.fromEntries(['brief','authority','dir','evidence','manifest'].map(name=>[name,{type:'string'}]))
    console.log(JSON.stringify(init(parseArgs({options}).values)))
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON input' : error.message)
    process.exitCode = 1
  }
}

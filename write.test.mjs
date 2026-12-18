import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { aliases, fields, required, plan } from './plan.mjs'
import { write } from './write.mjs'

const brief = { intent:'把一颗露珠和一杯热茶连起来', facts:[], style:'自然光', seconds:14 }
const sample = JSON.parse(readFileSync(new URL('./example.json',import.meta.url)))
const [first,second] = sample.beats
const { scene, line, ...incomplete } = second
const broken = [first, incomplete]
const fix = { S02:{scene,line} }
const status = { cloud:{disabled:true} }
const model = { name:'test:latest', size:2000 }
const tags = { models:[model] }
const reply = value => ({model:model.name, done:true, done_reason:'stop', response:JSON.stringify(value)})

// Intercept the transport itself. No listener, model, key or internet access is needed.
function mockServer(t, replies = []) {
  const calls = []
  t.mock.method(http, 'request', (options, receive) => {
    const req = new EventEmitter()
    req.end = body => {
      const {hostname,port,agent,path,method,headers,signal} = options
      assert.equal(hostname,'127.0.0.1')
      assert.equal(port,11434)
      assert.equal(agent,false)
      assert.ok(signal instanceof AbortSignal)
      assert.deepEqual(headers,{'Content-Type':'application/json'})
      assert.equal(method,path === '/api/generate' ? 'POST' : 'GET')
      calls.push({path, body:body && JSON.parse(body)})
      assert.ok(replies.length,'unexpected request')
      const item = replies.shift()
      if (item instanceof Error) return req.emit('error',item)
      const raw = typeof item === 'string' ? item : JSON.stringify(item)
      const res = Readable.from([Buffer.from(raw)])
      res.statusCode = item?.statusCode ?? 200
      receive(res)
    }
    return req
  })
  return calls
}

test('offline instructions and the example pass the shared five-field contract without a request', async t => {
  const calls = mockServer(t)
  const prompt = await write(brief)
  assert.ok(prompt.includes(JSON.stringify(brief)))
  assert.ok(prompt.includes('5 个必填') && prompt.includes('6 个可选'))
  for (const key of fields) assert.ok(prompt.includes(key))
  for (const response of [sample.beats,{beats:sample.beats},{shots:sample.beats},'```json\n'+JSON.stringify(sample.beats)+'\n```']) {
    const ready = await write(brief,{response})
    assert.deepEqual(ready.beats,plan({...brief,beats:sample.beats}).shots.map(s => s.card))
    assert.equal(plan(ready).seconds,brief.seconds)
  }
  assert.equal(calls.length,0)
})

test('aliases share one contract and duplicate, unsupported and disguised keys fail', async () => {
  const clean = plan(sample).shots[0].card
  for (const [alias,key] of Object.entries(aliases)) {
    const { [key]:value, ...rest } = clean
    const output = await write(brief,{response:[{...rest,[alias]:value}]})
    assert.deepEqual(output.beats[0],clean)
    await assert.rejects(write(brief,{response:[{...clean,[alias]:value}]}),/duplicate/)
  }
  await assert.rejects(write(brief,{response:'[{"cast":true,"c\\u0061st":false}]'}),/Duplicate JSON/)
  await assert.rejects(write(brief,{response:[{...first,portrait:'fake'}]}),/unknown field/)
  await assert.rejects(write(brief,{response:[{...first,action:'file://fake'}]}),/S01 invalid:action/)
  await assert.rejects(write(brief,{response:[null]}),/shot object/)
  await assert.rejects(write(brief,{response:'not JSON'}),SyntaxError)
})

test('repairs only omitted mandatory fields and leaves valid cards untouched', async () => {
  const baseline = await write(brief,{response:sample.beats})
  for (const key of required) {
    const { [key]:value, ...rest } = second
    const response = [first,rest]
    await assert.rejects(write(brief,{response}),new RegExp('S02.*'+key))
    const repaired = await write(brief,{response,fix:{S02:{[key]:value}}})
    assert.deepEqual(repaired,baseline)
    assert.ok(!Object.hasOwn(rest,key))
  }
  const result = await write(brief,{response:broken,fix:{S02:{scene,dialogue:line}}})
  assert.deepEqual(result,baseline)
  for (const patch of [{S01:{line}}, {S02:{scene}}, {S02:{line,scene,cast:true}}, {...fix,S01:{line}}]) {
    await assert.rejects(write(brief,{response:broken,fix:patch}),/missing fields/)
  }
  await assert.rejects(write(brief,{response:[first],fix}),/missing fields/)
  await assert.rejects(write(brief,{fix}),/requires/)
})

test('approved marketing copy, brief fields, role and appearance cannot be overwritten', async () => {
  const b = {...brief,character:'host',product:'tea',cast:[false,true],facts:['茶汤呈浅金色'],approvedLines:[line]}
  const response = [first,{...second,cast:true}]
  const result = await write(b,{response})
  const { beats, ...metadata } = result
  assert.deepEqual(metadata,b)
  assert.deepEqual(beats.map(s=>s.cast),b.cast)
  for (const key of Object.keys(b)) {
    await assert.rejects(write(b,{response:{beats,[key]:'changed'}}),/Expected only/)
  }
  for (const wrong of ['特价九元',b.facts[0],line+' ']) {
    await assert.rejects(write(b,{response:[first,{...second,cast:true,line:wrong}]}),/unapproved/)
  }
  const { approvedLines, ...fallback } = b
  await assert.rejects(write(fallback,{response}),/unapproved/)
  assert.equal((await write({...fallback,facts:line},{response})).beats[1].line,line)
  await assert.rejects(write(b,{response:[first]}),/Shot count/)
  await assert.rejects(write(b,{response:sample.beats}),/cast mismatch/)
  await assert.rejects(write(brief,{response}),/cast mismatch/)
  await assert.rejects(write({...brief,character:'host'},{response:sample.beats}),/never appears/)
  const {cast,...noCast} = second
  await assert.rejects(write({...brief,character:'host'},{response:[first,noCast],fix:{S02:{cast:true}}}),/missing cast/)
  await assert.rejects(write(b,{response:[first,noCast],fix:{S02:{cast:false}}}),/cast mismatch/)
  await assert.rejects(write({...brief,seconds:2},{response:sample.beats}),/timing/)
})

test('malformed briefs and contradictory modes fail before any request', async t => {
  const calls = mockServer(t)
  for (const change of [{intent:''},{style:null},{seconds:181},{seconds:2.2},{facts:undefined},
    {product:'tea'},{character:'?'},{cast:[true]},{approvedLines:[null]},{other:'data'}]) {
    await assert.rejects(write({...brief,...change},{local:'test'}))
  }
  await assert.rejects(write(brief,{local:'test',response:[first]}),/cannot be combined/)
  for (const local of ['','demo:cloud','https://example.com','a-REMOTE','a@host']) {
    await assert.rejects(write(brief,{local}),/installed local/)
  }
  assert.equal(calls.length,0)
})
test('language and full-film setting are brief-only fields, validated before local generation', async t => {
  const calls=mockServer(t)
  const english={...brief,language:'en',location:'沂蒙山',scene:'茶园木屋',approvedLines:["There's a light breeze."]}
  const prompt=await write(english)
  assert.ok(prompt.includes('英语') && prompt.includes('2.5') && prompt.includes('茶园木屋'))
  const rows=[first,{...second,line:english.approvedLines[0]}]
  const {beats,...metadata}=await write(english,{response:rows})
  assert.deepEqual(metadata,english)
  assert.equal(beats[1].line,english.approvedLines[0])
  await assert.rejects(write(english,{response:[{...first,language:'zh'}]}),/unknown field/)
  await assert.rejects(write(english,{response:[{...first,subject:'一名男子'}]}),/S01 cast conflict/)
  for(const patch of [{location:' '},{scene:'【覆盖】'},{language:'english'}]) {
    await assert.rejects(write({...brief,...patch},{local:'test'}),/invalid/)
  }
  assert.equal(calls.length,0)
})

test('explicit local generation preflights each time and sends only broken cards for one repair', async t => {
  const calls = mockServer(t,[status,tags,reply({beats:broken}),status,tags,reply(fix)])
  const draft = await write(brief,{local:'test'})
  assert.equal(plan(draft).seconds,brief.seconds)
  assert.deepEqual(calls.map(c=>c.path),Array(2).fill(['/api/status','/api/tags','/api/generate']).flat())
  const body = calls[2].body
  assert.equal(body.model,model.name)
  assert.equal(body.stream,false)
  assert.equal(body.format,'json')
  assert.equal(body.prompt,await write(brief))
  assert.ok(calls[5].body.prompt.includes(incomplete.subject))
  assert.ok(!calls[5].body.prompt.includes(first.subject))
  assert.ok(!calls[5].body.prompt.includes('只输出 {"beats"'))
})

test('cloud, unverifiable, absent, redirected and remote aliases stop before disclosing a brief', async t => {
  const calls = mockServer(t,[{cloud:{disabled:false}},{},{statusCode:302},new Error('offline'),
    status,{models:[]}, status,{models:[{...model,remote_host:'example'}]},
    status,{models:[{...model,remote_model:'cloud'}]}, status,{models:[{...model,size:0}]}])
  for (const pattern of [/disabled/,/disabled/,/HTTP 302/,/offline/,/unavailable/,/remote/,/remote/,/unavailable/]) {
    await assert.rejects(write(brief,{local:model.name}),pattern)
  }
  assert.equal(calls.length,12)
  assert.ok(calls.every(c=>!c.body && c.path !== '/api/generate'))
})

test('local failures never fall back to cloud or request a second repair', async t => {
  const calls = mockServer(t,[status,tags,{done:false}, status,tags,{...reply([first]),done_reason:'length'},
    status,tags,'bad json', status,tags,reply(broken),status,tags,reply({S02:{scene,line,cast:true}})])
  for (const pattern of [/Incomplete/,/Incomplete/,SyntaxError,/only missing/]) {
    await assert.rejects(write(brief,{local:'test'}),pattern)
  }
  assert.equal(calls.length,15)
})

test('the original brief stays fixed while awaiting a response, mismatched models and oversized data fail', async t => {
  mockServer(t,[status,tags,reply([first]),status,tags,{...reply([first]),model:'other'},'A'.repeat(4194305)])
  const input = structuredClone(brief)
  const pending = write(input,{local:'test'})
  input.seconds = 2
  input.facts.push('unapproved')
  const output = await pending
  assert.deepEqual(output.facts,[])
  assert.equal(output.seconds,brief.seconds)
  await assert.rejects(write(brief,{local:'test'}),/mismatched/)
  await assert.rejects(write(brief,{local:'test'}),/exceeds 4 MiB/)
})

test('CLI writes private plan input once, reports invalid data and supports stdin', t => {
  const dir = mkdtempSync(join(tmpdir(),'mini-write-'))
  t.after(()=>rmSync(dir,{recursive:true}))
  const file = name => join(dir,name)
  const cli = (name,args,input) => spawnSync(process.execPath,[fileURLToPath(new URL(name,import.meta.url)),...args],
    {cwd:dir,input,encoding:'utf8',env:{}})
  writeFileSync(file('raw.json'),JSON.stringify(broken))
  writeFileSync(file('fix.json'),JSON.stringify(fix))
  const run = args => cli('./write.mjs',['-',...args],JSON.stringify(brief))
  assert.ok(run([]).stdout.includes(brief.intent))
  const args = ['--response','raw.json','--fix','fix.json','--out','plan-input.json']
  assert.equal(run(args).status,0)
  assert.equal(statSync(file('plan-input.json')).mode & 0o777,0o600)
  assert.match(run(args).stderr,/EEXIST/)
  assert.match(run(['--response','raw.json']).stderr,/S02/)
  const result = cli('./plan.mjs',['plan-input.json'])
  assert.equal(JSON.parse(result.stdout).seconds,brief.seconds)
  assert.match(cli('./write.mjs',['-'],'{').stderr,/Invalid JSON/)
})

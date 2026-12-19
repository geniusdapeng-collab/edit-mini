import assert from 'node:assert/strict'
import fs, { chmodSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads'
import { Ledger } from './ledger.mjs'

const digest = 'a'.repeat(64)
const payloadHash = 'b'.repeat(64)
const sha256 = 'c'.repeat(64)
const scope = (project = 'p') => ({
  project, digest, capFen: 1000, otherFen: 0, taskCapFen: 3000,
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
})
const request = (fen = 300, shot = 's', project = 'p') => ({ project, shot, fen, payloadHash })

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mini-ledger-'))
  const file = join(dir, 'private', 'ledger.sqlite')
  const handles = []
  t.after(() => {
    for (const handle of handles) handle.close()
    rmSync(dir, { recursive: true })
  })
  function open() {
    const ledger = new Ledger(file)
    handles.push(ledger)
    return ledger
  }
  return { dir, file, open }
}

// Only age synthetic rows in a disposable test database.
function age(file, sql) {
  const fixture = new DatabaseSync(file)
  try {
    fixture.exec(sql)
  } finally {
    fixture.close()
  }
}

if (!isMainThread) {
  const { file, gate, count, claim } = workerData
  const barrier = new Int32Array(gate)
  const client = new Ledger(file)
  try {
    if (Atomics.add(barrier, 0, 1) + 1 === count) Atomics.notify(barrier, 0)
    while (Atomics.load(barrier, 0) < count) {
      const current = Atomics.load(barrier, 0)
      if (current < count) assert.notEqual(Atomics.wait(barrier, 0, current, 10000), 'timed-out')
    }
    try {
      parentPort.postMessage(client.claim(claim))
    } catch (error) {
      parentPort.postMessage(error.message)
    }
  } finally {
    client.close()
  }
}

async function race(file, claims) {
  const gate = new SharedArrayBuffer(4)
  return Promise.all(claims.map(claim => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { file, claim, gate, count: claims.length } })
    let result
    worker.once('message', message => { result = message })
    worker.once('error', reject)
    worker.once('exit', code => {
      if (code || result === undefined) reject(new Error('Ledger worker exited without a result'))
      else resolve(result)
    })
  })))
}

if (isMainThread) {
  test('one immutable binding, durable deduplication, state transitions and receipt replay', t => {
    const { open, file } = setup(t)
    const first = open()
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(first.get('p', 's'), null)
    assert.throws(() => first.claim(request()), /Unbound/)
    const job = scope()
    first.bind(job)
    first.bind(job)
    for (const change of [{ digest: sha256 }, { otherFen: 1 }, { capFen: 900 }, { taskCapFen: 2000 },
      { expiresAt: new Date(Date.now() + 5000).toISOString() }]) {
      assert.throws(() => first.bind({ ...job, ...change }), /binding conflict/)
    }
    assert.throws(() => first.accept('p', 's', 'id1'), /Missing reservation/)
    assert.equal(first.claim(request()), true)
    assert.equal(first.claim(request()), false)
    assert.deepEqual(first.get('p', 's'), { state: 'reserved', payloadHash, fen: 300 })
    assert.throws(() => first.claim(request(299)), /claim conflict/)
    assert.throws(() => first.claim({ ...request(), payloadHash: digest }), /claim conflict/)
    assert.throws(() => first.settle('p', 's', 300, sha256), /accepted/)
    first.close()
    assert.throws(() => first.get('p', 's'), /closed/)
    const second = open()
    second.bind(job)
    assert.equal(second.claim(request()), false)
    second.accept('p', 's', 'id1')
    second.accept('p', 's', 'id1')
    assert.throws(() => second.accept('p', 's', 'id2'), /conflict/)
    assert.equal(second.claim(request(200, 's2')), true)
    assert.throws(() => second.accept('p', 's2', 'id1'), /UNIQUE/)
    assert.equal(second.get('p', 's2').state, 'reserved')
    for (const fee of [0, -1, 0.5, 301, '10']) assert.throws(() => second.settle('p', 's', fee, sha256))
    assert.throws(() => second.settle('p', 's', 250, 'bad'))
    assert.deepEqual(second.get('p', 's'), { state: 'accepted', taskId: 'id1', payloadHash, fen: 300 })
    second.settle('p', 's', 250, sha256)
    second.close()
    const third = open()
    third.accept('p', 's', 'id1')
    third.settle('p', 's', 250, sha256)
    assert.throws(() => third.settle('p', 's', 251, sha256), /Settlement conflict/)
    assert.throws(() => third.settle('p', 's', 250, digest), /Settlement conflict/)
    assert.equal(third.claim(request()), false)
    assert.throws(() => third.claim(request(250)), /claim conflict/)
    assert.deepEqual(third.get('p', 's'), { state: 'settled', taskId: 'id1', payloadHash, fen: 250, sha256 })
  })

  test('rejects malformed requests and non-integral money, supports exact Unicode keys', t => {
    const ledger = setup(t).open()
    for (const change of [{ digest: 'bad' }, { taskCapFen: 3001 }, { capFen: 2001 }, { capFen: 0 },
      { otherFen: -1 }, { otherFen: 3001 }, { otherFen: 0.3 }, { project: '' },
      { expiresAt: '2026-02-30T00:00:00.000Z' }, { expiresAt: 'tomorrow' },
      { expiresAt: new Date(Date.now() - 100).toISOString() },
      { expiresAt: new Date(Date.now() + 90000000).toISOString() }]) {
      assert.throws(() => ledger.bind({ ...scope(), ...change }))
    }
    ledger.bind(scope())
    for (const fen of [NaN, Infinity, 0, -1, 2001, 300.5, '300', null]) assert.throws(() => ledger.claim(request(fen)))
    for (const shot of ['', ' x', 'a\0b', '\ud800']) assert.throws(() => ledger.claim(request(1, shot)))
    assert.throws(() => ledger.claim({ ...request(), payloadHash: 'not-a-hash' }))
    assert.equal(ledger.claim(request(1, "镜头'一")), true)
    assert.equal(ledger.get('p', "镜头'一").fen, 1)
  })

  test('stricter caps include other task expenses, outstanding quotes and settled amount', t => {
    const ledger = setup(t).open()
    ledger.bind({ ...scope(), capFen: 750 })
    assert.equal(ledger.claim(request(750)), true)
    assert.throws(() => ledger.claim(request(1, 's2')), /Project cap/)
    ledger.accept('p', 's', 'id')
    assert.throws(() => ledger.claim(request(1, 's2')), /Project cap/)
    ledger.settle('p', 's', 740, sha256)
    assert.equal(ledger.claim(request(10, 's2')), true)
    assert.throws(() => ledger.claim(request(1, 's3')), /Project cap/)
    ledger.bind({ ...scope('q'), otherFen: 2100 })
    assert.equal(ledger.claim(request(900, 's', 'q')), true)
    assert.throws(() => ledger.claim(request(1, 's2', 'q')), /Task cap/)
    ledger.bind({ ...scope('r'), otherFen: 55, taskCapFen: 100 })
    assert.equal(ledger.claim(request(45, 's', 'r')), true)
    assert.throws(() => ledger.claim(request(1, 's2', 'r')), /Task cap/)
    assert.equal(ledger.get('r', 's2'), null)
  })

  test('20-yuan video sub-cap accepts a 1800-fen film quote and rejects 2001-fen amounts', t => {
    const ledger = setup(t).open()
    ledger.bind({ ...scope('twenty'), capFen: 2000 })
    assert.equal(ledger.claim(request(1800, 'film', 'twenty')), true)
    assert.throws(() => ledger.claim(request(201, 'next', 'twenty')), /Project cap/)
    assert.throws(() => ledger.bind({ ...scope('twenty-one'), capFen: 2001 }), /Invalid amount/)
  })

  test('a populated v2 ledger upgrades in place to v3, preserving charges, orders and dispatch proofs', t => {
    const { dir, file, open } = setup(t)
    mkdirSync(join(dir, 'private'), { mode: 0o700 })
    const expiry = Date.now() + 3600000
    const old = new DatabaseSync(file)
    try {
      old.exec(`
        PRAGMA application_id=0x454d4c31;
        PRAGMA user_version=2;
        CREATE TABLE projects (
          project TEXT PRIMARY KEY, digest TEXT NOT NULL,
          capFen INTEGER NOT NULL CHECK(capFen BETWEEN 1 AND 1000),
          taskCapFen INTEGER NOT NULL CHECK(taskCapFen BETWEEN 1 AND 3000),
          otherFen INTEGER NOT NULL CHECK(otherFen BETWEEN 0 AND taskCapFen),
          expires INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE charges (
          project TEXT NOT NULL REFERENCES projects(project), shot TEXT NOT NULL,
          payloadHash TEXT NOT NULL, quote INTEGER NOT NULL CHECK(quote BETWEEN 1 AND 1000),
          taskId TEXT UNIQUE, actual INTEGER CHECK(actual BETWEEN 1 AND quote),
          sha256 TEXT, settled INTEGER, PRIMARY KEY(project, shot),
          CHECK((actual IS NULL AND sha256 IS NULL AND settled IS NULL) OR
            (actual IS NOT NULL AND sha256 IS NOT NULL AND settled IS NOT NULL AND taskId IS NOT NULL))
        ) STRICT;
        CREATE INDEX settlement_time ON charges(settled);
        CREATE TABLE dispatch (
          project TEXT NOT NULL, shot TEXT NOT NULL, started INTEGER NOT NULL,
          authorizationHash TEXT NOT NULL, publicKey TEXT NOT NULL UNIQUE,
          PRIMARY KEY(project, shot), FOREIGN KEY(project, shot) REFERENCES charges(project, shot)
        ) STRICT;
        INSERT INTO projects VALUES ('p','${digest}',1000,3000,0,${expiry});
        INSERT INTO charges VALUES ('p','a','${payloadHash}',300,'paid-order',250,'${sha256}',123);
        INSERT INTO charges VALUES ('p','b','${payloadHash}',300,'pending-order',NULL,NULL,NULL);
        INSERT INTO dispatch VALUES ('p','a',122,'${digest}','${'a'.repeat(88)}');
      `)
    } finally { old.close() }
    chmodSync(file, 0o600)
    const ledger = open()
    assert.equal(ledger.binding('p').capFen, 1000)
    assert.equal(ledger.get('p','a').fen, 250)
    assert.equal(ledger.get('p','b').taskId, 'pending-order')
    ledger.bind({ ...scope('twenty'), capFen: 2000 })
    assert.equal(ledger.claim(request(1800, 'film', 'twenty')), true)
    ledger.close()
    const fixture = new DatabaseSync(file, { readOnly:true })
    try {
      assert.equal(fixture.prepare('PRAGMA user_version').get().user_version, 3)
      assert.equal(fixture.prepare('SELECT count(*) AS n FROM projects').get().n, 2)
      assert.equal(fixture.prepare('SELECT count(*) AS n FROM charges').get().n, 3)
      assert.equal(fixture.prepare('SELECT count(*) AS n FROM dispatch').get().n, 1)
      assert.match(fixture.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='projects'").get().sql,
        /capFen BETWEEN 1 AND 2000/)
      assert.match(fixture.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='charges'").get().sql,
        /quote BETWEEN 1 AND 2000/)
    } finally { fixture.close() }
  })

  test('expired authorization permits exact replay and receipt recovery only', t => {
    const { open, file } = setup(t)
    const first = open()
    first.bind(scope())
    first.claim(request())
    first.close()
    age(file, 'UPDATE projects SET expires=1000')
    const second = open()
    second.bind({ ...scope(), expiresAt: new Date(1000).toISOString() })
    assert.equal(second.claim(request()), false)
    assert.throws(() => second.claim(request(1, 'new')), /expired/)
    assert.throws(() => second.bind(scope()), /conflict/)
    second.accept('p', 's', 'id')
    second.settle('p', 's', 300, sha256)
    assert.equal(second.get('p', 's').state, 'settled')
  })

  test('rolling limit ages out only settled charges and never resets the project cap', t => {
    const { open, file } = setup(t)
    const first = open()
    for (let i = 0; i <= 20; i++) {
      first.bind(scope(String(i)))
      if (i < 20) assert.equal(first.claim(request(1000, 's', String(i))), true)
    }
    first.accept('0', 's', 'id0')
    first.accept('1', 's', 'id1')
    first.settle('0', 's', 1000, sha256)
    assert.throws(() => first.claim(request(1, 's', '20')), /Rolling/)
    first.close()
    age(file, "UPDATE projects SET expires=1000 WHERE project IN ('1','2'); UPDATE charges SET settled=1000 WHERE project='0'")
    const second = open()
    assert.throws(() => second.claim(request(1, 's2', '0')), /Project cap/)
    assert.equal(second.claim(request(1000, 's', '20')), true)
    second.bind(scope('21'))
    assert.throws(() => second.claim(request(1, 's', '21')), /Rolling/)
  })

  test('eight independent connections race for one claim and the final project allowance', async t => {
    const { open, file } = setup(t)
    const ledger = open()
    ledger.bind(scope())
    const duplicates = await race(file, Array.from({ length: 8 }, () => request(500)))
    assert.equal(duplicates.filter(x => x === true).length, 1)
    assert.equal(duplicates.filter(x => x === false).length, 7, JSON.stringify(duplicates))
    const competing = await race(file, Array.from({ length: 8 }, (_, i) => request(500, 'shot' + i)))
    assert.equal(competing.filter(x => x === true).length, 1)
    assert.equal(competing.filter(x => x === 'Project cap exceeded').length, 7, JSON.stringify(competing))
    assert.throws(() => ledger.claim(request(1, 'new')), /Project cap/)
  })

  test('concurrent projects cannot exceed the shared rolling limit', async t => {
    const { open, file } = setup(t)
    const ledger = open()
    for (let i = 0; i < 27; i++) {
      ledger.bind(scope(String(i)))
      if (i < 19) ledger.claim(request(1000, 's', String(i)))
    }
    const receipts = await race(file, Array.from({ length: 8 }, (_, i) => request(1000, 's', String(19 + i))))
    assert.equal(receipts.filter(x => x === true).length, 1)
    assert.equal(receipts.filter(x => x === 'Rolling 24h cap exceeded').length, 7, JSON.stringify(receipts))
    for (const [index, receipt] of receipts.entries()) {
      assert.equal(ledger.get(String(19 + index), 's')?.state, receipt === true ? 'reserved' : undefined)
    }
  })

  test('rejects untrusted storage, linked files, unsafe sidecars and runtime file replacement', t => {
    const { open, dir, file } = setup(t)
    const privateDir = join(dir, 'private')
    assert.throws(() => new Ledger('relative.sqlite'), /absolute/)
    mkdirSync(privateDir, { mode: 0o700 })
    chmodSync(privateDir, 0o755)
    assert.throws(open, /private ledger directory/)
    chmodSync(privateDir, 0o700)
    const alias = join(dir, 'alias')
    symlinkSync(privateDir, alias)
    assert.throws(() => new Ledger(join(alias, 'db.sqlite')), /Unsafe/)
    const target = join(dir, 'target')
    writeFileSync(target, 'do not overwrite', { mode: 0o600 })
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      symlinkSync(target, file + suffix)
      assert.throws(open, /Unsafe/)
      rmSync(file + suffix)
    }
    linkSync(target, file)
    assert.throws(open, /Unsafe/)
    rmSync(file)
    const ledger = open()
    chmodSync(file, 0o644)
    assert.throws(() => ledger.bind(scope()), /Unsafe/)
    chmodSync(file, 0o600)
    renameSync(file, file + '.old')
    writeFileSync(file, '', { mode: 0o600 })
    assert.throws(() => ledger.bind(scope()), /replaced/)
  })

  test('refuses unrelated databases or a missing ledger table', t => {
    const { file, open } = setup(t)
    open().close()
    age(file, 'PRAGMA application_id=1')
    assert.throws(open, /Unexpected ledger/)
    age(file, 'PRAGMA application_id=0x454d4c31; DROP TABLE charges')
    assert.throws(open, /no such table/)
  })

  test('a just-unlinked journal is rechecked, including any replacement symlink', t => {
    const { open, file } = setup(t)
    const ledger = open()
    const original = fs.lstatSync
    let stale = true
    const mock = t.mock.method(fs, 'lstatSync', (name, options) => {
      if (stale && name.endsWith('ledger.sqlite-journal')) {
        stale = false
        return { isFile: () => true, nlink: 0n }
      }
      return original(name, options)
    })
    try {
      syncBuiltinESMExports()
      assert.equal(ledger.get('p', 's'), null)
      assert.equal(stale, false)
      symlinkSync(file, file + '-journal')
      stale = true
      assert.throws(() => ledger.get('p', 's'), /Unsafe/)
      assert.equal(stale, false)
    } finally {
      mock.mock.restore()
      syncBuiltinESMExports()
    }
  })
}

if (isMainThread) {
  test('read-only queries never initialize storage or mutate a binding or charge', t => {
    const { file, open } = setup(t)
    const readOnly = () => new Ledger(file, { readOnly: true })
    assert.throws(readOnly, /Missing ledger directory/)
    assert.equal(fs.existsSync(join(file, '..')), false)
    const writer = open()
    const binding = scope()
    writer.bind(binding)
    writer.claim(request())
    writer.close()
    const before = fs.readFileSync(file)
    const reader = readOnly()
    try {
      assert.deepEqual(reader.binding('p'), binding)
      assert.equal(reader.binding('other'), null)
      assert.equal(reader.get('p', 's').state, 'reserved')
      for (const action of [() => reader.bind(binding), () => reader.claim(request()),
        () => reader.accept('p', 's', 'task'), () => reader.settle('p', 's', 100, sha256)]) {
        assert.throws(action, /Read-only ledger/)
      }
    } finally { reader.close() }
    assert.deepEqual(fs.readFileSync(file), before)
    rmSync(file)
    assert.throws(readOnly, /Missing ledger file/)
    assert.equal(fs.existsSync(file), false)
  })

  test('v1 read-only inspection, transactional v3 upgrade, old orders and outstanding quotes survive', t => {
    const { file, open } = setup(t)
    const old = open()
    const binding = scope()
    old.bind(binding)
    for (const shot of ['a','b','c']) old.claim(request(300, shot))
    old.accept('p', 'a', 'paid-order')
    old.settle('p', 'a', 250, sha256)
    old.accept('p', 'b', 'pending-order')
    old.close()
    age(file, 'DROP TABLE dispatch; PRAGMA user_version=1')
    const bytes = fs.readFileSync(file)
    const reader = new Ledger(file, { readOnly: true })
    try {
      assert.equal(reader.get('p', 'c').state, 'reserved')
      assert.deepEqual(reader.binding('p'), binding)
    } finally { reader.close() }
    assert.deepEqual(fs.readFileSync(file), bytes)
    const upgraded = open()
    assert.deepEqual(upgraded.binding('p'), binding)
    assert.equal(upgraded.get('p', 'a').fen, 250)
    assert.equal(upgraded.get('p', 'b').taskId, 'pending-order')
    assert.equal(upgraded.claim(request(300, 'c')), false)
    assert.throws(() => upgraded.claim(request(151, 'next')), /Project cap/)
    upgraded.settle('p', 'b', 300, sha256)
    upgraded.close()
    const fixture = new DatabaseSync(file, {readOnly:true})
    try {
      assert.equal(fixture.prepare('PRAGMA user_version').get().user_version, 3)
      assert.equal(fixture.prepare('SELECT count(*) AS n FROM dispatch').get().n, 0)
    } finally { fixture.close() }
    age(file, 'DROP TABLE dispatch')
    assert.throws(open, /no such table/)
    assert.throws(() => new Ledger(file, {readOnly:true}), /no such table/)
  })

  test('invalid verification keys cannot leave a partial charge behind', t => {
    const ledger = setup(t).open()
    ledger.bind(scope())
    for (const proof of [{}, { authorizationHash:digest, publicKey:'malformed' },
      { authorizationHash:digest, publicKey:'a'.repeat(88) }]) {
      assert.throws(() => ledger.claim(request(), proof))
      assert.equal(ledger.get('p', 's'), null)
    }
    assert.equal(ledger.claim(request(1000)), true)
  })
}

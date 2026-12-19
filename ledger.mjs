import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { userInfo } from 'node:os'
import { createPublicKey, verify } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { PROJECT_LIMIT, TASK_LIMIT, ROLLING_LIMIT } from './budget.mjs'

const DAY = 86_400_000
const APPLICATION_ID = 0x454d4c31 // EML1
export const ledgerPath = () => join(userInfo().homedir, '.workloom', 'edit-mini', 'ledger.sqlite')

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function id(value) {
  check(typeof value === 'string' && value.length <= 256 && value.isWellFormed() &&
    /^[^\s\p{Cc}]+$/u.test(value), 'Invalid ledger identifier')
}

function hash(value) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Invalid SHA-256 digest')
}

function amount(value, max, min = 1) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, 'Invalid amount in fen')
}

function expiry(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value),
    'Invalid UTC expiry')
  const ms = Date.parse(value)
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z')
  check(Number.isFinite(ms) && new Date(ms).toISOString() === canonical, 'Invalid UTC expiry')
  return ms
}

// The parent service supplies a single fixed, local POSIX path. Never accept a path from a shot.
function safePath(file, create = false) {
  check(isAbsolute(file) && file === resolve(file) && !file.includes('\0'), 'Expected absolute ledger path')
  // macOS exposes these root-owned aliases, including for os.tmpdir().
  if (process.platform === 'darwin') file = file.replace(/^\/(tmp|var)\//, '/private/$1/')
  const dir = dirname(file)
  const uid = process.getuid()
  for (let parent = dir; parent !== '/'; parent = dirname(parent)) {
    const stat = lstatSync(parent, { throwIfNoEntry: false })
    if (!stat) continue
    const mode = stat.mode & 0o7777
    check(stat.isDirectory() && (stat.uid === uid || stat.uid === 0) &&
      (!(mode & 0o022) || (stat.uid === 0 && (mode & 0o1000))), 'Unsafe ledger directory')
  }
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    check(create, 'Missing ledger directory')
    mkdirSync(dir, { mode: 0o700, recursive: true })
  }
  const stat = lstatSync(dir)
  check(dir !== '/' && realpathSync(dir) === dir && stat.uid === uid &&
    (stat.mode & 0o7777) === 0o700, 'Expected private ledger directory (0700)')
  return file
}

function inspect(file) {
  let identity
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const options = { throwIfNoEntry: false, bigint: true }
    let stat = lstatSync(file + suffix, options)
    // A concurrent commit can unlink the rollback journal during lstat. Recheck the
    // current name, still rejecting links and unsafe permissions on any replacement.
    if (suffix === '-journal' && stat?.isFile() && stat.nlink === 0n) {
      stat = lstatSync(file + suffix, options)
    }
    if (!stat) continue
    check(stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid()) &&
      (stat.mode & 0o7777n) === 0o600n, 'Unsafe ledger file or sidecar (expected 0600)')
    if (!suffix) identity = stat.dev + ':' + stat.ino
  }
  return identity
}

const schema = `
  CREATE TABLE projects (
    project TEXT PRIMARY KEY, digest TEXT NOT NULL,
    capFen INTEGER NOT NULL CHECK(capFen BETWEEN 1 AND ${PROJECT_LIMIT}),
    taskCapFen INTEGER NOT NULL CHECK(taskCapFen BETWEEN 1 AND ${TASK_LIMIT}),
    otherFen INTEGER NOT NULL CHECK(otherFen BETWEEN 0 AND taskCapFen),
    expires INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE charges (
    project TEXT NOT NULL REFERENCES projects(project), shot TEXT NOT NULL,
    payloadHash TEXT NOT NULL, quote INTEGER NOT NULL CHECK(quote BETWEEN 1 AND ${PROJECT_LIMIT}),
    taskId TEXT UNIQUE, actual INTEGER CHECK(actual BETWEEN 1 AND quote),
    sha256 TEXT, settled INTEGER,
    PRIMARY KEY(project, shot),
    CHECK((actual IS NULL AND sha256 IS NULL AND settled IS NULL) OR
      (actual IS NOT NULL AND sha256 IS NOT NULL AND settled IS NOT NULL AND taskId IS NOT NULL))
  ) STRICT;
  CREATE INDEX settlement_time ON charges(settled);
  PRAGMA application_id = ${APPLICATION_ID};
  PRAGMA user_version = 1;
`

// Only the public key survives a dispatch. Existing v1 charges have no key and
// cannot acquire one later, even by replaying claim() with different arguments.
const upgrade = `
  CREATE TABLE dispatch (
    project TEXT NOT NULL, shot TEXT NOT NULL, started INTEGER NOT NULL,
    authorizationHash TEXT NOT NULL, publicKey TEXT NOT NULL UNIQUE,
    PRIMARY KEY(project, shot),
    FOREIGN KEY(project, shot) REFERENCES charges(project, shot)
  ) STRICT;
  PRAGMA user_version = 2;
`

// v3 raises the per-project video sub-cap from 10 yuan to 20 yuan (the task
// total stays 30 yuan). SQLite cannot alter CHECK constraints in place, so the
// two constrained tables are rebuilt inside one transaction while foreign-key
// enforcement is disabled by the constructor. Existing charges, task IDs,
// dispatch proofs and balance_retry rows must survive the copy unchanged.
const upgradeLimits = `
  CREATE TABLE projects_cap_v3 (
    project TEXT PRIMARY KEY, digest TEXT NOT NULL,
    capFen INTEGER NOT NULL CHECK(capFen BETWEEN 1 AND ${PROJECT_LIMIT}),
    taskCapFen INTEGER NOT NULL CHECK(taskCapFen BETWEEN 1 AND ${TASK_LIMIT}),
    otherFen INTEGER NOT NULL CHECK(otherFen BETWEEN 0 AND taskCapFen),
    expires INTEGER NOT NULL
  ) STRICT;
  INSERT INTO projects_cap_v3(project,digest,capFen,taskCapFen,otherFen,expires)
    SELECT project,digest,capFen,taskCapFen,otherFen,expires FROM projects;
  CREATE TABLE charges_cap_v3 (
    project TEXT NOT NULL REFERENCES projects(project), shot TEXT NOT NULL,
    payloadHash TEXT NOT NULL, quote INTEGER NOT NULL CHECK(quote BETWEEN 1 AND ${PROJECT_LIMIT}),
    taskId TEXT UNIQUE, actual INTEGER CHECK(actual BETWEEN 1 AND quote),
    sha256 TEXT, settled INTEGER,
    PRIMARY KEY(project, shot),
    CHECK((actual IS NULL AND sha256 IS NULL AND settled IS NULL) OR
      (actual IS NOT NULL AND sha256 IS NOT NULL AND settled IS NOT NULL AND taskId IS NOT NULL))
  ) STRICT;
  INSERT INTO charges_cap_v3(project,shot,payloadHash,quote,taskId,actual,sha256,settled)
    SELECT project,shot,payloadHash,quote,taskId,actual,sha256,settled FROM charges;
  DROP TABLE charges;
  DROP TABLE projects;
  ALTER TABLE projects_cap_v3 RENAME TO projects;
  ALTER TABLE charges_cap_v3 RENAME TO charges;
  CREATE INDEX settlement_time ON charges(settled);
  PRAGMA user_version = 3;
`

function verificationKey(publicKey) {
  check(typeof publicKey === 'string' && /^[a-f0-9]{88}$/.test(publicKey), 'Invalid dispatch public key')
  const key = createPublicKey({ key: Buffer.from(publicKey, 'hex'), format: 'der', type: 'spki' })
  check(key.asymmetricKeyType === 'ed25519', 'Invalid dispatch key type')
  return key
}

// Preserve the public shape of get() and existing settled media receipts.
// These details must come from the actual open ledger, never a JSON copy.
const details = new WeakMap()
export function dispatchDetails(item) {
  const data = details.get(item)
  check(data, 'Expected original ledger record')
  return data
}

export function verifyDispatch(item, envelope) {
  const { project, shot, quote, publicKey, authorizationHash, started } = dispatchDetails(item)
  const { signature } = envelope ?? {}
  const bytes = JSON.stringify(envelope?.record ?? null)
  const record = JSON.parse(bytes)
  check(publicKey && envelope && Object.keys(envelope).sort().join(',') === 'record,signature' &&
    record?.schema === 'edit-mini/dispatch-v1' && record.project === project &&
    record.shot === shot && record.payloadHash === item.payloadHash && record.fen === quote &&
    record.authorizationHash === authorizationHash && record.started === started &&
    typeof signature === 'string' && /^[0-9a-f]{128}$/.test(signature) &&
    verify(null, Buffer.from(bytes), verificationKey(publicKey), Buffer.from(signature, 'hex')),
    'Dispatch signature or reservation mismatch')
  return record
}

// No release or retry operation. A missing receipt must never make a new submission possible.
export class Ledger {
  #db
  #file
  #identity
  #readOnly
  #legacy

  constructor(file, { readOnly = false } = {}) {
    check(typeof readOnly === 'boolean', 'Invalid ledger mode')
    this.#readOnly = readOnly
    this.#file = safePath(file, !readOnly)
    if (!inspect(this.#file)) {
      check(!readOnly, 'Missing ledger file')
      try {
        closeSync(openSync(this.#file, constants.O_CREAT | constants.O_EXCL |
          constants.O_WRONLY | constants.O_NOFOLLOW, 0o600))
      } catch (error) {
        if (error.code !== 'EEXIST') throw error // Another process may have created it.
      }
    }
    this.#identity = inspect(this.#file)
    check(this.#identity, 'Missing ledger file')
    this.#db = new DatabaseSync(this.#file, { timeout: 10000, readOnly })
    try {
      this.#db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
      const initialize = () => {
        const { application_id } = this.#db.prepare('PRAGMA application_id').get()
        let { user_version } = this.#db.prepare('PRAGMA user_version').get()
        if (!readOnly && !application_id && !user_version && !this.#db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
          this.#db.exec(schema)
          user_version = 1
        } else {
          check(application_id === APPLICATION_ID && [1, 2, 3].includes(user_version), 'Unexpected ledger database')
          this.#db.prepare('SELECT * FROM projects JOIN charges USING(project) LIMIT 0').get()
        }
        this.#legacy = readOnly && user_version === 1
        if (!readOnly) {
          if (user_version === 1) this.#db.exec(upgrade)
          if (user_version < 3) this.#db.exec(upgradeLimits)
        }
        if (!this.#legacy) this.#db.prepare('SELECT project,shot,started,authorizationHash,publicKey FROM dispatch LIMIT 0').get()
      }
      if (readOnly) initialize()
      else {
        // Required for the v3 table rebuild: SQLite ignores foreign_keys changes
        // inside a transaction, so switch it off before #write starts one.
        this.#db.exec('PRAGMA foreign_keys=OFF')
        try { this.#write(initialize) }
        finally { this.#db.exec('PRAGMA foreign_keys=ON') }
        check(this.#db.prepare('PRAGMA foreign_key_check').all().length === 0, 'Ledger foreign key check failed')
      }
    } catch (error) {
      this.close()
      throw error
    }
  }

  #verify() {
    check(this.#db && inspect(safePath(this.#file)) === this.#identity, 'Ledger closed or replaced')
  }

  #write(action) {
    check(!this.#readOnly, 'Read-only ledger')
    this.#verify()
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const { now } = this.#db.prepare("SELECT round(unixepoch('subsec')*1000) AS now").get()
      check(Number.isSafeInteger(now), 'Invalid ledger time')
      const result = action(now)
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  binding(project) {
    id(project)
    this.#verify()
    const row = this.#db.prepare('SELECT * FROM projects WHERE project=?').get(project)
    if (!row) return null
    const { digest, capFen, otherFen, taskCapFen, expires } = row
    return { project, digest, capFen, otherFen, taskCapFen, expiresAt: new Date(expires).toISOString() }
  }

  bind({ project, digest, capFen, otherFen, taskCapFen, expiresAt }) {
    id(project)
    hash(digest)
    amount(capFen, PROJECT_LIMIT)
    amount(taskCapFen, TASK_LIMIT)
    amount(otherFen, taskCapFen, 0)
    const expires = expiry(expiresAt)
    this.#write(now => {
      const old = this.#db.prepare('SELECT * FROM projects WHERE project=?').get(project)
      if (old) {
        check(old.digest === digest && old.capFen === capFen && old.otherFen === otherFen &&
          old.taskCapFen === taskCapFen && old.expires === expires, 'Project binding conflict')
        return
      }
      check(expires > now && expires <= now + DAY, 'Authorization expired or exceeds 24 hours')
      this.#db.prepare('INSERT INTO projects(project,digest,capFen,taskCapFen,otherFen,expires) VALUES(?,?,?,?,?,?)')
        .run(project, digest, capFen, taskCapFen, otherFen, expires)
    })
  }

  #entry(project, shot) {
    id(project)
    id(shot)
    return this.#db.prepare('SELECT * FROM charges WHERE project=? AND shot=?').get(project, shot)
  }

  claim({ project, shot, payloadHash, fen }, proof) {
    hash(payloadHash)
    amount(fen, PROJECT_LIMIT)
    return this.#write(now => {
      const prior = this.#entry(project, shot)
      if (prior) {
        check(prior.payloadHash === payloadHash && prior.quote === fen, 'Shot claim conflict')
        return false
      }
      const binding = this.#db.prepare('SELECT * FROM projects WHERE project=?').get(project)
      check(binding, 'Unbound project')
      check(binding.expires > now, 'Authorization expired')
      // Different project directories can share the same SQLite ledger. Do not
      // allow a second signed dispatch while an earlier one lacks its task ID.
      if (proof !== undefined) {
        check(!this.#db.prepare('SELECT 1 FROM charges WHERE project=? AND taskId IS NULL LIMIT 1').get(project),
          'Unresolved submission in this project')
      }
      const { spent } = this.#db.prepare(`
        SELECT coalesce(sum(coalesce(actual,quote)),0) AS spent FROM charges WHERE project=?
      `).get(project)
      check(spent + fen <= binding.capFen, 'Project cap exceeded')
      check(spent + fen + binding.otherFen <= binding.taskCapFen, 'Task cap exceeded')
      // Outstanding requests reserve the full quote indefinitely. The 24h clock starts at settlement.
      const { rolling } = this.#db.prepare(`
        SELECT coalesce(sum(coalesce(actual,quote)),0) AS rolling FROM charges
        WHERE settled IS NULL OR settled >= ?
      `).get(now - DAY)
      check(rolling + fen <= ROLLING_LIMIT, 'Rolling 24h cap exceeded')
      this.#db.prepare('INSERT INTO charges(project,shot,payloadHash,quote) VALUES(?,?,?,?)')
        .run(project, shot, payloadHash, fen)
      if (proof !== undefined) {
        hash(proof.authorizationHash)
        verificationKey(proof.publicKey)
        this.#db.prepare('INSERT INTO dispatch(project,shot,started,authorizationHash,publicKey) VALUES(?,?,?,?,?)')
          .run(project, shot, now, proof.authorizationHash, proof.publicKey)
      }
      return true
    })
  }

  accept(project, shot, taskId, envelope) {
    id(taskId)
    this.#write(() => {
      const item = this.get(project, shot)
      check(item, 'Missing reservation')
      if (item.taskId) {
        check(item.taskId === taskId, 'Provider task conflict')
        return
      }
      if (dispatchDetails(item).publicKey) {
        const receipt = verifyDispatch(item, envelope)
        check(receipt.outcome === 'accepted' && receipt.taskId === taskId, 'Unmatched provider acknowledgement')
      }
      this.#db.prepare('UPDATE charges SET taskId=? WHERE project=? AND shot=?').run(taskId, project, shot)
    })
  }

  settle(project, shot, actualFen, sha256) {
    hash(sha256)
    this.#write(now => {
      const row = this.#entry(project, shot)
      check(row?.taskId, 'Missing accepted task')
      amount(actualFen, row.quote)
      if (row.actual !== null) {
        check(row.actual === actualFen && row.sha256 === sha256, 'Settlement conflict')
        return
      }
      this.#db.prepare('UPDATE charges SET actual=?, sha256=?, settled=? WHERE project=? AND shot=?')
        .run(actualFen, sha256, now, project, shot)
    })
  }

  get(project, shot) {
    this.#verify()
    const row = this.#entry(project, shot)
    if (!row) return null
    const { taskId, actual, quote, payloadHash, sha256 } = row
    const state = actual !== null ? 'settled' : taskId !== null ? 'accepted' : 'reserved'
    const item = { state, fen: actual ?? quote, payloadHash, ...(taskId && { taskId }), ...(sha256 && { sha256 }) }
    const proof = this.#legacy ? null : this.#db.prepare(
      'SELECT started,authorizationHash,publicKey FROM dispatch WHERE project=? AND shot=?'
    ).get(project, shot)
    details.set(item, Object.freeze({ project, shot, quote, settled: row.settled, ...proof }))
    return Object.freeze(item)
  }

  close() {
    this.#db?.close()
    this.#db = undefined
  }
}

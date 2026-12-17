import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DAY = 86_400_000
const PROJECT_LIMIT = 1000
const TASK_LIMIT = 3000
const ROLLING_LIMIT = 20000
const APPLICATION_ID = 0x454d4c31 // EML1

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
function safePath(file) {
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
  if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700, recursive: true })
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

// No release or retry operation. A missing receipt must never make a new submission possible.
export class Ledger {
  #db
  #file
  #identity

  constructor(file) {
    this.#file = safePath(file)
    if (!inspect(this.#file)) {
      try {
        closeSync(openSync(this.#file, constants.O_CREAT | constants.O_EXCL |
          constants.O_WRONLY | constants.O_NOFOLLOW, 0o600))
      } catch (error) {
        if (error.code !== 'EEXIST') throw error // Another process may have created it.
      }
    }
    this.#identity = inspect(this.#file)
    check(this.#identity, 'Missing ledger file')
    this.#db = new DatabaseSync(this.#file, { timeout: 10000 })
    try {
      this.#db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
      this.#write(() => {
        const { application_id } = this.#db.prepare('PRAGMA application_id').get()
        const { user_version } = this.#db.prepare('PRAGMA user_version').get()
        if (!application_id && !user_version && !this.#db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
          this.#db.exec(schema)
        } else {
          check(application_id === APPLICATION_ID && user_version === 1, 'Unexpected ledger database')
          this.#db.prepare('SELECT * FROM projects JOIN charges USING(project) LIMIT 0').get()
        }
      })
    } catch (error) {
      this.close()
      throw error
    }
  }

  #verify() {
    check(this.#db && inspect(safePath(this.#file)) === this.#identity, 'Ledger closed or replaced')
  }

  #write(action) {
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

  claim({ project, shot, payloadHash, fen }) {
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
      return true
    })
  }

  accept(project, shot, taskId) {
    id(taskId)
    this.#write(() => {
      const row = this.#entry(project, shot)
      check(row, 'Missing reservation')
      if (row.taskId !== null) {
        check(row.taskId === taskId, 'Provider task conflict')
        return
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
    return { state, fen: actual ?? quote, payloadHash, ...(taskId && { taskId }), ...(sha256 && { sha256 }) }
  }

  close() {
    this.#db?.close()
    this.#db = undefined
  }
}

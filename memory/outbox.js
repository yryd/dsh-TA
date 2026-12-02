import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const NAME_RE = /^(partial|ready)-.*\.json$/

export function outboxKey(endpoint, sessionId, date) {
  return createHash('sha256').update(JSON.stringify([endpoint, sessionId, date])).digest('hex')
}

/**
 * Private outbox: one partial batch per (endpoint, session, local date), sealed
 * at the configured turn interval, removed only after ReMe acknowledges it.
 */
export class Outbox {
  constructor(directory) {
    this.directory = directory
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.latestCreatedAt = 0
    for (const name of this.files()) {
      try {
        this.latestCreatedAt = Math.max(this.latestCreatedAt, this.read(name).createdAt)
      } catch {
        /* preserve invalid files; drain will report them */
      }
    }
  }

  append(endpoint, sessionId, date, messages, interval = 5) {
    const key = outboxKey(endpoint, sessionId, date)
    const name = `partial-${key}.json`
    const path = join(this.directory, name)
    const batch = existsSync(path) ? this.read(name) : {
      version: 1,
      id: randomUUID(),
      createdAt: (this.latestCreatedAt = Math.max(Date.now(), this.latestCreatedAt + 1)),
      endpoint,
      sessionId,
      date,
      turns: [],
      turnKeys: [],
    }
    const turnKey = messages.map(message => message.id).join('|')
    if (batch.turnKeys.includes(turnKey)) return
    batch.turns.push(messages)
    batch.turnKeys.push(turnKey)
    this.write(name, batch)
    if (batch.turns.length >= interval) this.seal(name, batch)
  }

  flush(sessionId) {
    for (const name of this.files()) {
      if (!name.startsWith('partial-')) continue
      try {
        const batch = this.read(name)
        if (sessionId === undefined || batch.sessionId === sessionId) this.seal(name, batch)
      } catch {
        /* leave invalid partial for inspection */
      }
    }
  }

  next() {
    const ready = this.files().filter(name => name.startsWith('ready-')).sort()
    if (ready.length === 0) return undefined
    const name = ready[0]
    return { name, batch: this.read(name) }
  }

  acknowledge(name) {
    unlinkSync(join(this.directory, name))
  }

  stats() {
    let turns = 0
    let batches = 0
    for (const name of this.files()) {
      try {
        const batch = this.read(name)
        turns += batch.turns.length
        if (name.startsWith('ready-')) batches += 1
      } catch {
        /* ignore invalid files for stats */
      }
    }
    return { turns, batches }
  }

  files() {
    try {
      return readdirSync(this.directory).filter(name => NAME_RE.test(name))
    } catch {
      return []
    }
  }

  read(name) {
    const batch = JSON.parse(readFileSync(join(this.directory, name), 'utf8'))
    if (batch?.version !== 1
      || typeof batch.id !== 'string'
      || !Array.isArray(batch.turns)
      || !Array.isArray(batch.turnKeys)
      || typeof batch.endpoint !== 'string'
      || typeof batch.sessionId !== 'string'
      || typeof batch.date !== 'string'
      || !Number.isFinite(batch.createdAt)) {
      throw new Error('invalid dsh-ta outbox record')
    }
    return batch
  }

  write(name, batch) {
    const temporary = join(this.directory, `${randomUUID()}.tmp`)
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(fd, JSON.stringify(batch))
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, join(this.directory, name))
  }

  seal(name, batch) {
    renameSync(join(this.directory, name), join(this.directory, `ready-${batch.createdAt}-${batch.id}.json`))
  }
}

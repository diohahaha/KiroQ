import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'

export type JsonStoreStatus = 'fresh' | 'ready' | 'recovered' | 'blocked'
type Validation = 'valid' | 'invalid' | 'unsupported'
type ReadResult<T> = { state: 'missing' | 'unreadable' } |
  { state: 'invalid' | 'unsupported'; bytes: Buffer } |
  { state: 'valid'; bytes: Buffer; value: T }
type Snapshot<T> = { name: string; bytes: Buffer; value?: T }

const snapshotPattern = /^v1-(\d{16})-[0-9a-f-]{36}\.json$/i
const bytesEqual = (left: Buffer | null, right: Buffer | null) => left === right || !!left && !!right && left.equals(right)
const enc = new TextDecoder('utf-8', { fatal: true })
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

function atomicWrite(target: string, bytes: Buffer, checkBeforeReplace?: () => void): void {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const tmp = target + '.' + randomUUID() + '.tmp'
  let fd: number | undefined
  let created = false
  try {
    fd = fs.openSync(tmp, 'wx')
    created = true
    fs.writeFileSync(fd, bytes)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    checkBeforeReplace?.()
    fs.renameSync(tmp, target)
    created = false
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd) } catch {}
    if (created) try { fs.unlinkSync(tmp) } catch {}
  }
}

/** One main-process writer for an application-owned datastore. Backups are complete versioned JSON files. */
export class ProtectedJsonStore<T> {
  status: JsonStoreStatus = 'fresh'
  private loaded = false
  private value: T | undefined
  private expected: Buffer | null = null
  private snapshots: Snapshot<T>[] = []
  private snapshotTime = 0
  private backupDir: string

  constructor(private file: string, private validate: (value: unknown) => Validation) {
    this.backupDir = file + '.backups'
  }

  private inspect(file: string): ReadResult<T> {
    let bytes: Buffer
    try { bytes = Buffer.from(fs.readFileSync(file)) }
    catch (error) { return { state: missing(error) ? 'missing' : 'unreadable' } }
    try {
      const value: unknown = JSON.parse(enc.decode(bytes))
      const state = this.validate(value)
      return state === 'valid' ? { state, bytes, value: value as T } : { state, bytes }
    } catch { return { state: 'invalid', bytes } }
  }

  private loadSnapshots(): boolean {
    let names: string[]
    try { names = fs.readdirSync(this.backupDir) }
    catch (error) { return !missing(error) }
    let artifacts = false
    for (const name of names.sort().reverse()) {
      const match = snapshotPattern.exec(name)
      if (!match) {
        if (/^(?:v\d+-|damaged-)/i.test(name)) artifacts = true
        continue
      }
      artifacts = true
      this.snapshotTime = Math.max(this.snapshotTime, Number(match[1]))
      const parsed = this.inspect(path.join(this.backupDir, name))
      if (parsed.state === 'valid') this.snapshots.push({ name, bytes: parsed.bytes, value: parsed.value })
    }
    return artifacts
  }

  private warn(operation: string, error: unknown) {
    console.warn('[data protection]', path.basename(this.file), operation, error instanceof Error ? error.message : '')
  }

  private checkpoint(bytes: Buffer): void {
    if (!bytesEqual(this.snapshots[0]?.bytes ?? null, bytes)) {
      this.snapshotTime = Math.max(Date.now(), this.snapshotTime + 1)
      const name = 'v1-' + String(this.snapshotTime).padStart(16,'0') + '-' + randomUUID() + '.json'
      atomicWrite(path.join(this.backupDir, name), bytes)
      this.snapshots.unshift({ name, bytes })
    }
    // Only delete our old, validated snapshots. Suspicious/corrupt copies are left untouched.
    for (const old of this.snapshots.slice(3)) {
      const file = path.join(this.backupDir, old.name)
      try {
        if (Buffer.from(fs.readFileSync(file)).equals(old.bytes)) fs.unlinkSync(file)
      } catch (error) { if (!missing(error)) this.warn('prune', error) }
    }
    this.snapshots.length = Math.min(this.snapshots.length,3)
  }

  load(): T | undefined {
    if (this.loaded) return this.value
    this.loaded = true
    const primary = this.inspect(this.file)
    const hasArtifacts = this.loadSnapshots()
    if (primary.state === 'valid') {
      this.value = primary.value
      this.expected = primary.bytes
      this.status = 'ready'
      try { this.checkpoint(primary.bytes) } catch (error) { this.warn('initial snapshot', error) }
    } else if (primary.state === 'missing' && !hasArtifacts) {
      this.status = 'fresh'
    } else {
      const backup = this.snapshots[0]
      this.status = 'blocked'
      this.value = backup?.value
      // Never overwrite a future version or an unreadable file, even when an old backup exists.
      if (backup && (primary.state === 'missing' || primary.state === 'invalid')) {
        try {
          const current = this.inspect(this.file)
          if (current.state !== primary.state ||
              (primary.state === 'invalid' && !(current.state === 'invalid' && current.bytes.equals(primary.bytes)))) {
            throw new Error('Primary changed during recovery')
          }
          if (primary.state === 'invalid') {
            const damaged = 'damaged-' + Date.now() + '-' + randomUUID() + '.json'
            atomicWrite(path.join(this.backupDir, damaged), primary.bytes)
          }
          atomicWrite(this.file, backup.bytes, () => {
            const latest = this.inspect(this.file)
            if (latest.state !== primary.state ||
                (primary.state === 'invalid' && !(latest.state === 'invalid' && latest.bytes.equals(primary.bytes))))
              throw new Error('Primary changed before recovery commit')
          })
          this.expected = backup.bytes
          this.status = 'recovered'
          this.checkpoint(backup.bytes)
        } catch (error) { this.warn('recovery', error) }
      }
    }
    return this.value
  }

  save(value: T): boolean {
    if (!this.loaded) this.load()
    if (this.status === 'blocked') return false
    try {
      const bytes = Buffer.from(JSON.stringify(value, null, 2), 'utf8')
      if (this.validate(JSON.parse(enc.decode(bytes))) !== 'valid') throw new Error('Refusing invalid write')
      const checkPrimary = () => {
        let current: Buffer | null = null
        try { current = Buffer.from(fs.readFileSync(this.file)) }
        catch (error) { if (!missing(error)) throw error }
        if (!bytesEqual(current, this.expected)) {
          this.status = 'blocked'
          throw new Error('Primary changed outside KiroQ; write disabled')
        }
      }
      checkPrimary()
      if (bytesEqual(bytes, this.expected)) return true
      // Guarantee the previous revision is recoverable before replacing the primary.
      if (this.expected) this.checkpoint(this.expected)
      atomicWrite(this.file, bytes, checkPrimary)
      this.expected = bytes
      if (this.status === 'fresh') this.status = 'ready'
      try { this.checkpoint(bytes) } catch (error) { this.warn('new snapshot', error) }
      return true
    } catch (error) { this.warn('save', error); return false }
  }
}

import { win32 } from 'path'

/** A conservative wall-clock meter: only between two credible samples of the same playback. */
export interface PlaybackSample {
  handle: string
  title: string
  mediaPath?: string | null
  state: number
  position: number
  duration: number
}

interface Observed {
  sample: PlaybackSample
  monotonic: number
  wall: number
}

const normalizeFile = (path: string) => win32.normalize(path).toLowerCase()
const absoluteMediaPath = (path: string) => /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)/i.test(path)

function captionFile(title: string): string {
  return title.trim().replace(/[ \t]+-[ \t]+potplayer$/i,'')
}

export function matchesPotPlayerFileTitle(title: string, fileName: string): boolean {
  const expected = fileName.trim().toLowerCase()
  return !!expected && captionFile(title).toLowerCase() === expected
}

interface MediaIdentity { key: string; duration: number; path?: string }

export class PlaybackClock {
  private previous: Observed | undefined
  private identity: MediaIdentity | undefined
  private incoming: MediaIdentity | undefined
  private handle: string | undefined
  private lastPlaying: Observed | undefined
  private verifiedPathsSeen = false
  private invalidated = false
  private steadyRate: number | undefined
  private candidateRate: number | undefined
  private readonly initial: string
  private readonly expectedPaths = new Map<string,string>()
  private readonly safeNames = new Set<string>()

  constructor(startPath: string, siblings: readonly string[] = []) {
    this.initial = win32.basename(startPath).toLowerCase()
    const directory = win32.dirname(startPath)
    const counts = new Map<string,number>()
    for (const name of siblings) {
      if (name !== win32.basename(name) || !name || name === '.' || name === '..') continue
      const key = name.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    for (const name of siblings) {
      const key = name.toLowerCase()
      if (counts.get(key) !== 1) continue
      this.safeNames.add(key)
      const full = win32.join(directory,name)
      if (absoluteMediaPath(full)) this.expectedPaths.set(normalizeFile(full),full)
    }
    if (absoluteMediaPath(startPath)) this.expectedPaths.set(normalizeFile(startPath),startPath)
  }

  isInvalidated() { return this.invalidated }

  /** Present only if the currently measured file was verified by its absolute path. */
  verifiedCurrentFile(): string | undefined { return this.identity?.path }

  observe(sample: PlaybackSample | null, monotonic: number, wall: number): number {
    const previous = this.previous
    this.previous = undefined
    if (!sample || this.invalidated) { this.candidateRate = undefined; this.incoming = undefined; return 0 }
    if (!sample.handle || !Number.isFinite(sample.duration) || sample.duration <= 0 ||
        !Number.isFinite(sample.position) || sample.position < 0 || sample.position > sample.duration + 500 ||
        !Number.isFinite(monotonic) || !Number.isFinite(wall)) return 0
    if (this.handle && this.handle !== sample.handle) { this.invalidated = true; return 0 }

    const title = captionFile(sample.title)
    const actualPath = sample.mediaPath || (absoluteMediaPath(title) ? title : '')
    const trustedPath = actualPath && absoluteMediaPath(actualPath) ? this.expectedPaths.get(normalizeFile(actualPath)) : undefined
    if (actualPath && !trustedPath) {
      if (this.identity) this.invalidated = true
      return 0
    }
    // If this player supplies full paths, a missing packet is an unknown interval, not a downgrade.
    if (!trustedPath && this.verifiedPathsSeen) { this.candidateRate = undefined; this.incoming = undefined; return 0 }
    if (trustedPath) this.verifiedPathsSeen = true
    const key = (trustedPath ? win32.basename(trustedPath) : title).toLowerCase()

    if (!this.identity) {
      if (key !== this.initial) return 0
      this.handle = sample.handle
      this.identity = { key, duration: sample.duration, path: trustedPath }
    } else if (this.identity.key !== key) {
      // Ignore the empty/default window caption briefly during a native queue transition.
      if (!trustedPath && (!title || key === 'potplayer')) { this.incoming = undefined; return 0 }
      const tail = this.lastPlaying
      const looksLikeAutoNext = this.safeNames.has(key) && tail !== undefined &&
        tail.sample.duration - tail.sample.position <= 3000 && sample.position <= 5500 &&
        monotonic - tail.monotonic >= 0 && monotonic - tail.monotonic <= 7000
      if (!trustedPath && !looksLikeAutoNext) { this.invalidated = true; return 0 }

      // Never bridge time across media. Require a second coherent sample before binding a new episode.
      const next = { key, duration: sample.duration, path: trustedPath }
      const prior = this.incoming
      this.incoming = next
      this.steadyRate = undefined
      this.candidateRate = undefined
      if (!prior || prior.key !== key || prior.path !== trustedPath || Math.abs(prior.duration-sample.duration) > 1500 ||
          (sample.state !== 2 && sample.state !== 1)) return 0
      this.identity = next
      this.incoming = undefined
      this.lastPlaying = sample.state === 2 ? { sample, monotonic, wall } : undefined
      this.previous = { sample, monotonic, wall }
      return 0
    } else {
      this.incoming = undefined
      if (Math.abs(this.identity.duration - sample.duration) > 1500) { this.invalidated = true; return 0 }
      if (trustedPath && !this.identity.path) {
        this.identity.path = trustedPath
        this.previous = { sample, monotonic, wall }
        this.candidateRate = undefined
        return 0
      }
    }
    this.previous = { sample, monotonic, wall }
    if (sample.state === 2) this.lastPlaying = this.previous
    if (sample.state !== 2 || previous?.sample.state !== 2) { this.candidateRate = undefined; return 0 }

    const elapsed = monotonic - previous.monotonic
    const wallElapsed = wall - previous.wall
    // Ignore delayed, batched and sleep/resume samples; don't count between pauses.
    if (elapsed < 220 || elapsed > 2000 || wallElapsed < 200 || wallElapsed > 2200 ||
        Math.abs(elapsed - wallElapsed) > 250) { this.candidateRate = undefined; return 0 }

    const progress = sample.position - previous.sample.position
    // A stalled position or a seek starts a fresh interval. Require a steady observed
    // rate before assuming medium-sized position changes were ordinary playback.
    if (progress < Math.max(20, elapsed * 0.15) || progress > elapsed * 2.5 + 125) {
      this.candidateRate = undefined
      return 0
    }
    const rate = progress / elapsed
    const agrees = (expected: number | undefined) => expected !== undefined &&
      Math.abs(progress - elapsed * expected) <= Math.max(115, elapsed * expected * 0.12)
    if (agrees(this.steadyRate) || agrees(this.candidateRate)) {
      this.steadyRate = this.steadyRate !== undefined && agrees(this.steadyRate) ?
        this.steadyRate * 0.8 + rate * 0.2 : rate
      this.candidateRate = undefined
      return Math.round(elapsed)
    }
    this.candidateRate = rate
    return 0
  }
}

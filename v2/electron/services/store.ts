/**
 * 数据存储服务：匹配旧版 JSON 结构 + 500ms 防抖写入。
 * 已核对旧版 DataManager：完整字段迁移
 */
import { app } from 'electron'
import * as path from 'path'
import { debounce } from '../utils/debounce'
import { ProtectedJsonStore } from './protectedJson'
import { validateVideoData } from './dataValidation'
import type { AppData, AppSettings, AnimeFolder } from '../../shared/types'
import { DEFAULT_APP_DATA, DEFAULT_SETTINGS } from '../../shared/types'

const DATA_FILE_NAME = 'kiroq-data.json'

let appData: AppData = structuredClone(DEFAULT_APP_DATA)
let disk: ProtectedJsonStore<AppData> | undefined

function dataFilePath(): string {
  return path.join(app.getPath('userData'), DATA_FILE_NAME)
}

function diskStore(): ProtectedJsonStore<AppData> {
  return disk ??= new ProtectedJsonStore<AppData>(dataFilePath(), validateVideoData)
}

function writeToDisk(): void {
  diskStore().save(appData)
}

export function videoStorageStatus() { return diskStore().status }

const debouncedSave = debounce(writeToDisk, 500)

// ── 公开 API ──

export function initStore(): AppData {
  const loaded = diskStore().load()
  if (loaded) {
    appData = { ...structuredClone(DEFAULT_APP_DATA), ...loaded }
  }
  console.log(`[store] loaded: root=${appData.root}, folders=${Object.keys(appData.folderMeta).length}`)
  return appData
}

export function getData(): AppData {
  return appData
}

export function getMeta(folderPath: string): AnimeFolder | null {
  return appData.folderMeta[folderPath] || null
}

export function setMeta(folderPath: string, meta: Partial<AnimeFolder>): void {
  const existing = appData.folderMeta[folderPath] || {
    path: folderPath,
    name: '',
    desc: '',
    cover: '',
    link: '',
    note: '',
    rating: null,
    status: '' as const,
    source: 'bangumi',
    bgmId: null,
    fetched: false,
    videoViewMode: 'list' as const,
    addedAt: Date.now(),
  }
  appData.folderMeta[folderPath] = { ...existing, ...meta }
  save()
}

export function setRoot(root: string): void {
  appData.root = root
  save()
}

export function markWatched(videoPath: string, folderPath: string): void {
  const fp = folderPath
  const vp = videoPath
  if (!appData.watched[fp]) appData.watched[fp] = []
  const list = appData.watched[fp]
  if (!list.includes(vp)) list.push(vp)

  // 级联更新 lastWatchedTime（沿目录树往上）
  const ts = Date.now() / 1000
  let p = fp
  const root = appData.root
  while (true) {
    appData.lastWatchedTime[p] = ts
    if (p === root) break
    const parent = path.dirname(p)
    if (parent === p) break
    p = parent
  }
  save()
}

let playbackSinceCheckpoint = 0

export function actualPlaybackTotal(): number {
  const total = appData.actualPlaybackMs ?? 0
  return Number.isSafeInteger(total) && total >= 0 ? total : 0
}

export function addActualPlaybackTime(elapsedMs: number): number {
  const total = actualPlaybackTotal()
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs <= 0 || elapsedMs > 2000) return total
  appData.actualPlaybackMs = Math.min(Number.MAX_SAFE_INTEGER, total + elapsedMs)
  playbackSinceCheckpoint += elapsedMs
  if (playbackSinceCheckpoint >= 15000) checkpointActualPlayback()
  return appData.actualPlaybackMs
}

export function checkpointActualPlayback(): void {
  if (!playbackSinceCheckpoint) return
  playbackSinceCheckpoint = 0
  save()
}

export function clearWatched(folderPath: string): void {
  appData.watched[folderPath] = []
  save()
}

export function togglePin(folderPath: string): boolean {
  const idx = appData.pinned.indexOf(folderPath)
  if (idx >= 0) {
    appData.pinned.splice(idx, 1)
    save()
    return false
  } else {
    appData.pinned.unshift(folderPath)
    save()
    return true
  }
}

export function toggleHide(folderPath: string): boolean {
  const idx = appData.hidden.indexOf(folderPath)
  if (idx >= 0) {
    appData.hidden.splice(idx, 1)
    save()
    return false
  } else {
    appData.hidden.push(folderPath)
    save()
    return true
  }
}

export function isPinned(fp: string): boolean {
  return appData.pinned.includes(fp)
}

export function isHidden(fp: string): boolean {
  return appData.hidden.includes(fp)
}

export function getWatched(folderPath: string): string[] {
  return appData.watched[folderPath] || []
}

/** Atomic target-only unmark: do not overwrite new progress from another event. */
export function unmarkWatchedFiles(folderPath: string, files: string[]): void {
  if (typeof folderPath !== 'string' || !Array.isArray(files)) return
  const normalize = (p: string) => process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p)
  const targets = new Set(files.filter(p => typeof p === 'string' && normalize(path.dirname(p)) === normalize(folderPath)).map(normalize))
  if (!targets.size) return
  let changed = false
  for (const key of Object.keys(appData.watched)) {
    if (normalize(key) !== normalize(folderPath)) continue
    const current = appData.watched[key]
    const updated = current.filter(p => !targets.has(normalize(p)))
    if (updated.length !== current.length) { appData.watched[key] = updated; changed = true }
  }
  if (changed) save()
}

export function setWatched(folderPath: string, videos: string[]): void {
  appData.watched[folderPath] = videos
  save()
}

export function getDuration(filePath: string): number | null {
  const v = appData.videoDurations[filePath]
  return v != null ? v : null
}

export function setDuration(filePath: string, seconds: number): void {
  appData.videoDurations[filePath] = seconds
  save()
}

export function recordAdded(folderPath: string): void {
  if (!(folderPath in appData.addedTime)) {
    appData.addedTime[folderPath] = Date.now() / 1000
  }
}

export function setSort(
  key: AppData['sortKey'],
  desc: boolean,
  key2: AppData['sortKey2'] = null,
  desc2: boolean = false,
): void {
  appData.sortKey = key
  appData.sortDesc = desc
  appData.sortKey2 = key2
  appData.sortDesc2 = desc2
  save()
}

export function batchTogglePin(paths: string[]): void {
  const allPinned = paths.every(p => appData.pinned.includes(p))
  if (allPinned) {
    appData.pinned = appData.pinned.filter(p => !paths.includes(p))
  } else {
    for (const p of paths) {
      if (!appData.pinned.includes(p)) appData.pinned.push(p)
    }
  }
  save()
}

export function batchToggleHide(paths: string[]): void {
  const allHidden = paths.every(p => appData.hidden.includes(p))
  if (allHidden) {
    appData.hidden = appData.hidden.filter(p => !paths.includes(p))
  } else {
    for (const p of paths) {
      if (!appData.hidden.includes(p)) appData.hidden.push(p)
    }
  }
  save()
}

export function batchClearWatched(paths: string[], looseVideos: string[] = []): void {
  for (const p of paths) appData.watched[p] = []
  const normalize = (p: string) => process.platform === "win32" ? path.normalize(p).toLowerCase() : path.normalize(p)
  const root = appData.root && normalize(appData.root)
  if (root && Array.isArray(looseVideos) && looseVideos.length) {
    const targets = new Set(looseVideos.filter(p => typeof p === "string" && normalize(path.dirname(p)) === root).map(normalize))
    for (const key of Object.keys(appData.watched)) {
      if (normalize(key) === root) appData.watched[key] = appData.watched[key].filter(p => !targets.has(normalize(p)))
    }
  }
  save()
}

export function batchSetStatus(paths: string[], status: string): void {
  for (const p of paths) {
    if (!appData.folderMeta[p]) {
      appData.folderMeta[p] = {
        path: p, name: '', desc: '', cover: '', link: '', note: '',
        rating: null, status: '' as const, source: 'bangumi', bgmId: null,
        fetched: false, videoViewMode: 'list', addedAt: Date.now(),
      }
    }
    appData.folderMeta[p].status = status as AnimeFolder['status']
  }
  save()
}

export function save(): void {
  debouncedSave()
}

export function flush(): void {
  debouncedSave.flush()
}

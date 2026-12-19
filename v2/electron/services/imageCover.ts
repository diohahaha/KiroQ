/** 图片库缓存与失败记忆；归档读取和图片缩放由独立进程执行。 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { thumbnailPath } from './thumbnail'
import { logCoverError } from './coverErrorLog'
import { debounce } from '../utils/debounce'
import type { ImageResourceKind } from '../../shared/types'
import { requestImageCover } from './archiveCoverClient'

export { MAX_ARCHIVE_SIZE, ABSOLUTE_MAX_SIZE } from './coverLimits'

/**
 * "解不开"的文件不要每次进文件夹都重新尝试一遍。
 * 之前的问题：某个压缩包加密/损坏，这次进文件夹尝试解压失败，下次再进这个
 * 文件夹（甚至只是切换筛选触发重新渲染）会原样再尝试一次同样耗时的解压，
 * 每次都要重新付一遍这个代价，体感就是"这个文件夹每次进去都卡"。
 * 用失败记录表（文件路径 → `${size}:${mtimeMs}` 指纹）：同一个文件大小和修改
 * 时间都没变过，说明还是那个解不开的文件，直接跳过。
 *
 * 之前只存在内存里、软件重启就清空，导致"每天第一次打开慢、进文件夹第一次
 * 慢第二次才快"——重启后这些解不开的文件又得重新解一遍。现在落盘到
 * userData/kiroq-cover-failures.json，重启后直接跳过，只有文件本身变了
 * （指纹对不上）才会重新尝试。
 */
const failedCache = new Map<string, string>() // filePath -> `${size}:${mtimeMs}` 指纹

function fingerprint(filePath: string): string | null {
  try {
    const st = fs.statSync(filePath)
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return null
  }
}

function failedCachePath(): string {
  return path.join(app.getPath('userData'), 'kiroq-cover-failures.json')
}

// 懒加载一次：首次用到失败记忆时才把上次落盘的记录读回内存
let failedCacheLoaded = false
function ensureFailedCacheLoaded(): void {
  if (failedCacheLoaded) return
  failedCacheLoaded = true
  try {
    const fp = failedCachePath()
    if (fs.existsSync(fp)) {
      const raw = JSON.parse(fs.readFileSync(fp, 'utf-8'))
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string') failedCache.set(k, v)
      }
    }
  } catch (e) {
    console.error('[imageCover] 封面失败记忆加载失败:', e)
  }
}

// 2 秒防抖落盘，避免批量失败时频繁写文件
const saveFailedCache = debounce(() => {
  try {
    const obj: Record<string, string> = {}
    for (const [k, v] of failedCache) obj[k] = v
    const fp = failedCachePath()
    const tmp = fp + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf-8')
    fs.renameSync(tmp, fp)
  } catch (e) {
    console.error('[imageCover] 封面失败记忆保存失败:', e)
  }
}, 2000)

/** 退出前强制把失败记忆写盘（跳过防抖延迟），main.ts 的 before-quit 里调用 */
export function flushCoverFailures(): void {
  saveFailedCache.flush()
}

function isKnownFailed(filePath: string): boolean {
  ensureFailedCacheLoaded()
  const fp = fingerprint(filePath)
  return fp != null && failedCache.get(filePath) === fp
}

function markFailed(filePath: string): void {
  ensureFailedCacheLoaded()
  const fp = fingerprint(filePath)
  if (fp) { failedCache.set(filePath, fp); saveFailedCache() }
}

/** 手动"重新获取封面"用：清掉这个文件的失败记忆，下次请求就会真的重新尝试 */
export function clearFailedCache(filePath: string): void {
  ensureFailedCacheLoaded()
  failedCache.delete(filePath)
  saveFailedCache()
}


const inFlight = new Map<string,{ force:boolean; task:Promise<string | null> }>()

async function generateOnce(sourcePath: string, kind: ImageResourceKind, coverId: string, force: boolean): Promise<string | null> {
  const output = thumbnailPath(coverId)
  if (!force) {
    try { if ((await fs.promises.stat(output)).size > 0) return output } catch { /* no cache yet */ }
    if (isKnownFailed(sourcePath)) return null
  }
  if (kind === 'video' || kind === 'other' || (kind === 'ebook' && !/\.epub$/i.test(sourcePath))) return null

  const temporary = output + '.cover-' + randomUUID() + '.tmp'
  try {
    const result = await requestImageCover({ source:sourcePath, kind, force, temporary })
    for (const warning of result.warnings) logCoverError(sourcePath,warning)
    if (result.status !== 'ok') {
      // Resource limits and worker interruptions are not evidence of a corrupt book/archive.
      if (result.status === 'none') markFailed(sourcePath)
      return null
    }
    await fs.promises.rename(temporary,output)
    if (force) clearFailedCache(sourcePath)
    return output
  } catch (error) {
    logCoverError(sourcePath,'封面缓存写入失败：'+String(error))
    return null
  } finally {
    await fs.promises.unlink(temporary).catch(() => {})
  }
}

/** Preserve the existing cache path and coalesce concurrent cards asking for the same cover. */
export function generateImageCover(sourcePath: string, kind: ImageResourceKind, coverId: string, force = false): Promise<string | null> {
  const active = inFlight.get(coverId)
  if (active) {
    if (!force || active.force) return active.task
    return active.task.then(() => generateImageCover(sourcePath,kind,coverId,true))
  }
  const task = generateOnce(sourcePath,kind,coverId,force).finally(() => { inFlight.delete(coverId) })
  inFlight.set(coverId,{ force, task })
  return task
}

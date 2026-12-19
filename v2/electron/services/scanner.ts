import { naturalSort } from '../../shared/sort'
/**
 * 库扫描服务：遍历目录，一次 scandir 返回子目录 + 视频文件。
 * 已核对旧版 core/data_manager.py scan_folder()
 */
import * as fs from 'fs'
import * as path from 'path'
import type { ScanResult } from '../../shared/types'
import { VIDEO_EXTENSIONS } from '../../shared/types'
import { recordAdded } from './store'

export async function scanFolderAsync(folder: string): Promise<ScanResult> {
  try {
    return scanFolder(folder, await fs.promises.readdir(folder, { withFileTypes: true }))
  } catch (error) {
    console.warn('Directory scan failed', folder, error)
    return { subdirs: [], videos: [], readFailed: true }
  }
}

export function scanFolder(folder: string, prefetched?: fs.Dirent[]): ScanResult {
  const subdirs: string[] = []
  const videos: string[] = []
  try {
    const entries = prefetched ?? fs.readdirSync(folder, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        subdirs.push(entry.name)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (VIDEO_EXTENSIONS.includes(ext as typeof VIDEO_EXTENSIONS[number])) {
          videos.push(entry.name)
        }
      }
    }
  } catch (e) {
    console.warn(`[scanner] scanFolder(${folder}):`, e)
    return { subdirs, videos, readFailed: true }
  }
  // 自然排序（数字部分按数值排序）
  subdirs.sort(naturalSort)
  videos.sort(naturalSort)
  return { subdirs, videos }
}

/** 扫描根目录并记录首次出现时间 */
export async function scanLibraryRoot(root: string): Promise<ScanResult> {
  const result = await scanFolderAsync(root)
  for (const d of result.subdirs) {
    const fp = path.join(root, d)
    recordAdded(fp)
  }
  return result
}

/**
 * 递归统计文件夹（含所有子文件夹）内的视频总数。
 * 用于首页进度条：如果只扫一层，按季/按话分子文件夹存放的番剧会被误判为
 * "总集数=0"，导致进度条因为 totalVideos>0 这个条件不成立而不显示。
 * maxDepth 防止极端目录结构（或软链接环）导致递归过深/卡死。
 */
export async function countVideosRecursive(folder: string, maxDepth = 6): Promise<{ count: number; empty: boolean }> {
  let count = 0
  let empty = false
  // Keep one directory read in flight per queue slot. Counting needs no sorted file list.
  async function visit(dir: string, depth: number) {
    if (depth <= 0) return
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) return
    const children: string[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) children.push(entry.name)
      else if (entry.isFile() && videoExtensions.has(path.extname(entry.name).toLowerCase())) count++
    }
    if (depth === maxDepth) {
      empty = !children.length && !count
      for (const child of children) recordAdded(path.join(dir, child))
    }
    if (depth > 1) {
      for (const child of children) await visit(path.join(dir, child), depth - 1)
    }
  }
  await visit(folder, maxDepth)
  return { count, empty }
}

const videoExtensions = new Set<string>(VIDEO_EXTENSIONS)

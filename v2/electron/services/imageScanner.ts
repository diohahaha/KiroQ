import { naturalSort } from '../../shared/sort'
/**
 * 图片库扫描服务：遍历目录，一次 scandir 返回子目录 + 图片/压缩包/电子书文件。
 * 结构对齐 electron/services/scanner.ts（视频库），独立实现不共用状态。
 */
import * as fs from 'fs'
import * as path from 'path'
import type { ImageScanResult } from '../../shared/types'
import { classifyImageResource } from '../../shared/types'
import { getImageData, recordImageAdded } from './imageStore'

export async function scanImageFolderAsync(folder: string): Promise<ImageScanResult> {
  try {
    return scanImageFolder(folder, await fs.promises.readdir(folder, { withFileTypes: true }))
  } catch (error) {
    console.warn('Directory scan failed', folder, error)
    return { subdirs: [], files: [], readFailed: true }
  }
}

export function scanImageFolder(folder: string, prefetched?: fs.Dirent[]): ImageScanResult {
  const subdirs: string[] = []
  const files: string[] = []
  try {
    const entries = prefetched ?? fs.readdirSync(folder, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        subdirs.push(entry.name)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (classifyImageResource(ext)) files.push(entry.name)
      }
    }
  } catch (e) {
    console.warn(`[imageScanner] scanImageFolder(${folder}):`, e)
    return { subdirs, files, readFailed: true }
  }
  subdirs.sort(naturalSort)
  files.sort(naturalSort)
  return { subdirs, files }
}

/**
 * 文件夹统计信息，给详情页筛选栏"共 N 项 · 大小"用。
 * 只统计直属项目（子文件夹本身算一项，不展开），大小只累加直属文件的体积——
 * 不递归进子文件夹去算总大小，避免文件夹套得深、树很大的时候这一步本身
 * 卡很久（每次进文件夹/每次删除刷新都要重新算一次）。子文件夹本身的大小
 * 不计入 totalSize，只在文件夹名后面用文字标注"含子文件夹"提醒一下。
 */
export interface ImageFolderStats {
  itemCount: number   // 直属子文件夹数 + 直属文件数
  totalSize: number   // 直属文件的总字节数（不含子文件夹内部）
  hasSubdirs: boolean // 有没有子文件夹（大小没把它们算进去，前端可以提示一下）
}

export function getFolderStats(folder: string): ImageFolderStats {
  const { subdirs, files } = scanImageFolder(folder)
  let totalSize = 0
  for (const f of files) {
    try { totalSize += fs.statSync(path.join(folder, f)).size } catch { /* 文件可能被移动/删除，跳过这一个 */ }
  }
  return { itemCount: subdirs.length + files.length, totalSize, hasSubdirs: subdirs.length > 0 }
}

/** 判断是否为有效图片文件夹（自动过滤：空文件夹 + 自定义关键词，不用视频库那套固定词表） */
export function isValidImageFolder(folderPath: string): boolean {
  const data = getImageData()
  const name = path.basename(folderPath).toLowerCase().trim()

  if (data.filterKeywords) {
    const kws = data.filterKeywords.split(',').map(k => k.trim().toLowerCase()).filter(Boolean)
    if (kws.includes(name)) return false
  }

  if (data.autoFilterEmpty) {
    const { subdirs, files } = scanImageFolder(folderPath)
    if (files.length === 0 && subdirs.length === 0) return false
  }
  return true
}

/** 扫描图片库根目录并记录首次出现时间 */
export async function scanImageLibraryRoot(root: string): Promise<ImageScanResult> {
  const result = await scanImageFolderAsync(root)
  for (const d of result.subdirs) {
    const fp = path.join(root, d)
    recordImageAdded(fp)
  }
  return result
}

/**
 * 找文件夹内可用作封面的候选文件列表（用于文件夹卡片本身的封面）。
 * 文件夹里没有直接文件时，往第一层子文件夹（按自然顺序）找，最多往下找 3 层，
 * 避免有的画集是「作品/Vol1/xxx.jpg」这种多套一层目录的情况找不到封面。
 *
 * 返回多个候选（而不是只返回第一个），是因为压缩包/epub 有可能解压失败
 * （加密、损坏、格式不支持），如果只给一个候选、这一个刚好解不开，
 * 整个文件夹封面就直接放弃了——明明后面的文件可能完全没问题。
 * 调用方（imageLibrary.ts）应该按顺序逐个尝试，直到有一个成功。
 *
 * 'other' 类型（未知格式、没有封面提取器）不作为候选，跳过。
 */
export function findRepresentativeFiles(folderPath: string, limit = 6, maxDepth = 3): string[] {
  const results: string[] = []
  function walk(folder: string, depth: number) {
    if (depth <= 0 || results.length >= limit) return
    const { subdirs, files } = scanImageFolder(folder)
    for (const f of files) {
      if (results.length >= limit) return
      const ext = path.extname(f).toLowerCase()
      if (classifyImageResource(ext) === 'other') continue
      results.push(path.join(folder, f))
    }
    for (const d of subdirs) {
      if (results.length >= limit) return
      walk(path.join(folder, d), depth - 1)
    }
  }
  walk(folderPath, maxDepth)
  return results
}

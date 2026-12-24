/**
 * Image Library IPC handlers
 * 镜像 electron/ipc/library.ts，但全部走独立的 imageStore/imageScanner/imageCover。
 */
import * as crypto from 'crypto'
import * as fs from 'fs'
import { ipcMain, BrowserWindow, shell, dialog } from 'electron'
import { IPC, classifyImageResource } from '../../shared/types'
import type { ImageAppData, ImageFolder, ImageTagDef } from '../../shared/types'
import {
  getImageData, setImageRoot, setImageMeta,
  toggleImagePin, toggleImageHide,
  batchToggleImagePin, batchToggleImageHide, purgeImageReferences, imageStorageStatus,
  setFolderTags, setFileTags,
  toggleFolderWatched, toggleFileWatched, recordOpened,
  saveTagDefs, saveImageFilter, setImageSort,
} from '../services/imageStore'
import { scanImageFolderAsync, scanImageLibraryRoot, scanImageFolder, findRepresentativeFiles, getFolderStats } from '../services/imageScanner'
import { generateImageCover, clearFailedCache, MAX_ARCHIVE_SIZE } from '../services/imageCover'
import { generateThumbnail, thumbnailExists, thumbnailPath } from '../services/thumbnail'
import { generatePdfCover } from '../services/pdfCover'
import { coverQueue, pdfQueue } from '../services/taskQueue'
import { openImageResource, openImageResourceWithTime } from '../services/imageOpener'
import { getLogFilePath, clearCoverErrorLog } from '../services/coverErrorLog'
import * as path from 'path'
import type { ImageResourceKind } from '../../shared/types'

/**
 * 统一的封面调度：按类型分流。
 * video 复用视频库现成的 ffmpeg 缩略图生成（走独立进程，不占用图片库那条
 * zip/epub 解压限流队列，两者互不影响）；other 没有封面提取器，直接跳过。
 * force=true：无视体积上限、无视失败记忆，强制重新尝试（"获取超大文件封面"按钮用）。
 */
async function generateCoverForAnyKind(filePath: string, kind: ImageResourceKind, hash: string, force = false): Promise<string | null> {
  if (kind === 'other') return null

  // 已经有缓存的封面文件，直接返回，不用进限流队列排队。
  // 之前这个检查分散写在每个分支里、而且压缩包/图片那条路径完全没做这个检查，
  // 导致哪怕文件早就有封面了，每次进文件夹还是要陪着一起排队等 coverQueue 的位置——
  // 文件夹里文件一多，光是"确认已有封面还在"这一步就会攒出没必要的延迟。
  // 统一提到最前面做一次，对所有类型都生效。
  const output = thumbnailPath(hash)
  if (!force && thumbnailExists(hash) && fs.statSync(output).size > 0) return hash

  if (kind === 'video') {
    // 尺寸和 imageCover.ts 的 THUMBNAIL_MAX_DIM(600) 对齐，保持卡片封面
    // 154:200 差不多的比例，兼顾缩放滑条拉到最大 + 高分屏不糊
    const result = await generateThumbnail(filePath, hash, 460, 600)
    return result ? hash : null
  }
  // PDF 归在 'ebook' 类型里（和 epub/txt 共用一个筛选分类），但渲染方式完全不同：
  // 走 pdftoppm 独立进程，不走下面 generateImageCover 那套同步 zip 解压逻辑。
  if (kind === 'ebook' && filePath.toLowerCase().endsWith('.pdf')) {
    const ok = await pdfQueue.run(() => generatePdfCover(filePath, output, force))
    return ok ? hash : null
  }
  const result = await coverQueue.run(() => generateImageCover(filePath, kind, hash, force))
  return result ? hash : null
}

export function registerImageLibraryIpc(mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC.IMAGE_DATA_GET, async (): Promise<ImageAppData> => {
    return getImageData()
  })

  ipcMain.handle(IPC.IMAGE_DATA_SET_ROOT, async (_e, root: string) => {
    setImageRoot(root)
    return getImageData()
  })

  ipcMain.handle(IPC.IMAGE_DATA_UPDATE_META, async (_e, folderPath: string, partial: Partial<ImageFolder>) => {
    setImageMeta(folderPath, partial)
  })

  ipcMain.handle(IPC.IMAGE_DATA_TOGGLE_PIN, async (_e, folderPath: string) => toggleImagePin(folderPath))
  ipcMain.handle(IPC.IMAGE_DATA_TOGGLE_HIDE, async (_e, folderPath: string) => toggleImageHide(folderPath))
  ipcMain.handle(IPC.IMAGE_DATA_TOGGLE_ALL_PIN, async (_e, paths: string[]) => batchToggleImagePin(paths))
  ipcMain.handle(IPC.IMAGE_DATA_TOGGLE_ALL_HIDE, async (_e, paths: string[]) => batchToggleImageHide(paths))

  ipcMain.handle(IPC.IMAGE_DATA_SET_FOLDER_TAGS, async (_e, folderPath: string, tags: string[]) => {
    setFolderTags(folderPath, tags)
  })
  ipcMain.handle(IPC.IMAGE_DATA_SET_FILE_TAGS, async (_e, filePath: string, tags: string[]) => {
    setFileTags(filePath, tags)
  })
  ipcMain.handle(IPC.IMAGE_DATA_TOGGLE_FOLDER_WATCHED, async (_e, folderPath: string) => toggleFolderWatched(folderPath))
  ipcMain.handle(IPC.IMAGE_DATA_TOGGLE_FILE_WATCHED, async (_e, filePath: string, folderPath: string) =>
    toggleFileWatched(filePath, folderPath))

  ipcMain.handle(IPC.IMAGE_DATA_SAVE_TAG_DEFS, async (_e, defs: ImageTagDef[]) => saveTagDefs(defs))
  ipcMain.handle(IPC.IMAGE_DATA_SAVE_FILTER, async (_e, partial: Partial<ImageAppData>) =>
    saveImageFilter(partial as any))

  ipcMain.handle('imageData:setSort', async (
    _e,
    sortKey: ImageAppData['sortKey'],
    sortDesc: boolean,
    sortKey2: ImageAppData['sortKey2'],
    sortDesc2: boolean,
  ) => {
    setImageSort(sortKey, sortDesc, sortKey2 ?? null, !!sortDesc2)
  })

  // Never fall back to permanent deletion, including folders and drives without a Recycle Bin.
  ipcMain.handle(IPC.IMAGE_DATA_BATCH_DELETE, async (event, paths: string[], confirmed?: unknown) => {
    const root = getImageData().root
    if (!Array.isArray(paths) || !root || !path.isAbsolute(root) || paths.length === 0 || imageStorageStatus() === 'blocked') return []
    const underRoot = (base: string, candidate: string, allowRoot = false) => {
      const rel = path.relative(base, candidate)
      return rel ? !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) : allowRoot
    }
    const targets = Array.from(new Set(paths)).filter(p => typeof p === 'string' && path.isAbsolute(p) && underRoot(root, p))
    if (!targets.length) return []
    const realRoot = await fs.promises.realpath(root).catch(() => null)
    if (!realRoot) return []
    const inAppConfirmed = confirmed === true && event?.sender === mainWindow.webContents &&
      event?.senderFrame === mainWindow.webContents?.mainFrame && !!event?.senderFrame
    if (!inAppConfirmed) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '移入回收站',
        message: targets.length === 1 ? path.basename(targets[0]) : '已选 ' + targets.length + ' 项',
        detail: '不能移入的项目会保留原处。',
        buttons: ['取消', '移入回收站'], defaultId: 0, cancelId: 0,
      })
      if (response !== 1) return []
    }
    if (getImageData().root !== root || imageStorageStatus() === 'blocked') return []

    const results: string[] = []
    for (const p of targets) {
      try {
        const absolute = path.resolve(p)
        const realParent = await fs.promises.realpath(path.dirname(absolute))
        if (getImageData().root !== root || imageStorageStatus() === 'blocked') break
        if (!underRoot(realRoot, realParent, true)) continue
        await shell.trashItem(absolute)
        results.push(p)
      } catch (e) { console.warn('[imageLibrary] trash failed:', p, e) }
    }
    if (results.length && getImageData().root === root) purgeImageReferences(results)
    if (results.length !== targets.length) {
      void dialog.showMessageBox(mainWindow, { type: 'info', title: '部分项目未移入回收站',
        message: (targets.length - results.length) + ' 项未能移入回收站。KiroQ 没有永久删除这些项目。' }).catch(() => {})
    }
    return results
  })

  ipcMain.handle(IPC.IMAGE_LIBRARY_SCAN, async (_e, root: string) => {
    return scanImageLibraryRoot(root)
  })

  // 详情页扫描单个文件夹（子文件夹 + 图片/压缩包/电子书文件）
  ipcMain.handle('imageLibrary:scanFolder', async (_e, folderPath: string) => {
    return scanImageFolderAsync(folderPath)
  })

  // 详情页筛选栏用：这个文件夹直属有多少项、直属文件总共多大（不递归子文件夹，见 imageScanner.ts 注释）
  ipcMain.handle('imageLibrary:getFolderStats', async (_e, folderPath: string) => {
    return getFolderStats(folderPath)
  })

  // 生成/读取封面：图片直接读原图，压缩包/epub 提取首图，视频复用 ffmpeg 缩略图，
  // 其他未知类型直接跳过（前端通用文件图标兜底，不会因为没封面就不显示这个文件）。
  ipcMain.handle(IPC.IMAGE_LIBRARY_GET_COVER, async (_e, filePath: string) => {
    const ext = path.extname(filePath)
    const kind = classifyImageResource(ext)
    // 图片文件直接用原图（kiroq://cover/），不需要生成缩略图缓存。
    // 只有需要"提取"的类型（压缩包/视频/PDF）才走缓存。
    if (kind === 'image') return filePath
    const hash = crypto.createHash('md5').update(filePath).digest('hex')
    return generateCoverForAnyKind(filePath, kind, hash)
  })

  // 打开文件：viewerPath 由前端传入(渲染进程读 useSettingsStore)，为空则系统默认，同时记录最近打开时间
  ipcMain.handle(IPC.IMAGE_LIBRARY_OPEN_FILE, async (_e, filePath: string, viewerPath: string | null) =>
    openImageResource(filePath, viewerPath))

  ipcMain.handle(IPC.IMAGE_LIBRARY_OPEN_FILE_TIMED, async (_e, filePath: string, viewerPath: string | null) =>
    openImageResourceWithTime(filePath, viewerPath))

  // Internal navigation only: no external shell action and no record for an invalid target.
  ipcMain.handle(IPC.IMAGE_LIBRARY_RECORD_FOLDER_VISIT, async (_e, parent: string, target: string) => {
    const root = getImageData().root
    if (!root || typeof parent !== 'string' || typeof target !== 'string' ||
        !path.isAbsolute(root) || !path.isAbsolute(parent) || !path.isAbsolute(target)) return null
    const child = path.relative(parent,target)
    const scope = path.relative(root,target)
    if (!child || child === '..' || child.includes(path.sep) || path.isAbsolute(child) ||
        !scope || scope === '..' || scope.startsWith('..'+path.sep) || path.isAbsolute(scope)) return null
    try {
      if (!(await fs.promises.lstat(target)).isDirectory() || getImageData().root !== root) return null
      return recordOpened(target)
    } catch { return null }
  })

  // 打开封面失败日志所在文件夹（日志文件本身可能还不存在，没失败过就没有这个文件，
  // 用 showItemInFolder 打开所在目录比直接打开文件更稳妥）
  ipcMain.handle(IPC.IMAGE_LIBRARY_OPEN_ERROR_LOG, async () => {
    shell.showItemInFolder(getLogFilePath())
  })

  // 清空封面失败日志——日志是一直追加写的，攒久了翻起来太费劲，给个手动清空入口
  ipcMain.handle('imageLibrary:clearErrorLog', async () => {
    clearCoverErrorLog()
  })

  // 清空缩略图缓存目录（视频缩略图 + 图片库封面共用同一个缓存目录）。
  // 用来在改了缩略图生成尺寸之后，让所有缓存重新按新尺寸生成一遍，
  // 不然旧缓存会一直是改之前的小尺寸，放大滑条拉大看还是糊的。
  ipcMain.handle('imageLibrary:clearThumbnailCache', async () => {
    const dir = path.dirname(thumbnailPath('probe'))
    let deleted = 0
    try {
      const files = fs.readdirSync(dir)
      for (const f of files) {
        try { fs.unlinkSync(path.join(dir, f)); deleted++ } catch { /* 单个文件删不掉就跳过 */ }
      }
    } catch { /* 目录本来就不存在，忽略 */ }

    // 图片库文件夹记的封面 hash 引用也要一起清掉，不然会指向已经被删除的缓存文件，
    // 卡片直接显示裂图，要等下次手动"重新获取封面"才会恢复——干脆这里一并清空，
    // 下次进首页/详情页会自动重新探测生成。
    const data = getImageData()
    for (const fp of Object.keys(data.folderMeta)) {
      if (data.folderMeta[fp].cover) setImageMeta(fp, { cover: '' })
    }

    return { deleted }
  })

  // 获取缩略图缓存目录总大小（字节），给设置弹窗实时看当前缓存占用多少磁盘
  ipcMain.handle('imageLibrary:getCacheSize', async () => {
    const dir = path.dirname(thumbnailPath('probe'))
    let total = 0
    try {
      const files = fs.readdirSync(dir)
      for (const f of files) {
        try { total += fs.statSync(path.join(dir, f)).size } catch { /* skip */ }
      }
    } catch { /* 目录还没创建 */ }
    return total
  })

  // 在资源管理器中打开缩略图缓存目录
  ipcMain.handle('imageLibrary:openCacheFolder', async () => {
    const dir = path.dirname(thumbnailPath('probe'))
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      shell.openPath(dir)
    } catch { /* ignore */ }
  })

  // 找出这个文件夹里"因为超过体积上限被自动跳过"的候选文件（压缩包/电子书 且 超过阈值 且 还没封面缓存），
  // 给"⚡ 获取超大文件封面"按钮用，只返回文件名列表，真正生成封面走下面的 regenerateCover 逐个调用。
  ipcMain.handle('imageLibrary:getOversizedFiles', async (_e, folderPath: string) => {
    const { files } = scanImageFolder(folderPath)
    const result: string[] = []
    for (const f of files) {
      const ext = path.extname(f)
      const kind = classifyImageResource(ext)
      if (kind !== 'archive' && kind !== 'ebook') continue
      const filePath = path.join(folderPath, f)
      let size = 0
      try { size = fs.statSync(filePath).size } catch { continue }
      if (size <= MAX_ARCHIVE_SIZE) continue
      const hash = crypto.createHash('md5').update(filePath).digest('hex')
      if (thumbnailExists(hash)) continue // 已经有封面了，不用重新处理
      result.push(f)
    }
    return result
  })

  // 强制重新获取单个文件的封面：无视体积上限、无视失败记忆，清掉旧缓存重新来一次。
  // "获取超大文件封面"按钮和右键菜单"重新获取封面"都走这个。
  ipcMain.handle('imageLibrary:regenerateCover', async (_e, filePath: string) => {
    const ext = path.extname(filePath)
    const kind = classifyImageResource(ext)
    const hash = crypto.createHash('md5').update(filePath).digest('hex')
    try { fs.unlinkSync(thumbnailPath(hash)) } catch { /* 本来就没有缓存文件，忽略 */ }
    clearFailedCache(filePath)
    return generateCoverForAnyKind(filePath, kind, hash, true)
  })

  // 文件夹卡片强制重新获取封面：清掉旧记录，重新走候选查找+强制重试流程
  ipcMain.handle('imageLibrary:regenerateFolderCover', async (_e, folderPath: string) => {
    const data = getImageData()
    const oldHash = data.folderMeta[folderPath]?.cover
    if (oldHash) { try { fs.unlinkSync(thumbnailPath(oldHash)) } catch { /* 忽略 */ } }
    setImageMeta(folderPath, { cover: '' })

    const candidates = findRepresentativeFiles(folderPath, 6)
    for (const rep of candidates) {
      const ext = path.extname(rep)
      const kind = classifyImageResource(ext)
      const hash = crypto.createHash('md5').update(rep).digest('hex')
      try { fs.unlinkSync(thumbnailPath(hash)) } catch { /* 忽略 */ }
      clearFailedCache(rep)
      const result = await generateCoverForAnyKind(rep, kind, hash, true)
      if (result) {
        setImageMeta(folderPath, { cover: hash })
        return hash
      }
    }
    return null
  })

  // 文件夹卡片本身的封面：优先用已存的 folderMeta.cover，没有则挑几个候选文件
  // 依次尝试（有的解不开就换下一个），成功了就持久化，全部失败才真的没有封面。
  ipcMain.handle('imageLibrary:getFolderCover', async (_e, folderPath: string) => {
    const data = getImageData()
    const existing = data.folderMeta[folderPath]?.cover
    if (existing) return existing

    const candidates = findRepresentativeFiles(folderPath, 6)
    for (const rep of candidates) {
      const ext = path.extname(rep)
      const kind = classifyImageResource(ext)
      const hash = crypto.createHash('md5').update(rep).digest('hex')
      const result = await generateCoverForAnyKind(rep, kind, hash)
      if (result) {
        setImageMeta(folderPath, { cover: hash })
        return hash
      }
    }
    return null
  })
}

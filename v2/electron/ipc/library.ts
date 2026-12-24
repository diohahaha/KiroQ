/**
 * Library + Data IPC handlers
 */
import { ipcMain, BrowserWindow } from 'electron'
import { IPC } from '../../shared/types'
import { readFileSizes } from '../services/fileSizes'
import type { AppData, AnimeFolder } from '../../shared/types'
import {
  getData, setMeta, setRoot,
  markWatched, clearWatched, unmarkWatchedFiles, togglePin, toggleHide,
  getDuration, setDuration, setWatched,
  batchTogglePin, batchToggleHide, batchClearWatched, batchSetStatus,
  setSort,
} from '../services/store'
import { scanLibraryRoot, countVideosRecursive } from '../services/scanner'
import { probeVideo } from '../services/ffprobe'
import { getVideoThumbnail } from '../services/thumbnail'
import { scanQueue } from '../services/taskQueue'

export function registerLibraryIpc(_mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC.DATA_GET, async (): Promise<AppData> => {
    return getData()
  })

  ipcMain.handle(IPC.DATA_SET_ROOT, async (_e, root: string) => {
    setRoot(root)
    return getData()
  })

  ipcMain.handle(IPC.DATA_UPDATE_META, async (_e, folderPath: string, partial: Partial<AnimeFolder>) => {
    setMeta(folderPath, partial)
  })

  ipcMain.handle(IPC.DATA_MARK_WATCHED, async (_e, videoPath: string, folderPath: string) => {
    markWatched(videoPath, folderPath)
  })

  ipcMain.handle('data:setWatched', async (_e, folderPath: string, videos: string[]) => {
    setWatched(folderPath, videos)
  })

  ipcMain.handle('data:unmarkWatchedFiles', (_e, folderPath: string, files: string[]) =>
    unmarkWatchedFiles(folderPath, files),
  )

  ipcMain.handle(IPC.DATA_CLEAR_WATCHED, async (_e, folderPath: string) => {
    clearWatched(folderPath)
  })

  ipcMain.handle(IPC.DATA_TOGGLE_PIN, async (_e, folderPath: string) => {
    return togglePin(folderPath)
  })

  ipcMain.handle(IPC.DATA_TOGGLE_HIDE, async (_e, folderPath: string) => {
    return toggleHide(folderPath)
  })

  ipcMain.handle(IPC.DATA_TOGGLE_ALL_PIN, async (_e, paths: string[]) => {
    batchTogglePin(paths)
  })

  ipcMain.handle(IPC.DATA_TOGGLE_ALL_HIDE, async (_e, paths: string[]) => {
    batchToggleHide(paths)
  })

  ipcMain.handle(IPC.DATA_BATCH_CLEAR, async (_e, paths: string[], looseVideos: string[] = []) => {
    batchClearWatched(paths, looseVideos)
  })

  ipcMain.handle(IPC.DATA_BATCH_STATUS, async (_e, paths: string[], status: string) => {
    batchSetStatus(paths, status)
  })

  ipcMain.handle(IPC.DATA_SET_SORT, async (
    _e,
    key: AppData['sortKey'],
    desc: boolean,
    key2: AppData['sortKey2'],
    desc2: boolean,
  ) => {
    setSort(key, desc, key2 ?? null, !!desc2)
  })

  ipcMain.handle(IPC.LIBRARY_SCAN, async (_e, root: string) => {
    return scanLibraryRoot(root)
  })

  ipcMain.handle(IPC.LIBRARY_GET_FILE_SIZES, (_e, directory: unknown, names: unknown) =>
    readFileSizes(directory, names),
  )

  // 递归统计某个文件夹（含所有子文件夹）内的视频总数，用于首页进度条。
  // 之前 LibraryPage 用的是浅层 scanFolder().videos.length，按季/按话分子文件夹
  // 的番剧会被算成总集数=0，导致进度条条件 totalVideos>0 不成立、不显示。
  //
  // One asynchronous traversal returns both the shallow empty flag and recursive count.
  ipcMain.handle(IPC.LIBRARY_COUNT_VIDEOS, async (_e, folderPath: string) => {
    return scanQueue.run(() => countVideosRecursive(folderPath))
  })

  ipcMain.handle(IPC.LIBRARY_GET_DURATION, async (_e, filePath: string) => {
    const cached = getDuration(filePath)
    if (cached != null) return cached
    const result = await probeVideo(filePath)
    if (result.durationSec != null) {
      setDuration(filePath, result.durationSec)
    }
    return result
  })

  // Resolve only after the final video JPEG exists. Concurrent callers await the same task.
  ipcMain.handle(IPC.LIBRARY_GET_THUMBNAIL, (_e, videoPath: string, w: number, h: number) =>
    getVideoThumbnail(videoPath, w, h),
  )
}

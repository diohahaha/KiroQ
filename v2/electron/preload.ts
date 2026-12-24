/**
 * Preload script：contextBridge 暴露 window.api
 */
import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/types'
import type {
  AppData, AppSettings, AnimeFolder, ScanResult, ContextMenuItem,
  ImageAppData, ImageFolder, ImageScanResult, ImageTagDef,
} from '../shared/types'

const api = {
  // Data
  getData: (): Promise<AppData> =>
    ipcRenderer.invoke(IPC.DATA_GET),
  setRoot: (root: string): Promise<AppData> =>
    ipcRenderer.invoke(IPC.DATA_SET_ROOT, root),
  updateMeta: (folderPath: string, partial: Partial<AnimeFolder>): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_UPDATE_META, folderPath, partial),
  markWatched: (videoPath: string, folderPath: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_MARK_WATCHED, videoPath, folderPath),
  unmarkWatchedFiles: (folderPath: string, files: string[]): Promise<void> =>
    ipcRenderer.invoke('data:unmarkWatchedFiles', folderPath, files),
  clearWatched: (folderPath: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_CLEAR_WATCHED, folderPath),
  togglePin: (folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.DATA_TOGGLE_PIN, folderPath),
  toggleHide: (folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.DATA_TOGGLE_HIDE, folderPath),
  toggleAllPin: (paths: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_TOGGLE_ALL_PIN, paths),
  toggleAllHide: (paths: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_TOGGLE_ALL_HIDE, paths),
  batchClear: (paths: string[], looseVideos?: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_BATCH_CLEAR, paths, looseVideos),
  batchSetStatus: (paths: string[], status: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_BATCH_STATUS, paths, status),
  setSort: (
    sortKey: AppData['sortKey'],
    sortDesc: boolean,
    sortKey2: AppData['sortKey2'],
    sortDesc2: boolean,
  ): Promise<void> =>
    ipcRenderer.invoke(IPC.DATA_SET_SORT, sortKey, sortDesc, sortKey2, sortDesc2),

  // Library（支持扫描任意目录）
  scanFolder: (folder: string): Promise<ScanResult> =>
    ipcRenderer.invoke(IPC.LIBRARY_SCAN, folder),
  getFileSizes: (directory: string, names: string[]): Promise<Record<string, number>> =>
    ipcRenderer.invoke(IPC.LIBRARY_GET_FILE_SIZES, directory, names),
  countVideos: (folderPath: string): Promise<{ count: number; empty: boolean }> =>
    ipcRenderer.invoke(IPC.LIBRARY_COUNT_VIDEOS, folderPath),
  getDuration: (filePath: string): Promise<any> =>
    ipcRenderer.invoke(IPC.LIBRARY_GET_DURATION, filePath),
  getThumbnail: (videoPath: string, w: number, h: number): Promise<string | null> =>
    ipcRenderer.invoke(IPC.LIBRARY_GET_THUMBNAIL, videoPath, w, h),
  // 额外数据操作
  setWatched: (folderPath: string, videos: string[]): Promise<void> =>
    ipcRenderer.invoke('data:setWatched', folderPath, videos),

  // Settings
  getSettings: (): Promise<AppSettings | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_GET),
  pickFolder: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_FOLDER),
  pickPlayer: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_PLAYER),
  pickImage: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_IMAGE),
  pickBgImage: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_BG_IMAGE),
  pickBgFolder: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_BG_FOLDER),
  wallpaperAccent: (file: string): Promise<string | null> => ipcRenderer.invoke('settings:wallpaperAccent', file),
  listImagesInFolder: (folderPath: string): Promise<string[]> =>
    ipcRenderer.invoke(IPC.SETTINGS_LIST_IMAGES_IN_FOLDER, folderPath),
  pickImageViewer: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_IMAGE_VIEWER),
  pickEbookViewer: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SETTINGS_PICK_EBOOK_VIEWER),

  // Splash
  pickSplashImage: (): Promise<string | null> =>
    ipcRenderer.invoke('settings:pickSplashImage'),
  pickSplashFolder: (): Promise<string | null> =>
    ipcRenderer.invoke('settings:pickSplashFolder'),
  saveSplashConfig: (cfg: { mode: string; path: string | null }): Promise<void> =>
    ipcRenderer.invoke('settings:saveSplashConfig', cfg),

  // Player
  launchPlayer: (videoPath: string, folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.PLAYER_LAUNCH, videoPath, folderPath),
  onPlayerTitleChanged: (cb: (title: string) => void): (() => void) => {
    const h = (_e: any, title: string) => cb(title)
    ipcRenderer.on(IPC.PLAYER_TITLE_CHANGED, h)
    return () => ipcRenderer.removeListener(IPC.PLAYER_TITLE_CHANGED, h)
  },
  onActualPlayback: (cb: (totalMs: number) => void): (() => void) => {
    const h = (_e: unknown, total: number) => cb(total)
    ipcRenderer.on(IPC.PLAYER_PLAYBACK_ELAPSED, h)
    return () => ipcRenderer.removeListener(IPC.PLAYER_PLAYBACK_ELAPSED, h)
  },
  onPlayerClosed: (cb: () => void): (() => void) => {
    const h = () => cb()
    ipcRenderer.on('player:closed', h)
    return () => ipcRenderer.removeListener('player:closed', h)
  },

  // Bangumi
  bangumiSearch: (keyword: string): Promise<any[]> =>
    ipcRenderer.invoke(IPC.BANGUMI_SEARCH, keyword),
  bangumiGetSubject: (subjectId: number): Promise<any> =>
    ipcRenderer.invoke(IPC.BANGUMI_GET_SUBJECT, subjectId),
  bangumiDownloadCover: (url: string, saveDir: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.BANGUMI_DOWNLOAD_COVER, url, saveDir),
  genericFetchJson: (url: string): Promise<any> =>
    ipcRenderer.invoke('generic:fetchJson', url),

  // Shell
  openFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke(IPC.SHELL_OPEN_FOLDER, filePath),
  deleteFile: (filePath: string, confirmed?: true): Promise<boolean> =>
    ipcRenderer.invoke(IPC.SHELL_DELETE_FILE, filePath, confirmed),

  // Context Menu
  showContextMenu: (items: ContextMenuItem[]): Promise<string | null> =>
    ipcRenderer.invoke(IPC.WINDOW_CONTEXT_MENU, items),

  // ── 图片库 ──
  imageGetData: (): Promise<ImageAppData> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_GET),
  imageSetRoot: (root: string): Promise<ImageAppData> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_SET_ROOT, root),
  imageUpdateMeta: (folderPath: string, partial: Partial<ImageFolder>): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_UPDATE_META, folderPath, partial),
  imageTogglePin: (folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_TOGGLE_PIN, folderPath),
  imageToggleHide: (folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_TOGGLE_HIDE, folderPath),
  imageBatchTogglePin: (paths: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_TOGGLE_ALL_PIN, paths),
  imageBatchToggleHide: (paths: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_TOGGLE_ALL_HIDE, paths),
  imageBatchDelete: (paths: string[], confirmed?: true): Promise<string[]> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_BATCH_DELETE, paths, confirmed),
  imageSetFolderTags: (folderPath: string, tags: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_SET_FOLDER_TAGS, folderPath, tags),
  imageSetFileTags: (filePath: string, tags: string[]): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_SET_FILE_TAGS, filePath, tags),
  imageToggleFolderWatched: (folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_TOGGLE_FOLDER_WATCHED, folderPath),
  imageToggleFileWatched: (filePath: string, folderPath: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_TOGGLE_FILE_WATCHED, filePath, folderPath),
  imageSaveTagDefs: (defs: ImageTagDef[]): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_SAVE_TAG_DEFS, defs),
  imageSaveFilter: (partial: Partial<Pick<ImageAppData, 'autoFilterEmpty' | 'filterKeywords' | 'typeFilter'>>): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_DATA_SAVE_FILTER, partial),
  imageSetSort: (
    sortKey: ImageAppData['sortKey'],
    sortDesc: boolean,
    sortKey2: ImageAppData['sortKey2'],
    sortDesc2: boolean,
  ): Promise<void> =>
    ipcRenderer.invoke('imageData:setSort', sortKey, sortDesc, sortKey2, sortDesc2),
  imageScanRoot: (root: string): Promise<ImageScanResult> =>
    ipcRenderer.invoke(IPC.IMAGE_LIBRARY_SCAN, root),
  imageScanFolder: (folderPath: string): Promise<ImageScanResult> =>
    ipcRenderer.invoke('imageLibrary:scanFolder', folderPath),
  imageGetCover: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.IMAGE_LIBRARY_GET_COVER, filePath),
  imageGetFolderCover: (folderPath: string): Promise<string | null> =>
    ipcRenderer.invoke('imageLibrary:getFolderCover', folderPath),
  imageGetFolderStats: (folderPath: string): Promise<{ itemCount: number; totalSize: number; hasSubdirs: boolean }> =>
    ipcRenderer.invoke('imageLibrary:getFolderStats', folderPath),
  imageOpenFile: (filePath: string, viewerPath: string | null): Promise<boolean> =>
    ipcRenderer.invoke(IPC.IMAGE_LIBRARY_OPEN_FILE, filePath, viewerPath),
  imageOpenFileWithTime: (filePath: string, viewerPath: string | null): Promise<number | null> =>
    ipcRenderer.invoke(IPC.IMAGE_LIBRARY_OPEN_FILE_TIMED, filePath, viewerPath),
  imageRecordFolderVisit: (parent: string, target: string): Promise<number | null> =>
    ipcRenderer.invoke(IPC.IMAGE_LIBRARY_RECORD_FOLDER_VISIT, parent, target),
  imageOpenErrorLog: (): Promise<void> =>
    ipcRenderer.invoke(IPC.IMAGE_LIBRARY_OPEN_ERROR_LOG),
  imageClearErrorLog: (): Promise<void> =>
    ipcRenderer.invoke('imageLibrary:clearErrorLog'),
  imageClearThumbnailCache: (): Promise<{ deleted: number }> =>
    ipcRenderer.invoke('imageLibrary:clearThumbnailCache'),
  imageGetCacheSize: (): Promise<number> =>
    ipcRenderer.invoke('imageLibrary:getCacheSize'),
  imageOpenCacheFolder: (): Promise<void> =>
    ipcRenderer.invoke('imageLibrary:openCacheFolder'),
  imageGetOversizedFiles: (folderPath: string): Promise<string[]> =>
    ipcRenderer.invoke('imageLibrary:getOversizedFiles', folderPath),
  imageRegenerateCover: (filePath: string): Promise<string | null> =>
    ipcRenderer.invoke('imageLibrary:regenerateCover', filePath),
  imageRegenerateFolderCover: (folderPath: string): Promise<string | null> =>
    ipcRenderer.invoke('imageLibrary:regenerateFolderCover', folderPath),
}

contextBridge.exposeInMainWorld('api', api)
export type KiroqApi = typeof api

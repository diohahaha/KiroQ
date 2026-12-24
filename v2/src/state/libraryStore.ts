/**
 * 番剧库状态 — 匹配旧版 DataManager 结构
 */
import { create } from 'zustand'
import type { AppData, AnimeFolder, ScanResult, SortKey } from '@shared/types'

interface LibraryState {
  data: AppData
  loaded: boolean

  load: () => Promise<void>
  refresh: () => Promise<void>

  setRoot: (root: string) => Promise<void>
  updateMeta: (fp: string, partial: Partial<AnimeFolder>) => Promise<void>
  markWatched: (videoPath: string, folderPath: string) => Promise<void>
  clearWatched: (folderPath: string) => Promise<void>
  togglePin: (fp: string) => Promise<boolean>
  toggleHide: (fp: string) => Promise<boolean>

  // 批量操作
  toggleAllPin: (paths: string[]) => Promise<void>
  toggleAllHide: (paths: string[]) => Promise<void>
  batchClear: (paths: string[], looseVideos?: string[]) => Promise<void>
  batchSetStatus: (paths: string[], status: string) => Promise<void>

  // 排序
  setSort: (key: SortKey, desc: boolean, key2?: SortKey | null, desc2?: boolean) => void

  // 扫描
  scanFolder: (root: string) => Promise<ScanResult>
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  data: {
    version: 1, root: '', watched: {}, folderMeta: {},
    sortKey: 'name', sortDesc: false, sortKey2: null, sortDesc2: false,
    lastWatchedTime: {}, addedTime: {}, pinned: [], hidden: [],
    videoDurations: {},
  },
  loaded: false,

  load: async () => {
    const data = await window.api.getData()
    set({ data, loaded: true })
  },

  refresh: async () => {
    const data = await window.api.getData()
    set({ data })
  },

  setRoot: async (root: string) => {
    const data = await window.api.setRoot(root)
    set({ data })
  },

  updateMeta: async (fp, partial) => {
    // 先本地合并，避免每次编辑/改标签都重新拉整个 AppData 导致整页闪一下
    set(s => {
      const base: AnimeFolder = s.data.folderMeta[fp] || {
        path: fp,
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
      return {
        data: {
          ...s.data,
          folderMeta: {
            ...s.data.folderMeta,
            [fp]: { ...base, ...partial, path: fp },
          },
        },
      }
    })
    await window.api.updateMeta(fp, partial)
  },

  markWatched: async (videoPath, folderPath) => {
    const now = Date.now() / 1000
    set(s => {
      const current = s.data.watched[folderPath] || []
      const nextList = current.includes(videoPath) ? current : [...current, videoPath]
      return {
        data: {
          ...s.data,
          watched: { ...s.data.watched, [folderPath]: nextList },
          lastWatchedTime: { ...s.data.lastWatchedTime, [folderPath]: now },
        },
      }
    })
    await window.api.markWatched(videoPath, folderPath)
  },

  clearWatched: async (folderPath) => {
    set(s => {
      const watched = { ...s.data.watched }
      delete watched[folderPath]
      return { data: { ...s.data, watched } }
    })
    await window.api.clearWatched(folderPath)
  },

  togglePin: async (fp) => {
    const result = await window.api.togglePin(fp)
    set(s => {
      const has = s.data.pinned.includes(fp)
      const pinned = result
        ? (has ? s.data.pinned : [fp, ...s.data.pinned])
        : s.data.pinned.filter(p => p !== fp)
      return { data: { ...s.data, pinned } }
    })
    return result
  },

  toggleHide: async (fp) => {
    const result = await window.api.toggleHide(fp)
    set(s => {
      const has = s.data.hidden.includes(fp)
      const hidden = result
        ? (has ? s.data.hidden : [...s.data.hidden, fp])
        : s.data.hidden.filter(p => p !== fp)
      return { data: { ...s.data, hidden } }
    })
    return result
  },

  toggleAllPin: async (paths) => {
    await window.api.toggleAllPin(paths)
    get().refresh()
  },

  toggleAllHide: async (paths) => {
    await window.api.toggleAllHide(paths)
    get().refresh()
  },

  batchClear: async (paths, looseVideos) => {
    await window.api.batchClear(paths, looseVideos)
    await get().refresh()
  },

  batchSetStatus: async (paths, status) => {
    await window.api.batchSetStatus(paths, status)
    get().refresh()
  },

  setSort: (key, desc, key2 = null, desc2 = false) => {
    set(s => ({
      data: { ...s.data, sortKey: key, sortDesc: desc, sortKey2: key2, sortDesc2: desc2 },
    }))
    // 持久化，重启后保留排序方式
    window.api.setSort?.(key, desc, key2, desc2).catch(() => {})
  },

  scanFolder: async (root) => {
    return window.api.scanFolder(root)
  },
}))

import { compareNames } from '@shared/sort'
/**
 * 库主页 — 已核对旧版 main.py _show_root()
 */
import { useState, useCallback, useEffect, useMemo, useRef, useDeferredValue } from 'react'
import { AnimeGrid } from '@/components/grid/AnimeGrid'
import { useLibraryStore } from '@/state/libraryStore'
import { useSettingsStore } from '@/state/settingsStore'
import { useNavigationStore } from '@/state/navigationStore'
import { recycleVideoPath, useUiStore } from '@/state/uiStore'
import { useContextMenu } from '@/hooks/useContextMenu'
import { SORT_OPTIONS, DEFAULT_FILTER_KEYWORDS } from '@shared/types'
import type { SortKey } from '@shared/types'
import { List, Grid3X3, Play, Clock, RefreshCw, Type } from 'lucide-react'
import { SortMenu } from '@/components/common/SortMenu'
import { np, joinPath } from '@/utils/path'
import { useLibraryView } from '@/hooks/useLibraryView'
import { runWithConcurrency } from '@/utils/async'
import { useFileSizeSort, useListFileSizes } from '@/hooks/useListFileSizes'
import { sortFileNamesBySize } from '@/utils/fileSizes'

export function LibraryPage() {
  const root = useLibraryStore(s => s.data.root)
  return <VideoLibrary key={root} />
}

function ActualPlaybackTime({ storedMs = 0 }: { storedMs?: number }) {
  const [liveMs, setLiveMs] = useState(0)
  useEffect(() => {
    let active = true
    const update = (total: number) => {
      if (active && Number.isSafeInteger(total) && total >= 0) setLiveMs(prev => Math.max(prev, total))
    }
    const off = window.api.onActualPlayback?.(update)
    void window.api.getData().then(data => update(data.actualPlaybackMs ?? 0)).catch(() => {})
    return () => { active = false; off?.() }
  }, [])
  const total = Math.floor(Math.max(liveMs, Number.isSafeInteger(storedMs) ? storedMs : 0) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor(total / 60) % 60
  const s = total % 60
  const duration = (h ? h + '时 ' : '') + (m || h ? m + '分 ' : '') + s + '秒'
  return (
    <span title="只统计从 KiroQ 启动、能确认正在播放的 PotPlayer 新会话；不包含暂停或旧视频的全片时长。">
      <Clock /> 实际播放 <b>{duration}</b>
    </span>
  )
}

function VideoLibrary() {
  const data = useLibraryStore(s => s.data)
  const refresh = useLibraryStore(s => s.refresh)
  const scanFolder = useLibraryStore(s => s.scanFolder)
  const togglePin = useLibraryStore(s => s.togglePin)
  const toggleHide = useLibraryStore(s => s.toggleHide)
  const clearWatched = useLibraryStore(s => s.clearWatched)
  const updateMeta = useLibraryStore(s => s.updateMeta)
  const setSort = useLibraryStore(s => s.setSort)
  const filterKeywords = useSettingsStore(s => s.filterKeywords)
  const showHidden = useSettingsStore(s => s.showHidden)
  const autoFilter = useSettingsStore(s => s.autoFilter)
  const push = useNavigationStore(s => s.push)
  const filterQuery = useUiStore(s => s.filterQuery)
  const deferredFilterQuery = useDeferredValue(filterQuery.trim().toLowerCase())
  const showConfirm = useUiStore(s => s.showConfirm)
  const { show } = useContextMenu()

  const [subdirs, setSubdirs] = useState<string[]>([])
  const [videos, setVideos] = useState<string[]>([])
  const [videoCounts, setVideoCounts] = useState<Record<string, number>>({})
  const [emptyFolders, setEmptyFolders] = useState<Set<string>>(new Set())
  const [rootDurations, setRootDurations] = useState<Record<string, number>>({})
  const [cleanDisplay, setCleanDisplay] = useState(true)
  const [selectMode, setSelectMode] = useState(false)
  const [folderBadgeError, setFolderBadgeError] = useState('')
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  // 文件夹和根目录视频现在合并进同一个虚拟列表了，list/grid 是统一的一个开关
  // （以前 rootVideoView 只管根目录视频那一小块，文件夹宫格没有这个概念）
  const [libraryViewMode, setLibraryViewMode] = useLibraryView('video')

  const root = np(data.root)
  const [sizeSort, setSizeSort] = useFileSizeSort(root ? 'video-home:' + root : '')
  const { sizes: fileSizes, loading: sizeLoading } = useListFileSizes(root, videos, libraryViewMode === 'list' || sizeSort !== null)

  const activeScan = useRef<AbortController | null>(null)
  const [scanState, setScanState] = useState<'loading' | 'counting' | 'done' | 'error'>('loading')

  // 扫描根目录 + 预取每个文件夹的视频数
  const doScan = useCallback(async () => {
    if (!root || useLibraryStore.getState().data.root !== data.root) return
    activeScan.current?.abort()
    const controller = new AbortController()
    activeScan.current = controller
    const { signal } = controller
    setScanState('loading')
    const result = await scanFolder(root).catch(() => null)
    if (signal.aborted) return
    if (!result || result.readFailed) {
      setScanState('error')
      return
    }
    setScanState('counting')
    setSubdirs(result.subdirs)
    setVideos(result.videos)
    setVideoCounts({})
    setEmptyFolders(new Set())

    // 预取视频数 + 标记空文件夹：限制并发，边扫边更新，不再等全部扫完才显示
    const counts: Record<string, number> = {}
    const empties = new Set<string>()
    let flushTimer: ReturnType<typeof setTimeout> | null = null

    signal.addEventListener('abort', () => {
      if (flushTimer) clearTimeout(flushTimer)
    })
    const flush = () => {
      if (signal.aborted) return
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
      setVideoCounts({ ...counts })
      setEmptyFolders(prev => prev.size === empties.size ? prev : new Set(empties))
    }
    const scheduleFlush = () => {
      if (flushTimer) return
      flushTimer = setTimeout(() => { flushTimer = null; flush() }, 120)
    }

    await runWithConcurrency(result.subdirs, 6, async (d) => {
      if (signal.aborted) return
      const fp = joinPath(root, d)

      try {
        const { count, empty } = await window.api.countVideos(fp)
        counts[fp] = count
        if (empty) empties.add(fp)
      } catch {
        counts[fp] = 0
      }

      if (!signal.aborted) scheduleFlush()
    })

    flush()
    if (!signal.aborted) setScanState('done')
  }, [root, data.root, scanFolder])

  useEffect(() => {
    if (root) void doScan()
    return () => activeScan.current?.abort()
  }, [root, doScan])

  // 后台扫描根目录视频时长
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: Record<string, number> = {}
    const flush = () => {
      timer = undefined
      const batch = pending
      pending = {}
      setRootDurations(prev => ({ ...prev, ...batch }))
    }
    void runWithConcurrency(videos, 3, async v => {
      if (cancelled) return
      const vp = joinPath(root, v)
      if (rootDurations[vp] != null || data.videoDurations[vp] != null) return
      try {
        const result = await window.api.getDuration(vp)
        if (!cancelled && result?.durationSec > 0) {
          pending[vp] = result.durationSec
          timer ??= setTimeout(flush, 120)
        }
      } catch { /* 单个视频无法读取时继续处理其余视频 */ }
    })
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [videos, root])

  const handleEnter = useCallback((folderPath: string, name: string) => {
    push({
      path: np(folderPath),
      name,
    })
  }, [push])

  // 排序 + 过滤
  const sortCounts = data.sortKey === 'video_count' || data.sortKey2 === 'video_count' ? videoCounts : null
  const sortedDirs = useMemo(() => {
    const hidden = new Set(data.hidden)
    const pinned = new Set(data.pinned)
    let list = [...subdirs]

    // 合并内置 + 用户自定义过滤关键词（复刻旧版 is_anime_folder）
    const filterKws = new Set(
      DEFAULT_FILTER_KEYWORDS.map(k => k.toLowerCase())
    )

    if (filterKeywords) {
      filterKeywords.split(',').forEach(k => {
        const kw = k.trim().toLowerCase()
        if (kw) filterKws.add(kw)
      })
    }

    list = list.filter(d => {
      const fp = joinPath(root, d)

      if (!showHidden && hidden.has(fp)) {
        return false
      }

      // 自动过滤非番剧文件夹
      if (autoFilter) {
        const name = d.toLowerCase().trim()

        if (filterKws.has(name)) {
          return false
        }

        // 空文件夹（无视频+无子文件夹）也过滤
        if (emptyFolders.has(fp)) {
          return false
        }
      }

      if (deferredFilterQuery) {
        const meta = data.folderMeta[fp]
        const dn = meta?.name || d

        if (!d.toLowerCase().includes(deferredFilterQuery) && !dn.toLowerCase().includes(deferredFilterQuery)) {
          return false
        }
      }

      return true
    })

    const sortKey = data.sortKey || 'name'
    const desc = data.sortDesc
    const sortKey2 = data.sortKey2 ?? null
    const desc2 = data.sortDesc2 ?? false

    // 预计算排序 key，避免比较函数里反复 joinPath / 查表
    type SortRow = {
      d: string
      name: string
      lastWatched: number
      added: number
      rating: number
      count: number
      pinned: boolean
    }
    const rows: SortRow[] = list.map(d => {
      const fp = joinPath(root, d)
      const meta = data.folderMeta[fp]
      return {
        d,
        name: meta?.name || d,
        lastWatched: data.lastWatchedTime[fp] || 0,
        added: data.addedTime[fp] || 0,
        rating: meta?.rating ?? -1,
        count: sortCounts?.[fp] || 0,
        pinned: pinned.has(fp),
      }
    })

    const valueOf = (r: SortRow, key: SortKey): number | string => {
      switch (key) {
        case 'last_watched': return r.lastWatched
        case 'added_time': return r.added
        case 'rating': return r.rating
        case 'video_count': return r.count
        default: return r.name
      }
    }

    const compareBy = (a: SortRow, b: SortRow, key: SortKey): number => {
      const av = valueOf(a, key)
      const bv = valueOf(b, key)
      if (typeof av === 'string' && typeof bv === 'string') {
        return compareNames(av, bv)
      }
      return (av as number) - (bv as number)
    }

    rows.sort((a, b) => {
      let cmp = compareBy(a, b, sortKey)
      if (cmp !== 0) return desc ? -cmp : cmp

      // 主排序相同，再按次要排序比较
      if (sortKey2 && sortKey2 !== sortKey) {
        cmp = compareBy(a, b, sortKey2)
        if (cmp !== 0) return desc2 ? -cmp : cmp
      }

      // 完全相同时按名称兜底，保证顺序稳定
      return compareNames(a.d, b.d)
    })

    return [
      ...rows.filter(r => r.pinned),
      ...rows.filter(r => !r.pinned),
    ].map(r => r.d)
  }, [
    subdirs,
    data,
    deferredFilterQuery,
    showHidden,
    autoFilter,
    filterKeywords,
    root,
    emptyFolders,
    sortCounts,
  ])

  // === 对根目录散装视频也进行搜索过滤 ===
  const sortedVideos = useMemo(() => {
    let list = [...videos]

    if (deferredFilterQuery) {
      list = list.filter(v =>
        v.toLowerCase().includes(deferredFilterQuery)
      )
    }

    return sortFileNamesBySize(list, fileSizes, sizeSort)
  }, [videos, deferredFilterQuery, fileSizes, sizeSort])

  const rootVideoPaths = useMemo(() => new Set(videos.map(v => joinPath(root, v))), [videos, root])

  // 根目录视频右键菜单
  const handleRootVideoCtx = useCallback(async (
    e: React.MouseEvent,
    vp: string,
  ) => {
    e.preventDefault()

    const isW = (data.watched[root] || []).includes(vp)

    const result = await show([
      { id: 'play', label: '▶ 打开' },
      {
        id: 'toggle',
        label: isW ? '✗ 标记未看' : '✓ 标记已看',
      },
      { id: 'sep', label: '', type: 'separator' },
      {
        id: 'open-folder',
        label: '📂 打开文件位置',
      },
      {
        id: 'delete',
        label: '🗑 移入回收站',
      },
      { id: 'sep2', label: '', type: 'separator' },
      {
        id: 'select',
        label: '☑ 多选',
      },
    ])

    if (result === 'play') {
      window.api.launchPlayer(vp, root)
    }

    if (result === 'open-folder') {
      window.api.openFolder(vp)
    }

    if (result === 'delete') {
      if ((await recycleVideoPath(vp)) === 'moved') {
        doScan()
      }
    }

    if (result === 'select') {
      setSelectMode(true)
      setSelectedPaths(new Set([vp]))
      return
    }

    if (result === 'toggle') {
      const wl = data.watched[root] || []

      if (isW) {
        // 标记未看
        const newWl = wl.filter(p => p !== vp)

        await (window.api as any).setWatched?.(
          root,
          newWl
        )

        refresh()
      } else {
        await useLibraryStore
          .getState()
          .markWatched(vp, root)
      }
    }
  }, [
    show,
    data,
    root,
    refresh,
    showConfirm,
    doScan,
  ])

  // 右键菜单（单卡）
  const handleContextMenu = useCallback(async (
    e: React.MouseEvent,
    folderPath: string,
    displayName: string,
  ) => {
    e.preventDefault()

    const fp = np(folderPath)
    const isPinned = data.pinned.includes(fp)
    const isHidden = data.hidden.includes(fp)
    const manualWatched = data.folderMeta[fp]?.manualWatched === true

    if (selectMode) return // 多选模式不弹单卡菜单

    const result = await show([
      {
        id: 'pin',
        label: isPinned ? '📌 取消置顶' : '📌 置顶',
      },
      {
        id: 'open-folder',
        label: '📂 打开文件夹位置',
      },
      {
        id: 'sep1',
        label: '',
        type: 'separator',
      },
      {
        id: 'mark-folder-watched',
        label: manualWatched ? '取消已看' : '✓ 标记已看',
      },
      {
        id: 'clear',
        label: '⏱ 清除观看记录',
      },
      {
        id: 'hide',
        label: isHidden ? '👁 取消隐藏' : '👁 隐藏',
      },
      {
        id: 'delete',
        label: '🗑 移入回收站',
      },
      {
        id: 'sep2',
        label: '',
        type: 'separator',
      },
      {
        id: 'select',
        label: '☑ 多选',
      },
    ])

    switch (result) {
      case 'pin':
        await togglePin(fp)
        doScan()
        break

      case 'hide':
        await toggleHide(fp)
        doScan()
        break

      case 'mark-folder-watched':
        setFolderBadgeError('')
        try {
          await updateMeta(fp, { manualWatched: !manualWatched })
        } catch {
          await refresh().catch(() => {})
          setFolderBadgeError('没能保存「' + displayName + '」的已看标记，请重试')
        }
        break

      case 'clear':
        showConfirm({
          title: '清除记录',
          message: `确定清除「${displayName}」的观看记录？`,
          onConfirm: () => clearWatched(fp),
        })
        break

      case 'open-folder':
        window.api.openFolder(fp)
        break

      case 'delete':
        if ((await recycleVideoPath(folderPath)) === 'moved') {
          doScan()
        }
        break

      case 'select':
        setSelectMode(true)
        setSelectedPaths(new Set())
        break
    }
  }, [
    selectMode,
    show,
    data,
    root,
    refresh,
    togglePin,
    toggleHide,
    clearWatched,
    updateMeta,
    showConfirm,
    doScan,
  ])

  // 统计
  const totalWatched = useMemo(() => Object.values(data.watched).reduce(
    (s, l) => s + l.length,
    0
  ), [data.watched])

  // AnimeGrid 内部直接读 data.videoDurations[视频路径]，但根目录散装视频的时长
  // 是本地 rootDurations 这个临时状态存的（避免为了拿个时长就要刷新整个 store），
  // 传给 AnimeGrid 之前先合并一份，让它读同一个字段就能拿到两边的数据
  const mergedData = useMemo(() => ({
    ...data,
    videoDurations: {
      ...data.videoDurations,
      ...rootDurations,
    },
  }), [data, rootDurations])

  if (!root) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="text-5xl">🎬</div>

          <h2
            className="text-lg font-bold"
            style={{ color: 'var(--kq-text-primary)' }}
          >
            还没有设置动漫根目录
          </h2>

          <p
            className="text-sm"
            style={{ color: 'var(--kq-text-muted)' }}
          >
            点击上方「📁 根目录」选择存放动漫的总文件夹
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">

      {/* 统计/工具栏 */}
      <div
        className="kq-tools flex items-center flex-wrap border-b shrink-0 text-xs gap-3"
        style={{
          backgroundColor: 'var(--kq-bg-toolbar)',
          borderColor: 'var(--kq-border)',
          color: 'var(--kq-text-primary)',
        }}
      >
        <span><Play /> 已看 <b>{totalWatched}</b> 集</span>

        <ActualPlaybackTime storedMs={data.actualPlaybackMs} />
        {folderBadgeError && <span role="status" style={{ color: 'var(--kq-text-muted)' }}>{folderBadgeError}</span>}

        <div className="flex-1" />

        {/* 手动刷新按钮 */}
        <button
          onClick={doScan}
          className="px-2 py-0.5 text-xs rounded border transition-opacity hover:opacity-80"
          style={{
            borderColor: 'var(--kq-border)',
            color: 'var(--kq-text-primary)',
          }}
          title="重新扫描目录"
        >
          <RefreshCw size={14} />
          {scanState === 'loading' ? '扫描中…' : scanState === 'counting'
            ? '统计中 ' + Object.keys(videoCounts).length + '/' + subdirs.length
            : scanState === 'error' ? '读取失败，点击重试' : '刷新'}
        </button>

        <button
          onClick={() =>
            setLibraryViewMode(v =>
              v === 'list' ? 'grid' : 'list'
            )
          }
          className="p-1.5 rounded"
          style={{ color: 'var(--kq-text-primary)' }}
          title={
            libraryViewMode === 'list'
              ? '切换到宫格'
              : '切换到列表'
          }
        >
          {libraryViewMode === 'list'
            ? <Grid3X3 size={16} />
            : <List size={16} />
          }
        </button>

        <button
          onClick={() => {
            setCleanDisplay(!cleanDisplay)
          }}
          className="px-2 py-0.5 text-xs rounded text-white"
          style={{
            backgroundColor: cleanDisplay
              ? 'var(--kq-btn-toggle-b)'
              : 'var(--kq-btn-toggle-a)',
          }}
        >
          <Type size={14} /> {cleanDisplay ? '短名' : '原名'}
        </button>

        <SortMenu
          sortKey={data.sortKey || 'name'}
          sortDesc={!!data.sortDesc}
          sortKey2={data.sortKey2 ?? null}
          sortDesc2={!!data.sortDesc2}
          options={SORT_OPTIONS}
          fileSizeSort={sizeSort}
          onFileSizeSortChange={videos.length ? setSizeSort : undefined}
          fileSizeLoading={sizeLoading}
          onChange={patch => {
            const key = patch.sortKey ?? (data.sortKey || 'name')
            const desc = patch.sortDesc ?? data.sortDesc
            const key2 = patch.sortKey2 !== undefined ? patch.sortKey2 : (data.sortKey2 ?? null)
            const desc2 = patch.sortDesc2 ?? (data.sortDesc2 ?? false)
            setSort(key, desc, key2, desc2)
          }}
        />

        {selectMode && (
          <button
            onClick={() => {
              setSelectMode(false)
              setSelectedPaths(new Set())
            }}
            className="px-2 py-0.5 text-xs rounded text-white font-bold"
            style={{ backgroundColor: 'var(--kq-accent)' }}
          >
            完成
          </button>
        )}
      </div>

      {/* 宫格 —— AnimeGrid 内部是虚拟滚动（react-window），文件夹 + 根目录
          散装视频合并进同一个连续列表，自己管理滚动和滚动位置记忆 */}
      <div className="flex-1 min-h-0 relative">
        {sortedDirs.length + sortedVideos.length === 0 && (scanState === 'loading' || scanState === 'error' || deferredFilterQuery) ? (
          <div className="flex justify-center py-10 text-sm" style={{ color: 'var(--kq-empty-text)' }}>
            {scanState === 'loading' ? '正在扫描目录…' : scanState === 'error'
              ? '目录读取失败，请检查路径后重试' : '没有匹配的番剧或视频'}
          </div>
        ) : <AnimeGrid
          rootPath={root}
          dirNames={sortedDirs}
          videoNames={sortedVideos}
          fileSizes={fileSizes}
          data={mergedData}
          videoCounts={videoCounts}
          cleanDisplay={cleanDisplay}
          viewMode={libraryViewMode}
          onEnter={handleEnter}
          onContextMenu={handleContextMenu}
          onVideoOpen={v =>
            window.api.launchPlayer(
              joinPath(root, v),
              root
            )
          }
          onVideoContextMenu={(e, v) =>
            handleRootVideoCtx(
              e,
              joinPath(root, v)
            )
          }
          selectMode={selectMode}
          selectedPaths={selectedPaths}
          onSelectToggle={(fp) =>
            setSelectedPaths(prev => {
              const next = new Set(prev)

              if (next.has(fp)) {
                next.delete(fp)
              } else {
                next.add(fp)
              }

              return next
            })
          }
        />}
      </div>

      {/* 底栏 */}
      {deferredFilterQuery && (
        <div
          className="h-7 flex items-center px-3 text-xs border-t shrink-0"
          style={{
            backgroundColor: 'var(--kq-bg-toolbar)',
            borderColor: 'var(--kq-border)',
            color: 'var(--kq-text-dim)',
          }}
        >
          搜索「{deferredFilterQuery}」— {sortedDirs.length + sortedVideos.length} 个结果
        </div>
      )}

      {/* 多选操作栏 */}
      {selectMode && selectedPaths.size > 0 && (
        <div
          className="h-11 flex items-center px-3 gap-2 border-t shrink-0"
          style={{
            backgroundColor: 'var(--kq-bg-toolbar)',
            borderColor: 'var(--kq-border)',
          }}
        >
          <span
            className="text-xs"
            style={{ color: 'var(--kq-text-primary)' }}
          >
            已选 {selectedPaths.size} 项
          </span>

          <button
            onClick={() =>
              setSelectedPaths(
                new Set(
                  [...sortedDirs, ...sortedVideos].map(name => joinPath(root, name))
                )
              )
            }
            className="px-2 py-1 text-xs rounded text-white"
            style={{
              backgroundColor: 'var(--kq-btn-toggle-a)',
            }}
          >
            全选
          </button>

          <button
            onClick={() =>
              setSelectedPaths(new Set())
            }
            className="px-2 py-1 text-xs rounded text-white"
            style={{
              backgroundColor: 'var(--kq-btn-toggle-a)',
            }}
          >
            取消
          </button>

          <button
            onClick={async () => {
              await useLibraryStore
                .getState()
                .toggleAllPin(Array.from(selectedPaths))

              setSelectMode(false)
              setSelectedPaths(new Set())
              doScan()
            }}
            className="px-2 py-1 text-xs rounded text-white"
            style={{
              backgroundColor: 'var(--kq-btn-toggle-a)',
            }}
          >
            📌 置顶
          </button>

          <button
            onClick={async () => {
              await useLibraryStore
                .getState()
                .toggleAllHide(Array.from(selectedPaths))

              setSelectMode(false)
              setSelectedPaths(new Set())
              doScan()
            }}
            className="px-2 py-1 text-xs rounded text-white"
            style={{
              backgroundColor: 'var(--kq-btn-toggle-a)',
            }}
          >
            👁 隐藏
          </button>

          <button
            onClick={() =>
              showConfirm({
                title: '批量清除',
                message: `确定清除 ${selectedPaths.size} 项的观看记录？`,
                onConfirm: async () => {
                  await useLibraryStore
                    .getState()
                    .batchClear(
                      Array.from(selectedPaths).filter(p => !rootVideoPaths.has(p)),
                      Array.from(selectedPaths).filter(p => rootVideoPaths.has(p)),
                    )

                  setSelectMode(false)
                  setSelectedPaths(new Set())
                  doScan()
                },
              })
            }
            className="px-2 py-1 text-xs rounded text-white"
            style={{
              backgroundColor: 'var(--kq-btn-toggle-a)',
            }}
          >
            ⏱ 清记录
          </button>

          <button
            onClick={async () => {
              const paths = Array.from(selectedPaths)
              const moved = new Set<string>()

              for (const p of paths) {
                const result = await recycleVideoPath(p)
                if (result === 'cancelled') break
                if (result === 'moved') moved.add(p)
              }

              if (moved.size > 0) {
                const remaining = new Set(paths.filter(p => !moved.has(p)))
                setSelectedPaths(remaining)
                setSelectMode(remaining.size > 0)
                doScan()
              }
            }}
            className="px-2 py-1 text-xs rounded text-white"
            style={{ backgroundColor: '#aa3a3a' }}
          >
            🗑 移入回收站
          </button>
        </div>
      )}
    </div>
  )
}
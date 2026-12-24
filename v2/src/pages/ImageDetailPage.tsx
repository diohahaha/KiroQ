import { compareNames } from '@shared/sort'
/**
* 图片文件夹详情页 — 镜像 src/pages/DetailPage.tsx。
* 进入一个图片文件夹后：先列子文件夹（如果有，宫格同 ImageFolderCard），
* 再列该文件夹直属的文件（图片/压缩包/epub/txt），list/grid 切换，双击调用系统或指定程序打开。
*
* 本版加上：搜索(复用顶部搜索框) / 已看筛选 / 标签筛选 / 类型筛选 + 封面加载进度提示。
*/
import { useEffect, useMemo, useState, useCallback, useRef, useDeferredValue } from 'react'
import { classifyImageResource } from '@shared/types'
import type { ImageResourceKind } from '@shared/types'
import { useImageLibraryStore } from '@/state/imageLibraryStore'
import { useNavigationStore } from '@/state/navigationStore'
import { useUiStore } from '@/state/uiStore'
import { useContextMenu } from '@/hooks/useContextMenu'
import { joinPath } from '@/utils/path'
import { indexDetailReading, latestDetailReadingMarker } from '@/utils/folderReadingHistory'
import { buildTagSubmenu, resolveTagToggle } from '@/utils/imageContextMenu'
import { ImageFolderCard } from '@/components/grid/ImageFolderCard'
import { ImageFolderRow } from '@/components/grid/ImageFolderRow'
import { ImageFileCard } from '@/components/grid/ImageFileCard'
import { ImageFileRow } from '@/components/grid/ImageFileRow'
import { VirtualGrid } from '@/components/grid/VirtualGrid'
import { VirtualList } from '@/components/grid/VirtualList'
import { FileSizeHeader } from '@/components/grid/FileSizeColumn'
import { useFileSizeSort, useListFileSizes } from '@/hooks/useListFileSizes'
import { sortFileNamesBySize } from '@/utils/fileSizes'
import { FilterPopover } from '@/components/common/FilterPopover'
import { SortMenu } from '@/components/common/SortMenu'
import { ZoomSlider } from '@/components/common/ZoomSlider'
import { useScrollReveal } from '@/hooks/useScrollReveal'

interface ImageDetailPageProps {
  folderPath: string
}

type DetailSortKey = 'name' | 'last_opened' | 'type' | 'watched'

interface DetailSortState {
  sortKey: DetailSortKey
  sortDesc: boolean
  sortKey2: DetailSortKey | null
  sortDesc2: boolean
}

const DETAIL_SORT_OPTIONS: { label: string; key: DetailSortKey }[] = [
  { label: '按文件名称', key: 'name' },
  { label: '按最近打开', key: 'last_opened' },
  { label: '按文件类型', key: 'type' },
  { label: '按已看状态', key: 'watched' },
]

const DETAIL_SORT_LS = 'kq-image-detail-sort'

/** 每个文件夹单独记一份排序，互不影响 */
function detailSortStorageKey(folderPath: string): string {
  return `${DETAIL_SORT_LS}:${folderPath}`
}

function loadDetailSort(folderPath: string): DetailSortState {
  try {
    const raw = JSON.parse(localStorage.getItem(detailSortStorageKey(folderPath)) || 'null')
    if (raw && typeof raw.sortKey === 'string') {
      return {
        sortKey: raw.sortKey,
        sortDesc: !!raw.sortDesc,
        sortKey2: raw.sortKey2 ?? null,
        sortDesc2: !!raw.sortDesc2,
      }
    }
  } catch { /* ignore */ }
  return { sortKey: 'name', sortDesc: false, sortKey2: null, sortDesc2: false }
}

/** 字节数格式化成 KB/MB/GB，展示用，不需要多精确 */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`

  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0

  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }

  return `${v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`
}

export function ImageDetailPage({
  folderPath,
}: ImageDetailPageProps) {
  const {
    data,
    scanFolder,
    updateMeta,
    toggleFileWatched,
    openFile,
    recordFolderVisit,
    batchDelete,
    togglePin,
    toggleHide,
    toggleFolderWatched,
    setFolderTags,
    setFileTags,
    getFolderStats,
  } = useImageLibraryStore()

  const push = useNavigationStore(s => s.push)
  const enterSubfolder = useCallback((target: string, name: string) => {
    void recordFolderVisit(folderPath, target).catch(err => console.warn('[ImageDetailPage] folder history not saved', err))
    push({ path: target, name })
  }, [folderPath, push, recordFolderVisit])

  const rawSearchQuery = useUiStore(s => s.filterQuery)
  const deferredRawSearch = useDeferredValue(rawSearchQuery)

  // 防止异常状态导致 trim / toLowerCase 报错
  const searchQuery =
    typeof deferredRawSearch === 'string'
      ? deferredRawSearch
      : ''

  const { show } = useContextMenu()

  const [subdirs, setSubdirs] = useState<string[]>([])
  const [files, setFiles] = useState<string[]>([])
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] =
    useState<Set<string>>(new Set())

  const [watchedFilter, setWatchedFilter] = useState<
    'all' | 'watched' | 'unwatched'
  >('all')

  const [tagFilter, setTagFilter] =
    useState<string[]>([])

  const [typeFilter, setTypeFilter] = useState({
    image: true,
    archive: true,
    ebook: true,
    video: true,
    other: true,
  })

  const [cardSize, setCardSize] = useState(160)
  const [detailSort, setDetailSort] = useState<DetailSortState>(() => loadDetailSort(folderPath))
  const saveSizeTimer =
    useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    localStorage.setItem(detailSortStorageKey(folderPath), JSON.stringify(detailSort))
  }, [detailSort, folderPath])

  const scrollReveal = useScrollReveal()

  // 强制某个文件/文件夹重新挂载，重新拉一次封面
  const [coverVersion, setCoverVersion] =
    useState<Record<string, number>>({})

  const bumpCoverVersion = useCallback(
    (p: string) => {
      setCoverVersion(v => ({
        ...v,
        [p]: (v[p] || 0) + 1,
      }))
    },
    []
  )

  // 自动获取封面进度
  const resolvedCoversRef =
    useRef<Set<string>>(new Set())

  const [resolvedTick, setResolvedTick] =
    useState(0)

  const resolvedFlushTimer =
    useRef<ReturnType<typeof setTimeout> | null>(null)

  const scheduleResolvedTick = useCallback(() => {
    if (resolvedFlushTimer.current) return
    resolvedFlushTimer.current = setTimeout(() => {
      resolvedFlushTimer.current = null
      setResolvedTick(t => t + 1)
    }, 120)
  }, [])

  // 封面完成是成批发生的，合并成 120ms 一次刷新，避免每张封面都让页面重渲染
  const markCoverResolved = useCallback(
    (p: string) => {
      if (resolvedCoversRef.current.has(p)) return

      resolvedCoversRef.current.add(p)
      scheduleResolvedTick()
    },
    [scheduleResolvedTick]
  )

  useEffect(() => () => {
    if (resolvedFlushTimer.current) clearTimeout(resolvedFlushTimer.current)
  }, [])

  // 虚拟滚动下，只统计真正挂载过并发起过请求的项目
  const seenCoversRef =
    useRef<Set<string>>(new Set())

  const markCoverSeen = useCallback(
    (p: string) => {
      if (seenCoversRef.current.has(p)) return

      seenCoversRef.current.add(p)
      scheduleResolvedTick()
    },
    [scheduleResolvedTick]
  )

  // 文件夹统计
  const [folderStats, setFolderStats] =
    useState<{
      itemCount: number
      totalSize: number
      hasSubdirs: boolean
    } | null>(null)

  // 获取超大文件封面
  const [oversizedBusy, setOversizedBusy] =
    useState(false)

  const [oversizedProgress, setOversizedProgress] =
    useState<{
      done: number
      total: number
    } | null>(null)

  const oversizedCancelRef =
    useRef(false)

  async function handleFetchOversized() {
    oversizedCancelRef.current = false
    setOversizedBusy(true)

    try {
      const names =
        await window.api.imageGetOversizedFiles(
          folderPath
        )

      if (names.length === 0) {
        setOversizedProgress(null)
        return
      }

      setOversizedProgress({
        done: 0,
        total: names.length,
      })

      for (let i = 0; i < names.length; i++) {
        if (oversizedCancelRef.current) break

        const fp =
          joinPath(folderPath, names[i])

        await window.api.imageRegenerateCover(fp)
        bumpCoverVersion(fp)

        setOversizedProgress({
          done: i + 1,
          total: names.length,
        })
      }
    } finally {
      setOversizedBusy(false)

      setTimeout(
        () => setOversizedProgress(null),
        2000
      )
    }
  }

  function handleCancelOversized() {
    oversizedCancelRef.current = true
  }

  const meta = data.folderMeta[folderPath]
  const viewMode =
    meta?.fileViewMode || 'list'

  useEffect(() => {
    let cancelled = false

    // 换文件夹后清空封面进度记录
    resolvedCoversRef.current = new Set()
    seenCoversRef.current = new Set()
    setResolvedTick(0)

    // 每个文件夹独立卡片尺寸
    const saved = localStorage.getItem(
      `kq-card-size-image-detail:${folderPath}`
    )

    setCardSize(
      saved ? Number(saved) : 160
    )

    scanFolder(folderPath).then(res => {
      if (cancelled) return

      setSubdirs(res.subdirs)
      setFiles(res.files)
    })

    getFolderStats(folderPath)
      .then(stats => {
        if (!cancelled) {
          setFolderStats(stats)
        }
      })
      .catch(err => {
        console.error(
          '[ImageDetailPage] getFolderStats 调用失败:',
          err
        )

        if (!cancelled) {
          setFolderStats(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [
    folderPath,
    scanFolder,
    getFolderStats,
  ])

  const watchedSet = useMemo(
    () =>
      new Set(
        data.fileWatched[folderPath] || []
      ),
    [data.fileWatched, folderPath]
  )

  /**
   * 统一搜索词
   *
   * 搜索时：
   * 1. 子文件夹匹配磁盘名称
   * 2. 子文件夹匹配自定义显示名称
   * 3. 直属文件匹配文件名
   */
  const normalizedSearch =
    searchQuery.trim().toLowerCase()

  // 搜索后的子文件夹
  const visibleSubdirs = useMemo(() => {
    if (!normalizedSearch) {
      return subdirs
    }

    return subdirs.filter(name => {
      const fullPath =
        joinPath(folderPath, name)

      const metaName =
        data.folderMeta?.[fullPath]?.name ||
        ''

      return (
        name
          .toLowerCase()
          .includes(normalizedSearch) ||
        metaName
          .toLowerCase()
          .includes(normalizedSearch)
      )
    })
  }, [
    subdirs,
    normalizedSearch,
    folderPath,
    data.folderMeta,
  ])

  // 同一份记录用于排序与卡片，不读取/修改漫画文件。
  const readingIndex = useMemo(
    () => indexDetailReading(folderPath, subdirs, files, data.lastOpened || {}),
    [data.lastOpened, subdirs, files, folderPath]
  )
  const subdirLastOpened = readingIndex.folders
  const lastOpenedMarker = useMemo(() => latestDetailReadingMarker(readingIndex), [readingIndex])

  // 子文件夹也参与排序（类型对文件夹无意义，会退化为名称排序）
  const sortedSubdirs = useMemo(() => {
    const list = [...visibleSubdirs]
    const valueOf = (d: string, key: DetailSortKey): number | string => {
      const full = joinPath(folderPath, d)
      switch (key) {
        case 'last_opened': return subdirLastOpened.get(d)?.openedAt || 0
        case 'type': return 0
        case 'watched': return (data.folderWatched || []).includes(full) ? 1 : 0
        default: return data.folderMeta?.[full]?.name || d
      }
    }
    const compareBy = (a: string, b: string, key: DetailSortKey): number => {
      const av = valueOf(a, key)
      const bv = valueOf(b, key)
      if (typeof av === 'string' && typeof bv === 'string') {
        return compareNames(av, bv)
      }
      return (av as number) - (bv as number)
    }

    list.sort((a, b) => {
      let cmp = compareBy(a, b, detailSort.sortKey)
      if (cmp !== 0) return detailSort.sortDesc ? -cmp : cmp

      if (detailSort.sortKey2 && detailSort.sortKey2 !== detailSort.sortKey) {
        cmp = compareBy(a, b, detailSort.sortKey2)
        if (cmp !== 0) return detailSort.sortDesc2 ? -cmp : cmp
      }

      return compareNames(a, b)
    })
    return list
  }, [
    visibleSubdirs,
    detailSort,
    folderPath,
    subdirLastOpened,
    data.folderMeta,
    data.folderWatched,
  ])

  // 搜索 + 筛选后的直属文件
  const visibleFiles = useMemo(() => {
    let list = files

    // 搜索文件名
    if (normalizedSearch) {
      list = list.filter(f =>
        f
          .toLowerCase()
          .includes(normalizedSearch)
      )
    }

    // 已看筛选
    if (watchedFilter !== 'all') {
      list = list.filter(f => {
        const w = watchedSet.has(
          joinPath(folderPath, f)
        )

        return watchedFilter === 'watched'
          ? w
          : !w
      })
    }

    // 标签筛选
    if (tagFilter.length > 0) {
      list = list.filter(f => {
        const tags =
          data.fileTags[
            joinPath(folderPath, f)
          ] || []

        return tagFilter.some(t =>
          tags.includes(t)
        )
      })
    }

    // 类型筛选
    const {
      image,
      archive,
      ebook,
      video,
      other,
    } = typeFilter

    if (
      !(
        image &&
        archive &&
        ebook &&
        video &&
        other
      )
    ) {
      list = list.filter(f => {
        const ext =
          f.slice(f.lastIndexOf('.'))

        const kind =
          classifyImageResource(ext) as
            ImageResourceKind

        if (kind === 'image') {
          return image
        }

        if (kind === 'archive') {
          return archive
        }

        if (kind === 'ebook') {
          return ebook
        }

        if (kind === 'video') {
          return video
        }

        return other
      })
    }

    // 排序：主排序 + 次要排序。先一次性算好排序 key，避免比较函数里反复查路径/分类
    const kindRank: Record<ImageResourceKind, number> = {
      image: 0, archive: 1, ebook: 2, video: 3, other: 4,
    }
    type FileSortRow = {
      f: string
      name: string
      last_opened: number
      type: number
      watched: number
    }
    const rows: FileSortRow[] = list.map(f => {
      const full = joinPath(folderPath, f)
      return {
        f,
        name: f,
        last_opened: data.lastOpened[full] || 0,
        type: kindRank[classifyImageResource(f.slice(f.lastIndexOf('.'))) as ImageResourceKind],
        watched: watchedSet.has(full) ? 1 : 0,
      }
    })
    const compareBy = (a: FileSortRow, b: FileSortRow, key: DetailSortKey): number => {
      const av = a[key]
      const bv = b[key]
      if (typeof av === 'string' && typeof bv === 'string') {
        return compareNames(av, bv)
      }
      return (av as number) - (bv as number)
    }

    rows.sort((a, b) => {
      let cmp = compareBy(a, b, detailSort.sortKey)
      if (cmp !== 0) return detailSort.sortDesc ? -cmp : cmp

      if (detailSort.sortKey2 && detailSort.sortKey2 !== detailSort.sortKey) {
        cmp = compareBy(a, b, detailSort.sortKey2)
        if (cmp !== 0) return detailSort.sortDesc2 ? -cmp : cmp
      }

      return compareNames(a.f, b.f)
    })

    return rows.map(r => r.f)
  }, [
    files,
    normalizedSearch,
    watchedFilter,
    tagFilter,
    typeFilter,
    watchedSet,
    folderPath,
    data.fileTags,
    data.lastOpened,
    detailSort,
  ])

  const folderPathRef =
    useRef(folderPath)

  folderPathRef.current =
    folderPath

  const handleCardSizeChange =
    useCallback((v: number) => {
      setCardSize(v)

      if (saveSizeTimer.current) {
        clearTimeout(
          saveSizeTimer.current
        )
      }

      saveSizeTimer.current =
        setTimeout(() => {
          localStorage.setItem(
            `kq-card-size-image-detail:${folderPathRef.current}`,
            String(v)
          )
        }, 300)
    }, [])

  function toggleSelect(p: string) {
    setSelected(s => {
      const next = new Set(s)

      if (next.has(p)) {
        next.delete(p)
      } else {
        next.add(p)
      }

      return next
    })
  }

  function setViewMode(
    mode: 'list' | 'grid'
  ) {
    updateMeta(folderPath, {
      fileViewMode: mode,
    })
  }

  async function refresh() {
    const res =
      await scanFolder(folderPath)

    setSubdirs(res.subdirs)
    setFiles(res.files)

    getFolderStats(folderPath)
      .then(setFolderStats)
      .catch(err => {
        console.error(
          '[ImageDetailPage] getFolderStats(refresh) 调用失败:',
          err
        )
      })
  }

  async function handleSubfolderContextMenu(
    e: React.MouseEvent,
    subPath: string
  ) {
    e.preventDefault()

    const isPinned =
      data.pinned.includes(subPath)

    const isHidden =
      data.hidden.includes(subPath)

    const isWatched =
      data.folderWatched.includes(
        subPath
      )

    const currentTags =
      data.folderMeta[subPath]?.tags || []

    const result = await show([
      {
        id: 'open-folder',
        label: '📂 打开文件位置',
      },
      {
        id: 'sep1',
        label: '',
        type: 'separator',
      },
      {
        id: 'pin',
        label: isPinned
          ? '📌 取消置顶'
          : '📌 置顶',
      },
      {
        id: 'hide',
        label: isHidden
          ? '👁 取消隐藏'
          : '👁 隐藏',
      },
      {
        id: 'watched',
        label: isWatched
          ? '✗ 标记未看'
          : '✓ 标记已看',
      },
      {
        id: 'sep2',
        label: '',
        type: 'separator',
      },
      buildTagSubmenu(
        data.tagDefs,
        currentTags
      ),
      {
        id: 'refresh-cover',
        label: '🔄 重新获取封面',
      },
      {
        id: 'sep3',
        label: '',
        type: 'separator',
      },
      {
        id: 'delete',
        label: '🗑 移入回收站',
      },
    ])

    if (!result) return

    if (result === 'open-folder') {
      window.api.openFolder(subPath)
    } else if (result === 'pin') {
      togglePin(subPath)
    } else if (result === 'hide') {
      toggleHide(subPath)
    } else if (result === 'watched') {
      toggleFolderWatched(subPath)
    } else if (
      result === 'refresh-cover'
    ) {
      await window.api.imageRegenerateFolderCover(
        subPath
      )

      bumpCoverVersion(subPath)
    } else if (result === 'delete') {
      if ((await batchDelete([subPath]))?.length) await refresh()
    } else {
      const next =
        resolveTagToggle(
          result,
          currentTags
        )

      if (next) {
        setFolderTags(
          subPath,
          next
        )
      }
    }
  }

  async function handleFileContextMenu(
    e: React.MouseEvent,
    filePath: string
  ) {
    e.preventDefault()

    const isWatched =
      watchedSet.has(filePath)

    const currentTags =
      data.fileTags[filePath] || []

    const result = await show([
      {
        id: 'open',
        label: '▶ 打开',
      },
      {
        id: 'open-folder',
        label: '📂 打开文件位置',
      },
      {
        id: 'sep1',
        label: '',
        type: 'separator',
      },
      {
        id: 'watched',
        label: isWatched
          ? '✗ 标记未看'
          : '✓ 标记已看',
      },
      {
        id: 'sep2',
        label: '',
        type: 'separator',
      },
      buildTagSubmenu(
        data.tagDefs,
        currentTags
      ),
      {
        id: 'refresh-cover',
        label: '🔄 重新获取封面',
      },
      {
        id: 'sep3',
        label: '',
        type: 'separator',
      },
      {
        id: 'delete',
        label: '🗑 移入回收站',
      },
    ])

    if (!result) return

    if (result === 'open') {
      openFile(filePath)
    } else if (
      result === 'open-folder'
    ) {
      window.api.openFolder(filePath)
    } else if (
      result === 'watched'
    ) {
      toggleFileWatched(
        filePath,
        folderPath
      )
    } else if (
      result === 'refresh-cover'
    ) {
      await window.api.imageRegenerateCover(
        filePath
      )

      bumpCoverVersion(filePath)
    } else if (result === 'delete') {
      if ((await batchDelete([filePath]))?.length) await refresh()
    } else {
      const next =
        resolveTagToggle(
          result,
          currentTags
        )

      if (next) {
        setFileTags(
          filePath,
          next
        )
      }
    }
  }

  async function handleBatchDelete() {
    if (selected.size === 0) {
      return
    }

    const paths = Array.from(selected)
    const deleted = await batchDelete(paths)
    if (!deleted?.length) return

    const remaining = new Set(paths.filter(p => !deleted.includes(p)))
    setSelected(remaining)
    setSelectMode(remaining.size > 0)

    await refresh()
  }

  const toggleType = (
    kind:
      | 'image'
      | 'archive'
      | 'ebook'
      | 'video'
      | 'other'
  ) => {
    setTypeFilter(f => ({
      ...f,
      [kind]: !f[kind],
    }))
  }

  const filterActive =
    watchedFilter !== 'all' ||
    tagFilter.length > 0 ||
    Object.values(typeFilter).some(
      v => !v
    )

  // 子文件夹 + 文件合并成一个连续列表
  type DetailGridItem =
    | {
        kind: 'folder'
        name: string
      }
    | {
        kind: 'file'
        name: string
      }

  const [sizeSort, setSizeSort] = useFileSizeSort(folderPath ? 'image-detail:' + folderPath : '')
  const { sizes: fileSizes, loading: sizeLoading } = useListFileSizes(folderPath, files, viewMode === 'list' || sizeSort !== null)
  const orderedFiles = useMemo(
    () => sortFileNamesBySize(visibleFiles, fileSizes, sizeSort),
    [visibleFiles, fileSizes, sizeSort],
  )

  const combinedItems: DetailGridItem[] =
    useMemo(
      () => [
        ...sortedSubdirs.map(name => ({
          kind: 'folder' as const,
          name,
        })),

        ...orderedFiles.map(name => ({
          kind: 'file' as const,
          name,
        })),
      ],
      [
        sortedSubdirs,
        orderedFiles,
      ]
    )

  const combinedItemKey =
    useCallback(
      (item: DetailGridItem) =>
        item.kind === 'folder'
          ? `f:${joinPath(
              folderPath,
              item.name
            )}`
          : `file:${joinPath(
              folderPath,
              item.name
            )}`,
      [folderPath]
    )

  // 自动获取封面进度
  const coverProgress = useMemo(() => {
    if (combinedItems.length === 0) {
      return null
    }

    let total = 0
    let done = 0

    for (const item of combinedItems) {
      if (item.kind === 'folder') {
        continue
      }

      const ext =
        item.name.slice(
          item.name.lastIndexOf('.')
        )

      const kind =
        classifyImageResource(ext)

      if (
        kind === 'image' ||
        kind === 'other'
      ) {
        continue
      }

      const p =
        joinPath(
          folderPath,
          item.name
        )

      if (
        !seenCoversRef.current.has(p)
      ) {
        continue
      }

      total++

      if (
        resolvedCoversRef.current.has(p)
      ) {
        done++
      }
    }

    if (
      total === 0 ||
      done >= total
    ) {
      return null
    }

    return {
      done,
      total,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    combinedItems,
    folderPath,
    resolvedTick,
  ])

  // react-window 共用行高
  const folderCardHeight =
    Math.round(
      (cardSize - 6) * (200 / 154)
    ) + 56

  const fileCardHeight =
    Math.round(
      (cardSize - 6) * (170 / 134)
    ) + 46

  const combinedCardHeight =
    Math.max(
      folderCardHeight,
      fileCardHeight
    )

  const renderCombinedGrid =
    useCallback(
      (item: DetailGridItem) => {
        if (item.kind === 'folder') {
          const sub =
            joinPath(
              folderPath,
              item.name
            )

          return (
            <ImageFolderCard
              lastOpenedEntry={lastOpenedMarker?.kind === 'folder' && lastOpenedMarker.name === item.name ? lastOpenedMarker.entry : undefined}
              key={`${sub}:v${
                coverVersion[sub] || 0
              }`}
              folderPath={sub}
              meta={
                data.folderMeta[sub] ||
                null
              }
              isPinned={data.pinned.includes(
                sub
              )}
              isHidden={data.hidden.includes(
                sub
              )}
              isWatched={data.folderWatched.includes(
                sub
              )}
              tagDefs={data.tagDefs}
              showOriginalName={false}
              onEnter={() => enterSubfolder(sub, data.folderMeta[sub]?.name || item.name)}
              onContextMenu={e =>
                handleSubfolderContextMenu(
                  e,
                  sub
                )
              }
              size={cardSize}
              selectMode={selectMode}
              isSelected={selected.has(sub)}
              onSelectToggle={() =>
                toggleSelect(sub)
              }
              enableAnimation={false}
              onCoverResolved={() =>
                markCoverResolved(sub)
              }
            />
          )
        }

        const f = item.name
        const filePath =
          joinPath(
            folderPath,
            f
          )

        const ext =
          f.slice(
            f.lastIndexOf('.')
          )

        const kind =
          classifyImageResource(ext)!

        return (
          <ImageFileCard
            lastOpenedEntry={lastOpenedMarker?.kind === 'file' && lastOpenedMarker.name === f ? lastOpenedMarker.entry : undefined}
            key={`${filePath}:v${
              coverVersion[filePath] || 0
            }`}
            filePath={filePath}
            fileName={f}
            kind={kind}
            isWatched={watchedSet.has(
              filePath
            )}
            tagIds={
              data.fileTags[filePath] ||
              []
            }
            tagDefs={data.tagDefs}
            onOpen={() =>
              openFile(filePath)
            }
            onContextMenu={e =>
              handleFileContextMenu(
                e,
                filePath
              )
            }
            selectMode={selectMode}
            isSelected={selected.has(
              filePath
            )}
            onSelectToggle={() =>
              toggleSelect(filePath)
            }
            size={cardSize}
            onCoverResolved={() =>
              markCoverResolved(
                filePath
              )
            }
            onCoverStart={() =>
              markCoverSeen(
                filePath
              )
            }
          />
        )
      },
      [
        folderPath,
        data,
        selectMode,
        selected,
        cardSize,
        coverVersion,
        watchedSet,
        lastOpenedMarker,
        enterSubfolder,
        markCoverResolved,
        markCoverSeen,
      ]
    )

  const renderCombinedList =
    useCallback(
      (
        item: DetailGridItem,
        i: number
      ) => {
        if (item.kind === 'folder') {
          const sub =
            joinPath(
              folderPath,
              item.name
            )

          return (
            <ImageFolderRow
              compact
              lastOpenedEntry={lastOpenedMarker?.kind === 'folder' && lastOpenedMarker.name === item.name ? lastOpenedMarker.entry : undefined}
              key={`${sub}:v${
                coverVersion[sub] || 0
              }`}
              folderPath={sub}
              meta={
                data.folderMeta[sub] ||
                null
              }
              isPinned={data.pinned.includes(
                sub
              )}
              isWatched={data.folderWatched.includes(
                sub
              )}
              tagDefs={data.tagDefs}
              showOriginalName={false}
              onEnter={() => enterSubfolder(sub, data.folderMeta[sub]?.name || item.name)}
              onContextMenu={e =>
                handleSubfolderContextMenu(
                  e,
                  sub
                )
              }
              even={i % 2 === 0}
              selectMode={selectMode}
              isSelected={selected.has(sub)}
              onSelectToggle={() =>
                toggleSelect(sub)
              }
              onCoverResolved={() =>
                markCoverResolved(sub)
              }
            />
          )
        }

        const f = item.name
        const filePath =
          joinPath(
            folderPath,
            f
          )

        const ext =
          f.slice(
            f.lastIndexOf('.')
          )

        const kind =
          classifyImageResource(ext)!

        return (
          <ImageFileRow
            sizeBytes={fileSizes[f]}
            key={`${filePath}:v${
              coverVersion[filePath] || 0
            }`}
            filePath={filePath}
            fileName={f}
            kind={kind}
            isWatched={watchedSet.has(
              filePath
            )}
            tagIds={
              data.fileTags[filePath] ||
              []
            }
            tagDefs={data.tagDefs}
            lastOpenedEntry={lastOpenedMarker?.kind === 'file' && lastOpenedMarker.name === f ? lastOpenedMarker.entry : undefined}
            onOpen={() =>
              openFile(filePath)
            }
            onContextMenu={e =>
              handleFileContextMenu(
                e,
                filePath
              )
            }
            selectMode={selectMode}
            isSelected={selected.has(
              filePath
            )}
            onSelectToggle={() =>
              toggleSelect(filePath)
            }
            even={i % 2 === 0}
            onCoverResolved={() =>
              markCoverResolved(
                filePath
              )
            }
            onCoverStart={() =>
              markCoverSeen(
                filePath
              )
            }
          />
        )
      },
      [
        folderPath,
        data,
        selectMode,
        selected,
        coverVersion,
        watchedSet,
        lastOpenedMarker,
        enterSubfolder,
        markCoverResolved,
        markCoverSeen,
        fileSizes,
      ]
    )

  const isSearchActive =
    normalizedSearch.length > 0

  const hasRawItems =
    subdirs.length > 0 ||
    files.length > 0

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* 工具栏 */}
      <div
        className="kq-tools flex items-center flex-wrap gap-2 border-b shrink-0"
        style={{
          borderColor:
            'var(--kq-border)',
        }}
      >
        <button
          className="px-2 py-1 text-xs rounded"
          style={{
            backgroundColor:
              viewMode === 'list'
                ? 'var(--kq-accent)'
                : 'var(--kq-bg-card)',
            color:
              viewMode === 'list'
                ? '#fff'
                : 'var(--kq-text-primary)',
          }}
          onClick={() =>
            setViewMode('list')
          }
        >
          ☰ 列表
        </button>

        <button
          className="px-2 py-1 text-xs rounded"
          style={{
            backgroundColor:
              viewMode === 'grid'
                ? 'var(--kq-accent)'
                : 'var(--kq-bg-card)',
            color:
              viewMode === 'grid'
                ? '#fff'
                : 'var(--kq-text-primary)',
          }}
          onClick={() =>
            setViewMode('grid')
          }
        >
          ▦ 宫格
        </button>

        <SortMenu
          sortKey={detailSort.sortKey}
          sortDesc={detailSort.sortDesc}
          sortKey2={detailSort.sortKey2}
          sortDesc2={detailSort.sortDesc2}
          options={DETAIL_SORT_OPTIONS}
          fileSizeSort={sizeSort}
          onFileSizeSortChange={files.length ? setSizeSort : undefined}
          fileSizeLoading={sizeLoading}
          onChange={patch => setDetailSort(prev => ({
            sortKey: patch.sortKey ?? prev.sortKey,
            sortDesc: patch.sortDesc ?? prev.sortDesc,
            sortKey2: patch.sortKey2 !== undefined ? patch.sortKey2 : prev.sortKey2,
            sortDesc2: patch.sortDesc2 ?? prev.sortDesc2,
          }))}
        />

        <button
          className="px-2 py-1 text-xs rounded ml-2"
          style={{
            backgroundColor:
              selectMode
                ? 'var(--kq-accent)'
                : 'var(--kq-bg-card)',
            color:
              selectMode
                ? '#fff'
                : 'var(--kq-text-primary)',
          }}
          onClick={() => {
            setSelectMode(m => !m)
            setSelected(
              new Set()
            )
          }}
        >
          ☑ 多选
        </button>

        {folderStats && (
          <span
            className="text-xs ml-1"
            style={{
              color:
                'var(--kq-text-dim)',
            }}
          >
            共 {folderStats.itemCount} 项
            {folderStats.totalSize > 0 &&
              ` · ${formatBytes(
                folderStats.totalSize
              )}`}
            {folderStats.hasSubdirs &&
              '（不含子文件夹）'}
          </span>
        )}

        {isSearchActive && (
          <span
            className="text-xs ml-1"
            style={{
              color:
                'var(--kq-accent)',
            }}
          >
            搜索「{searchQuery}」·{' '}
            {combinedItems.length} 个结果
          </span>
        )}

        <button
          className="px-2 py-1 text-xs rounded border disabled:opacity-50"
          style={{
            borderColor:
              'var(--kq-border)',
            color:
              'var(--kq-text-primary)',
          }}
          disabled={oversizedBusy}
          onClick={
            handleFetchOversized
          }
          title="找出这个文件夹里因为体积超过默认上限被跳过的压缩包/电子书，强制重新获取封面"
        >
          ⚡{' '}
          {oversizedBusy
            ? '获取中…'
            : '获取超大文件封面'}
        </button>

        {/* 筛选 */}
        <FilterPopover
          active={filterActive}
        >
          <div>
            <div
              className="text-[11px] mb-1.5"
              style={{
                color:
                  'var(--kq-text-dim)',
              }}
            >
              资源类型
            </div>

            <div className="flex flex-wrap gap-1">
              {(
                [
                  'image',
                  'archive',
                  'ebook',
                  'video',
                  'other',
                ] as const
              ).map(kind => (
                <button
                  key={kind}
                  onClick={() =>
                    toggleType(kind)
                  }
                  className="px-1.5 py-0.5 text-[10px] rounded border"
                  style={{
                    borderColor:
                      typeFilter[kind]
                        ? 'var(--kq-accent)'
                        : 'var(--kq-border)',
                    backgroundColor:
                      typeFilter[kind]
                        ? 'var(--kq-accent)'
                        : 'transparent',
                    color:
                      typeFilter[kind]
                        ? '#fff'
                        : 'var(--kq-text-dim)',
                  }}
                >
                  {kind === 'image'
                    ? '🖼️ 图片'
                    : kind === 'archive'
                      ? '📦 压缩包'
                      : kind === 'ebook'
                        ? '📖 电子书'
                        : kind === 'video'
                          ? '🎬 视频'
                          : '📄 其他'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div
              className="text-[11px] mb-1.5"
              style={{
                color:
                  'var(--kq-text-dim)',
              }}
            >
              观看状态
            </div>

            <select
              className="w-full px-2 py-1 text-xs rounded bg-transparent border"
              style={{
                borderColor:
                  'var(--kq-border)',
                color:
                  'var(--kq-text-primary)',
              }}
              value={watchedFilter}
              onChange={e =>
                setWatchedFilter(
                  e.target.value as
                    | 'all'
                    | 'watched'
                    | 'unwatched'
                )
              }
            >
              <option value="all">
                全部
              </option>
              <option value="watched">
                已看
              </option>
              <option value="unwatched">
                未看
              </option>
            </select>
          </div>

          <div>
            <div
              className="text-[11px] mb-1.5"
              style={{
                color:
                  'var(--kq-text-dim)',
              }}
            >
              标签
            </div>

            <div className="flex flex-wrap gap-1">
              {data.tagDefs.map(tag => (
                <button
                  key={tag.id}
                  onClick={() =>
                    setTagFilter(f =>
                      f.includes(tag.id)
                        ? f.filter(
                            t =>
                              t !== tag.id
                          )
                        : [
                            ...f,
                            tag.id,
                          ]
                    )
                  }
                  className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border"
                  style={{
                    borderColor:
                      tagFilter.includes(
                        tag.id
                      )
                        ? tag.color
                        : 'var(--kq-border)',
                    backgroundColor:
                      tagFilter.includes(
                        tag.id
                      )
                        ? tag.color
                        : 'transparent',
                    color:
                      tagFilter.includes(
                        tag.id
                      )
                        ? '#fff'
                        : 'var(--kq-text-dim)',
                  }}
                >
                  {tag.type ===
                    'color' && (
                    <span
                      className="w-2 h-2 rounded-full inline-block"
                      style={{
                        backgroundColor:
                          tagFilter.includes(
                            tag.id
                          )
                            ? '#fff'
                            : tag.color,
                      }}
                    />
                  )}

                  {tag.label}
                </button>
              ))}

              {data.tagDefs.length ===
                0 && (
                <span
                  className="text-[10px]"
                  style={{
                    color:
                      'var(--kq-text-dim)',
                  }}
                >
                  还没有标签
                </span>
              )}
            </div>
          </div>
        </FilterPopover>

        {selectMode &&
          selected.size > 0 && (
            <div className="flex items-center gap-1 ml-auto">
              <span
                className="text-xs"
                style={{
                  color:
                    'var(--kq-text-dim)',
                }}
              >
                已选 {selected.size}
              </span>

              <button
                className="px-2 py-1 text-xs rounded"
                style={{
                  backgroundColor:
                    '#aa3a3a',
                  color: '#fff',
                }}
                onClick={
                  handleBatchDelete
                }
              >
                🗑 移入回收站
              </button>
            </div>
          )}
      </div>

      {oversizedProgress && (
        <div
          className="flex items-center gap-2 px-3 py-1.5 text-xs shrink-0 border-b"
          style={{
            borderColor:
              'var(--kq-border)',
            color:
              'var(--kq-text-dim)',
          }}
        >
          <span>
            ⚡ 正在获取超大文件封面{' '}
            {oversizedProgress.done}/
            {oversizedProgress.total}
          </span>

          <div className="flex-1" />

          {oversizedBusy && (
            <button
              onClick={
                handleCancelOversized
              }
              className="px-2 py-0.5 text-[11px] rounded border hover:opacity-80"
              style={{
                borderColor:
                  'var(--kq-border)',
                color:
                  'var(--kq-text-primary)',
              }}
            >
              ✕ 取消
            </button>
          )}
        </div>
      )}

      {!oversizedProgress &&
        coverProgress && (
          <div
            className="flex items-center gap-2 px-3 py-1.5 text-xs shrink-0 border-b"
            style={{
              borderColor:
                'var(--kq-border)',
              color:
                'var(--kq-text-dim)',
            }}
          >
            <span>
              🖼️ 正在获取封面{' '}
              {coverProgress.done}/
              {coverProgress.total}
            </span>
          </div>
        )}

      {/* 子文件夹 + 文件统一虚拟滚动 */}
      <div
        className="relative flex-1 overflow-hidden"
        onWheel={
          scrollReveal.onWheel
        }
      >
        {combinedItems.length === 0 ? (
          <div
            className="flex items-center justify-center h-full text-sm"
            style={{
              color:
                'var(--kq-empty-text)',
            }}
          >
            {!hasRawItems
              ? '这个文件夹是空的'
              : isSearchActive
                ? `没有找到「${searchQuery}」相关内容`
                : '没有符合筛选条件的文件'}
          </div>
        ) : viewMode ===
          'grid' ? (
          <VirtualGrid
            items={combinedItems}
            itemKey={
              combinedItemKey
            }
            cardWidth={cardSize}
            cardHeight={
              combinedCardHeight
            }
            scrollKey={`image-detail:${folderPath}`}
            renderItem={
              renderCombinedGrid
            }
          />
        ) : (
          <VirtualList
            header={<FileSizeHeader />}
            items={combinedItems}
            itemKey={
              combinedItemKey
            }
            rowHeight={44}
            scrollKey={`image-detail-list:${folderPath}`}
            renderItem={
              renderCombinedList
            }
          />
        )}

        {viewMode === 'grid' && (
          <ZoomSlider
            value={cardSize}
            min={100}
            max={220}
            step={10}
            onChange={
              handleCardSizeChange
            }
            visible={
              scrollReveal.visible
            }
            onMouseEnter={
              scrollReveal.onMouseEnter
            }
            onMouseLeave={
              scrollReveal.onMouseLeave
            }
          />
        )}
      </div>
    </div>
  )
}
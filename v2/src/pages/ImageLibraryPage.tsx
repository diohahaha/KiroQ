import { compareNames } from '@shared/sort'
import { List, Grid3X3, Type, ListChecks } from 'lucide-react'
/**
 * 图片库首页 — 镜像 src/pages/LibraryPage.tsx 的结构，数据全部走 useImageLibraryStore[cite: 9]。
 * 文件夹列表来自 imageScanRoot() 的 subdirs（磁盘实际情况），folderMeta/tags/pinned/hidden
 * 只是叠加在上面的"附加信息"，新文件夹哪怕从没打开过也会出现在列表里[cite: 9]。
 *
 * 空文件夹判定 / 类型筛选都用浅层 imageScanFolder（只读目录列表，不涉及解压），
 * 和封面生成（会解压 zip/cbz/epub）是两回事，不能混在一起，否则筛选本身也会变卡[cite: 9]。
 */
import { useEffect, useMemo, useState, useCallback, useRef, useDeferredValue } from 'react'
import { useImageLibraryStore } from '@/state/imageLibraryStore'
import { useNavigationStore } from '@/state/navigationStore'
import { useUiStore } from '@/state/uiStore'
import { useContextMenu } from '@/hooks/useContextMenu'
import { ImageFolderCard } from '@/components/grid/ImageFolderCard'
import { ImageFolderRow } from '@/components/grid/ImageFolderRow'
import { VirtualGrid } from '@/components/grid/VirtualGrid'
import { VirtualList } from '@/components/grid/VirtualList'
import { FileSizeHeader } from '@/components/grid/FileSizeColumn'
import { FilterPopover } from '@/components/common/FilterPopover'
import { SortMenu } from '@/components/common/SortMenu'
import { ZoomSlider } from '@/components/common/ZoomSlider'
import { useScrollReveal } from '@/hooks/useScrollReveal'
import { joinPath } from '@/utils/path'
import { useLibraryView } from '@/hooks/useLibraryView'
import { runWithConcurrency } from '@/utils/async'
import { buildTagSubmenu, resolveTagToggle } from '@/utils/imageContextMenu'
import { IMAGE_SORT_OPTIONS } from '@shared/types'
import type { ImageSortKey, ImageResourceKind } from '@shared/types'
import { classifyImageResource } from '@shared/types'

export function ImageLibraryPage() {
  const {
    data, loaded, setRoot, togglePin, toggleHide, toggleFolderWatched, setFolderTags,
    batchTogglePin, batchToggleHide, batchDelete, saveFilter, setSort,
  } = useImageLibraryStore()
  const push = useNavigationStore(s => s.push)
  const searchQuery = useUiStore(s => s.filterQuery)
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const { show } = useContextMenu()

  const [subdirs, setSubdirs] = useState<string[]>([])
  const [scanFailed, setScanFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [scanned, setScanned] = useState(false)
  const [shallow, setShallow] = useState<Record<string, { subdirs: string[]; files: string[] }>>({})
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [showOriginalName, setShowOriginalName] = useState(false)
  const [watchedFilter, setWatchedFilter] = useState<'all' | 'watched' | 'unwatched'>('all')
  const [tagFilter, setTagFilter] = useState<string[]>([])
  const [viewMode, setViewMode] = useLibraryView('image')
  const [cardSize, setCardSize] = useState(() => Number(localStorage.getItem('kq-card-size-image-library')) || 160)
  const saveSizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollReveal = useScrollReveal()


  useEffect(() => {
    if (loaded && !data.root) {
      window.api.pickFolder().then((picked) => { if (picked) setRoot(picked) })
    }
  }, [loaded, data.root])

  useEffect(() => {
    setSelected(new Set())
    setSelectMode(false)
    setSubdirs([])
    setScanFailed(false)
    if (!data.root) return
    let cancelled = false
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    setScanned(false)
    setShallow({})

    window.api.imageScanRoot(data.root).then(async (res) => {
      if (cancelled) return
      if (res.readFailed) { setScanFailed(true); return }
      setSubdirs(res.subdirs)
      // 先让文件夹卡片显示出来，空文件夹/类型筛选信息边扫边补
      setScanned(true)

      const entries: Record<string, { subdirs: string[]; files: string[] }> = {}
      const flush = () => {
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
        if (cancelled) return
        setShallow({ ...entries })
      }
      const scheduleFlush = () => {
        if (flushTimer) return
        flushTimer = setTimeout(() => { flushTimer = null; flush() }, 120)
      }

      await runWithConcurrency(res.subdirs, 6, async (d) => {
        if (cancelled) return
        const fp = joinPath(data.root, d)
        try {
          const result = await window.api.imageScanFolder(fp)
          if (!result.readFailed) entries[fp] = result
        } catch {
          return
        }
        if (!cancelled) scheduleFlush()
      })

      flush()
    }).catch(() => { if (!cancelled) setScanFailed(true) })

    return () => {
      cancelled = true
      if (flushTimer) clearTimeout(flushTimer)
    }
  }, [data.root, retry])

  // 文件夹的「最近打开」= 其下所有文件 lastOpened 的最大值（含多级子文件夹）
  const folderLastOpened = useMemo(() => {
    const map: Record<string, number> = {}
    const root = (data.root || '').replace(/[\\/]+$/, '')
    for (const [file, ts] of Object.entries(data.lastOpened || {})) {
      let dir = file.replace(/[\\/][^\\/]*$/, '')
      while (dir) {
        if (!map[dir] || ts > map[dir]) map[dir] = ts
        if (dir === root) break
        const parent = dir.replace(/[\\/][^\\/]*$/, '')
        if (parent === dir) break
        dir = parent
      }
    }
    return map
  }, [data.lastOpened, data.root])

  const folders = useMemo(() => {
    const hidden = new Set(data.hidden)
    const pinned = new Set(data.pinned)
    let list = subdirs.map(d => joinPath(data.root, d))
    list = list.filter(p => !hidden.has(p))

    // 空文件夹自动隐藏
    if (data.autoFilterEmpty) {
      list = list.filter(p => {
        const s = shallow[p]
        if (!s) return true
        return s.files.length > 0 || s.subdirs.length > 0
      })
    }

    // 自定义关键词过滤（精确匹配文件夹名）
    if (data.filterKeywords) {
      const kws = data.filterKeywords.split(',').map(k => k.trim().toLowerCase()).filter(Boolean)
      if (kws.length > 0) {
        list = list.filter(p => {
          const name = p.split(/[\\/]/).pop()?.toLowerCase().trim() || ''
          return !kws.includes(name)
        })
      }
    }

    // 按资源类型筛选
    const { image, archive, ebook, video, other } = data.typeFilter || {}
    if (!(image && archive && ebook && video && other)) {
      list = list.filter(p => {
        const s = shallow[p]
        if (!s || s.files.length === 0) return true
        return s.files.some(f => {
          const ext = f.slice(f.lastIndexOf('.'))
          const kind = classifyImageResource(ext) as ImageResourceKind
          if (kind === 'image') return image
          if (kind === 'archive') return archive
          if (kind === 'ebook') return ebook
          if (kind === 'video') return video
          return other
        })
      })
    }

    // === 搜索过滤（防空 + 显示名/磁盘名双匹配）===
    const q = (deferredSearchQuery || '').trim().toLowerCase()
    if (q) {
      list = list.filter(p => {
        if (!p) return false
        const metaName = data.folderMeta?.[p]?.name || ''
        const folderName = p.split(/[\\/]/).pop() || ''
        return metaName.toLowerCase().includes(q) || folderName.toLowerCase().includes(q)
      })
    }

    // 观看状态过滤
    if (watchedFilter !== 'all') {
      list = list.filter(p => {
        const w = (data.folderWatched || []).includes(p)
        return watchedFilter === 'watched' ? w : !w
      })
    }

    // 标签过滤
    if (tagFilter.length > 0) {
      list = list.filter(p => {
        const tags = data.folderMeta?.[p]?.tags || []
        return tagFilter.some(t => tags.includes(t))
      })
    }

    // 排序：主排序 + 次要排序，置顶始终优先
    const sortKey = data.sortKey || 'name'
    const sortKey2 = data.sortKey2 ?? null
    const desc = !!data.sortDesc
    const desc2 = !!data.sortDesc2

    const valueOf = (p: string, key: ImageSortKey): number | string => {
      switch (key) {
        case 'added_time': return (data.addedTime || {})[p] || 0
        case 'last_opened': return folderLastOpened[p] || 0
        default: return data.folderMeta?.[p]?.name || p
      }
    }
    const compareBy = (a: string, b: string, key: ImageSortKey): number => {
      const av = valueOf(a, key)
      const bv = valueOf(b, key)
      if (typeof av === 'string' && typeof bv === 'string') {
        return compareNames(av, bv)
      }
      return (av as number) - (bv as number)
    }

    list.sort((a, b) => {
      const ap = pinned.has(a)
      const bp = pinned.has(b)
      if (ap !== bp) return ap ? -1 : 1

      let cmp = compareBy(a, b, sortKey)
      if (cmp !== 0) return desc ? -cmp : cmp

      if (sortKey2 && sortKey2 !== sortKey) {
        cmp = compareBy(a, b, sortKey2)
        if (cmp !== 0) return desc2 ? -cmp : cmp
      }

      return compareNames(a, b)
    })

    return list
  }, [subdirs, shallow, data, deferredSearchQuery, watchedFilter, tagFilter, folderLastOpened])

  const handleCardSizeChange = useCallback((v: number) => {
    setCardSize(v)
    if (saveSizeTimer.current) clearTimeout(saveSizeTimer.current)
    saveSizeTimer.current = setTimeout(() => {
      localStorage.setItem('kq-card-size-image-library', String(v))
    }, 300)
  }, [])

  const [coverVersion, setCoverVersion] = useState<Record<string, number>>({})
  const bumpCoverVersion = useCallback((p: string) => {
    setCoverVersion(v => ({ ...v, [p]: (v[p] || 0) + 1 }))
  }, [])

  async function handleFolderContextMenu(e: React.MouseEvent, folderPath: string) {
    e.preventDefault()
    const isPinned = (data.pinned || []).includes(folderPath)
    const isHidden = (data.hidden || []).includes(folderPath)
    const isWatched = (data.folderWatched || []).includes(folderPath)
    const currentTags = data.folderMeta?.[folderPath]?.tags || []

    const result = await show([
      { id: 'open-folder', label: '📂 打开文件位置' },
      { id: 'sep1', label: '', type: 'separator' },
      { id: 'pin', label: isPinned ? '📌 取消置顶' : '📌 置顶' },
      { id: 'hide', label: isHidden ? '👁 取消隐藏' : '👁 隐藏' },
      { id: 'watched', label: isWatched ? '✗ 标记未看' : '✓ 标记已看' },
      { id: 'sep2', label: '', type: 'separator' },
      buildTagSubmenu(data.tagDefs || [], currentTags),
      { id: 'refresh-cover', label: '🔄 重新获取封面' },
      { id: 'sep3', label: '', type: 'separator' },
      { id: 'delete', label: '🗑 移入回收站' },
    ])
    if (!result) return

    if (result === 'open-folder') window.api.openFolder(folderPath)
    else if (result === 'pin') togglePin(folderPath)
    else if (result === 'hide') toggleHide(folderPath)
    else if (result === 'watched') toggleFolderWatched(folderPath)
    else if (result === 'refresh-cover') { await window.api.imageRegenerateFolderCover(folderPath); bumpCoverVersion(folderPath) }
    else if (result === 'delete') {
      const deleted = await batchDelete([folderPath])
      if (deleted?.length) setSubdirs(s => s.filter(d => joinPath(data.root, d) !== folderPath))
    } else {
      const next = resolveTagToggle(result, currentTags)
      if (next) setFolderTags(folderPath, next)
    }
  }

  function enterFolder(folderPath: string) {
    const name = data.folderMeta?.[folderPath]?.name || folderPath.split(/[\\/]/).pop() || folderPath
    push({ path: folderPath, name })
  }

  function toggleSelect(p: string) {
    setSelected(s => {
      const next = new Set(s)
      if (next.has(p)) next.delete(p); else next.add(p)
      return next
    })
  }

  async function handleBatchDelete() {
    if (selected.size === 0) return
    const paths = Array.from(selected)
    const deleted = await batchDelete(paths)
    if (!deleted?.length) return
    setSubdirs(s => s.filter(d => !deleted.includes(joinPath(data.root, d))))
    const remaining = new Set(paths.filter(p => !deleted.includes(p)))
    setSelected(remaining)
    setSelectMode(remaining.size > 0)
  }

  const toggleType = useCallback((kind: 'image' | 'archive' | 'ebook' | 'video' | 'other') => {
    saveFilter({ typeFilter: { ...data.typeFilter, [kind]: !data.typeFilter[kind] } })
  }, [data.typeFilter, saveFilter])

  const filterActive = watchedFilter !== 'all' || tagFilter.length > 0 ||
    Object.values(data.typeFilter || {}).some(v => !v) || !data.autoFilterEmpty

  if (!data.root) {
    return (
      <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--kq-empty-text)' }}>
        请选择图片库根目录…
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* 工具栏 */}
      <div className="kq-tools flex items-center flex-wrap gap-2 border-b shrink-0" style={{ borderColor: 'var(--kq-border)' }}>
        <button
          className="px-2 py-1 text-xs rounded"
          style={{ backgroundColor: selectMode ? 'var(--kq-accent)' : 'var(--kq-bg-card)', color: selectMode ? '#fff' : 'var(--kq-text-primary)' }}
          onClick={() => { setSelectMode(m => !m); setSelected(new Set()) }}
        ><ListChecks size={15} /> 多选</button>

        {/* 列表/宫格切换 */}
        <div className="flex items-center rounded-md overflow-hidden border" style={{ borderColor: 'var(--kq-border)' }}>
          <button onClick={() => setViewMode('list')}
            className="px-2 py-1 text-xs"
            style={{ backgroundColor: viewMode === 'list' ? 'var(--kq-accent)' : 'var(--kq-bg-card)', color: viewMode === 'list' ? '#fff' : 'var(--kq-text-primary)' }}
          ><List size={15} /> 列表</button>
          <button onClick={() => setViewMode('grid')}
            className="px-2 py-1 text-xs"
            style={{ backgroundColor: viewMode === 'grid' ? 'var(--kq-accent)' : 'var(--kq-bg-card)', color: viewMode === 'grid' ? '#fff' : 'var(--kq-text-primary)' }}
          ><Grid3X3 size={15} /> 宫格</button>
        </div>

        <button className="px-2 py-1 text-xs rounded" style={{ backgroundColor: 'var(--kq-bg-card)', color: 'var(--kq-text-primary)' }}
          onClick={() => setShowOriginalName(v => !v)}>
          <Type size={14} /> {showOriginalName ? '原名' : '短名'}
        </button>

        {/* 排序 */}
        <SortMenu
          sortKey={data.sortKey || 'name'}
          sortDesc={!!data.sortDesc}
          sortKey2={data.sortKey2 ?? null}
          sortDesc2={!!data.sortDesc2}
          options={IMAGE_SORT_OPTIONS}
          onChange={patch => {
            const key = patch.sortKey ?? (data.sortKey || 'name')
            const desc = patch.sortDesc ?? data.sortDesc
            const key2 = patch.sortKey2 !== undefined ? patch.sortKey2 : (data.sortKey2 ?? null)
            const desc2 = patch.sortDesc2 ?? (data.sortDesc2 ?? false)
            setSort(key, desc, key2, desc2)
          }}
        />

        {/* 筛选面板 */}
        <FilterPopover active={filterActive}>
          <div>
            <div className="text-[11px] mb-1.5" style={{ color: 'var(--kq-text-dim)' }}>资源类型</div>
            <div className="flex flex-wrap gap-1">
              {(['image', 'archive', 'ebook', 'video', 'other'] as const).map(kind => (
                <button
                  key={kind}
                  onClick={() => toggleType(kind)}
                  className="px-1.5 py-0.5 text-[10px] rounded border"
                  style={{
                    borderColor: data.typeFilter?.[kind] ? 'var(--kq-accent)' : 'var(--kq-border)',
                    backgroundColor: data.typeFilter?.[kind] ? 'var(--kq-accent)' : 'transparent',
                    color: data.typeFilter?.[kind] ? '#fff' : 'var(--kq-text-dim)',
                  }}
                >
                  {kind === 'image' ? '🖼️ 图片' : kind === 'archive' ? '📦 压缩包' : kind === 'ebook' ? '📖 电子书'
                    : kind === 'video' ? '🎬 视频' : '📄 其他'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-[11px] mb-1.5" style={{ color: 'var(--kq-text-dim)' }}>观看状态</div>
            <select
              className="w-full px-2 py-1 text-xs rounded bg-transparent border"
              style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}
              value={watchedFilter}
              onChange={e => setWatchedFilter(e.target.value as any)}
            >
              <option value="all">全部</option>
              <option value="watched">已看</option>
              <option value="unwatched">未看</option>
            </select>
          </div>

          <div>
            <div className="text-[11px] mb-1.5" style={{ color: 'var(--kq-text-dim)' }}>标签</div>
            <div className="flex flex-wrap gap-1">
              {(data.tagDefs || []).map(tag => (
                <button
                  key={tag.id}
                  onClick={() => setTagFilter(f => f.includes(tag.id) ? f.filter(t => t !== tag.id) : [...f, tag.id])}
                  className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border"
                  style={{
                    borderColor: tagFilter.includes(tag.id) ? tag.color : 'var(--kq-border)',
                    backgroundColor: tagFilter.includes(tag.id) ? tag.color : 'transparent',
                    color: tagFilter.includes(tag.id) ? '#fff' : 'var(--kq-text-dim)',
                  }}
                >
                  {tag.type === 'color' && (
                    <span className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: tagFilter.includes(tag.id) ? '#fff' : tag.color }} />
                  )}
                  {tag.label}
                </button>
              ))}
              {(!data.tagDefs || data.tagDefs.length === 0) && <span className="text-[10px]" style={{ color: 'var(--kq-text-dim)' }}>还没有标签</span>}
            </div>
          </div>

          <label className="flex items-center justify-between cursor-pointer pt-1 border-t" style={{ borderColor: 'var(--kq-border)' }}>
            <span className="text-xs" style={{ color: 'var(--kq-text-primary)' }}>🗂 空文件夹自动隐藏</span>
            <input type="checkbox" checked={data.autoFilterEmpty}
              onChange={() => saveFilter({ autoFilterEmpty: !data.autoFilterEmpty })}
              className="w-4 h-4 rounded" />
          </label>
        </FilterPopover>

        {selectMode && selected.size > 0 && (
          <div className="flex items-center gap-1 ml-auto">
            <span className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>已选 {selected.size}</span>
            <button className="px-2 py-1 text-xs rounded" style={{ backgroundColor: 'var(--kq-btn)', color: '#fff' }}
              onClick={() => batchTogglePin(Array.from(selected))}>置顶</button>
            <button className="px-2 py-1 text-xs rounded" style={{ backgroundColor: 'var(--kq-btn)', color: '#fff' }}
              onClick={() => batchToggleHide(Array.from(selected))}>隐藏</button>
            <button className="px-2 py-1 text-xs rounded" style={{ backgroundColor: '#aa3a3a', color: '#fff' }}
              onClick={handleBatchDelete}>🗑 移入回收站</button>
          </div>
        )}
      </div>

      {/* 视图展现 */}
      <div className="relative flex-1 overflow-hidden" onWheel={scrollReveal.onWheel}>
        {scanFailed ? (
          <div className="flex items-center justify-center gap-3 h-full text-sm">
            图片目录读取失败
            <button className="underline" onClick={() => setRetry(n => n + 1)}>重新扫描</button>
          </div>
        ) : !scanned ? (
          <div className="flex items-center justify-center h-full text-sm" style={{ color: 'var(--kq-empty-text)' }}>扫描中…</div>
        ) : folders.length === 0 ? (
          <div className="flex items-center justify-center h-full text-sm" style={{ color: 'var(--kq-empty-text)' }}>
            {subdirs.length ? '没有符合当前条件的文件夹' : '没有找到图片文件夹'}
          </div>
        ) : viewMode === 'grid' ? (
          <VirtualGrid
            items={folders}
            itemKey={p => p}
            cardWidth={cardSize}
            cardHeight={Math.round((cardSize - 6) * (200 / 154)) + 56}
            scrollKey={`image-library:${data.root}`}
            renderItem={p => (
              <ImageFolderCard
                key={`${p}:v${coverVersion[p] || 0}`}
                folderPath={p}
                meta={data.folderMeta?.[p] || null}
                isPinned={(data.pinned || []).includes(p)}
                isHidden={(data.hidden || []).includes(p)}
                isWatched={(data.folderWatched || []).includes(p)}
                tagDefs={data.tagDefs || []}
                showOriginalName={showOriginalName}
                onEnter={() => enterFolder(p)}
                onContextMenu={(e) => handleFolderContextMenu(e, p)}
                selectMode={selectMode}
                isSelected={selected.has(p)}
                onSelectToggle={() => toggleSelect(p)}
                size={cardSize}
                enableAnimation={false}
              />
            )}
          />
        ) : (
          <VirtualList
            header={<FileSizeHeader />}
            items={folders}
            itemKey={p => p}
            rowHeight={44}
            scrollKey={`image-library-list:${data.root}`}
            renderItem={(p, i) => (
              <ImageFolderRow
                key={`${p}:v${coverVersion[p] || 0}`}
                folderPath={p}
                meta={data.folderMeta?.[p] || null}
                isPinned={(data.pinned || []).includes(p)}
                isWatched={(data.folderWatched || []).includes(p)}
                tagDefs={data.tagDefs || []}
                showOriginalName={showOriginalName}
                onEnter={() => enterFolder(p)}
                onContextMenu={(e) => handleFolderContextMenu(e, p)}
                selectMode={selectMode}
                isSelected={selected.has(p)}
                onSelectToggle={() => toggleSelect(p)}
                even={i % 2 === 0}
              />
            )}
          />
        )}

        {viewMode === 'grid' && (
          <ZoomSlider
            value={cardSize} min={110} max={240} step={10}
            onChange={handleCardSizeChange}
            visible={scrollReveal.visible}
            onMouseEnter={scrollReveal.onMouseEnter}
            onMouseLeave={scrollReveal.onMouseLeave}
          />
        )}
      </div>
    </div>
  )
}
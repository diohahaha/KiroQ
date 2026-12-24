import { compareNames } from '@shared/sort'
import type { ScanResult } from '@shared/types'
/**
 * 详情页 — 已核对旧版 ui/detail.py + ui/video_list.py
 */
import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { List, Grid3X3, Play, ExternalLink } from 'lucide-react'
import { AnimeCard } from '@/components/grid/AnimeCard'
import { useLibraryStore } from '@/state/libraryStore'
import { useNavigationStore } from '@/state/navigationStore'
import { recycleVideoPath, useUiStore } from '@/state/uiStore'
import { useSettingsStore } from '@/state/settingsStore'
import { useContextMenu } from '@/hooks/useContextMenu'
import { useVideoThumbnail } from '@/hooks/useVideoThumbnail'
import { np, joinPath } from '@/utils/path'
import { cleanSearchKeyword, cleanDisplayName } from '@/utils/cleanName'
import { useFileSizeSort, useListFileSizes } from '@/hooks/useListFileSizes'
import { sortFileNamesBySize } from '@/utils/fileSizes'
import { FileSizeCell, FileSizeHeader } from '@/components/grid/FileSizeColumn'
import { SortMenu } from '@/components/common/SortMenu'

interface Props { folderPath: string }

/** 秒 → MM:SS 或 H:MM:SS (增加了非数字保护) */
function fmtDur(sec: number): string {
  if (typeof sec !== 'number' || isNaN(sec)) return '0:00'
  const s = Math.floor(sec); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}

function EpisodeThumbnail({ videoPath, fileName, durationSec }: {
  videoPath: string; fileName: string; durationSec?: number
}) {
  const { targetRef, thumbnailSrc, onThumbnailError } = useVideoThumbnail(videoPath, 360, 240)
  return (
    <div ref={targetRef} className="w-full h-[120px] relative overflow-hidden" style={{ backgroundColor: 'var(--kq-bg-nav)' }}>
      {thumbnailSrc ? (
        <img src={thumbnailSrc} alt={fileName} className="w-full h-full object-cover" onError={onThumbnailError} />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-3xl">🎞️</div>
      )}
      {durationSec !== undefined && durationSec > 0 && <span className="absolute bottom-1 right-1 px-1 text-[10px] rounded" style={{ backgroundColor: '#111', color: '#eee' }}>{fmtDur(durationSec)}</span>}
    </div>
  )
}

export function DetailPage({ folderPath }: Props) {
  // 极端保护：防止路由传入 undefined 导致 np() 报错
  const fp = folderPath ? np(folderPath) : ''

  const data = useLibraryStore(s => s.data)
  const refresh = useLibraryStore(s => s.refresh)
  const updateMeta = useLibraryStore(s => s.updateMeta)
  const markWatched = useLibraryStore(s => s.markWatched)
  const push = useNavigationStore(s => s.push)
  const openModal = useUiStore(s => s.openModal)
  const setEditFolderPath = useUiStore(s => s.setEditFolderPath)
  const filterQuery = useUiStore(s => s.filterQuery)
  const { show } = useContextMenu()

  // 安全获取元数据与已看列表，防止未加载时崩溃
  const meta = data?.folderMeta?.[fp]
  const folderName = fp ? fp.split(/[\\/]/).pop() || fp : ''
  const dn = meta?.name || folderName
  const watchedList: string[] = data?.watched?.[fp] || []

  const [subdirs, setSubdirs] = useState<string[]>([])
  const [videos, setVideos] = useState<string[]>([])
  const [scanStatus, setScanStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const scanGeneration = useRef(0)
  const [viewMode, setViewMode] = useState<'list'|'grid'>(meta?.videoViewMode || 'list')
  const [sizeSort, setSizeSort] = useFileSizeSort(fp ? 'video-detail:' + fp : '')
  const { sizes: fileSizes, loading: sizeLoading } = useListFileSizes(fp, videos, viewMode === 'list' || sizeSort !== null)
  const [sortDesc, setSortDesc] = useState(
    () => localStorage.getItem(`kq-video-detail-sort:${folderPath}`) === 'desc'
  )
  const [selectMode, setSelectMode] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [durations, setDurations] = useState<Record<string, number>>({})
  // 每个番剧文件夹单独记一份文件名排序方向
  useEffect(() => {
    localStorage.setItem(`kq-video-detail-sort:${folderPath}`, sortDesc ? 'desc' : 'asc')
  }, [sortDesc, folderPath])

  const doScan = useCallback(async () => {
    if (!fp) return
    const generation = ++scanGeneration.current
    setScanStatus('loading')
    const result: ScanResult | null = await window.api.scanFolder(fp).catch(() => null)
    if (generation !== scanGeneration.current) return
    if (!result || result.readFailed) {
      setSubdirs([])
      setVideos([])
      setSel(new Set())
      setSelectMode(false)
      setScanStatus('failed')
      return
    }
    setSubdirs(result.subdirs || [])
    setVideos(result.videos || [])
    const existing = new Set((result.videos || []).map(name => joinPath(fp, name)))
    setSel(previous => new Set([...previous].filter(p => existing.has(p))))
    setScanStatus('ready')
  }, [fp])

  useEffect(() => {
    void doScan()
    return () => { ++scanGeneration.current }
  }, [doScan])

  // fp 变化时重置状态
  const [prevFp, setPrevFp] = useState(fp)
  if (fp !== prevFp) {
    setPrevFp(fp)
    setSelectMode(false)
    setSel(new Set())
    setViewMode(meta?.videoViewMode || 'list')
    setSubdirs([])
    setVideos([])
    setScanStatus('loading')
  }

  // 自动抓取 Bangumi 信息
  const settings = useSettingsStore()
  const [autoFetching, setAutoFetching] = useState(false)
  useEffect(() => {
    if (!settings?.autoFetch || !meta || meta.fetched || !fp) return
    const kw = cleanSearchKeyword(meta.name || folderName)
    if (!kw) return
    let cancelled = false
    setAutoFetching(true)
    const run = async () => {
      try {
        const results = await window.api.bangumiSearch(kw)
        if (cancelled) return
        if (results && results.length > 0) {
          const item = results[0]
          const cover = await window.api.bangumiDownloadCover(item.image, fp)
          if (cancelled) return
          updateMeta(fp, {
            name: item.name_cn || item.name,
            desc: item.summary || '',
            link: `https://bgm.tv/subject/${item.id}`,
            rating: item.rating || null,
            cover: cover || undefined,
            bgmId: item.id,
            fetched: true,
            source: 'bangumi',
          } as any)
        } else {
          updateMeta(fp, { fetched: true } as any)
        }
      } catch { /* skip */ }
      if (!cancelled) setAutoFetching(false)
    }
    run()
    return () => { cancelled = true }
  }, [fp, meta?.fetched, settings?.autoFetch, folderName, updateMeta])

  // 后台扫描视频时长 (已修复无限循环扫描)
  useEffect(() => {
    if (!fp || videos.length === 0) return
    let cancelled = false
    const scan = async () => {
      for (const v of videos) {
        if (cancelled) return
        const vp = joinPath(fp, v)
        const cached = data?.videoDurations?.[vp]
        if (cached != null && cached > 0) {
          setDurations(prev => ({ ...prev, [vp]: cached }))
          continue
        }
        try {
          const r = await window.api.getDuration(vp)
          if (!cancelled && r?.durationSec > 0) {
            setDurations(prev => ({ ...prev, [vp]: r.durationSec }))
          }
        } catch { /* skip */ }
      }
    }
    scan()
    return () => { cancelled = true }
  }, [videos, fp]) // 不能把 data?.videoDurations 加入依赖

  // 播放器关闭后自动刷新已看状态
  useEffect(() => {
    const unsub = window.api.onPlayerClosed(() => {
      refresh()
    })
    return unsub
  }, [refresh])

  // 用目录扫描结果统计，不因搜索筛选而波动，也不改写历史。
  const existingWatched = useMemo(() => {
    const watched = new Set(watchedList.map(np))
    return videos.map(name => joinPath(fp, name)).filter(p => watched.has(p))
  }, [fp, videos, watchedList])

  const unmarkEpisodes = useCallback(async (targets: Iterable<string>) => {
    const selected = Array.from(new Set(Array.from(targets, np)))
    if (selected.length) await window.api.unmarkWatchedFiles(fp, selected)
  }, [fp])

  const playEpisode = useCallback(async (videoPath: string) => {
    const opened = await window.api.launchPlayer(videoPath, fp).catch(() => false)
    if (opened) await refresh()
  }, [fp, refresh])

  // 已看条目的媒体长度，不是实际播放累计
  const totalSec = useMemo(() => {
    let s = 0
    for (const vp of existingWatched) {
      s += durations[vp] || data?.videoDurations?.[vp] || 0
    }
    return s
  }, [existingWatched, durations, data?.videoDurations])

  const sortedVideos = useMemo(() => {
    let list = [...videos]
    if (filterQuery) {
      const q = filterQuery.toLowerCase()
      list = list.filter(v => v.toLowerCase().includes(q))
    }
    return list.sort((a, b) => compareNames(a, b) * (sortDesc ? -1 : 1))
  }, [videos, sortDesc, filterQuery])

  // 子文件夹过滤
  const orderedVideos = useMemo(
    () => sortFileNamesBySize(sortedVideos, fileSizes, sizeSort),
    [sortedVideos, fileSizes, sizeSort],
  )

  const filteredSubdirs = useMemo(() => {
    if (!filterQuery) return subdirs
    const q = filterQuery.toLowerCase()
    return subdirs.filter(d => {
      const smeta = data?.folderMeta?.[joinPath(fp, d)]
      const displayName = smeta?.name || d
      return displayName.toLowerCase().includes(q) || d.toLowerCase().includes(q)
    })
  }, [subdirs, filterQuery, fp, data?.folderMeta])

  const firstUnwatched = videos.find(v => !watchedList.includes(joinPath(fp, v))) || videos[0]

  // 视频右键菜单
  const videoCtx = useCallback(async (e: React.MouseEvent, vp: string) => {
    e.preventDefault()
    if (selectMode) return
    const isW = watchedList.includes(vp)
    const r = await show([
      { id: 'play', label: '▶ 打开' },
      { id: 'toggle', label: isW ? '✗ 标记未看' : '✓ 标记已看' },
      { id: 'sep1', label: '', type: 'separator' },
      { id: 'open-folder', label: '📂 打开文件位置' },
      { id: 'delete', label: '🗑 移入回收站' },
      { id: 'sep2', label: '', type: 'separator' },
      { id: 'selMode', label: '☑ 多选' },
    ])
    if (r === 'play') { await playEpisode(vp) }
    if (r === 'open-folder') window.api.openFolder(vp)
    if (r === 'delete') { if ((await recycleVideoPath(vp)) === 'moved') doScan() }
    if (r === 'toggle') {
      if (isW) {
        await unmarkEpisodes([vp])
      } else {
        await markWatched(vp, fp)
      }
      refresh()
    }
    if (r === 'selMode') setSelectMode(true)
  }, [selectMode, show, watchedList, fp, markWatched, unmarkEpisodes, playEpisode, refresh, doScan])

  // 文件夹右键
  const folderCtx = useCallback(async (e: React.MouseEvent, fPath: string, fName: string) => {
    e.preventDefault()
    const pinnedList = data?.pinned || []
    const hiddenList = data?.hidden || []
    const r = await show([
      { id: 'pin', label: pinnedList.includes(fPath) ? '📌 取消置顶' : '📌 置顶' },
      { id: 'hide', label: hiddenList.includes(fPath) ? '👁 取消隐藏' : '👁 隐藏' },
      { id: 'sep', label: '', type: 'separator' },
      { id: 'enter', label: '📂 进入' },
    ])
    if (r === 'pin') { await window.api.togglePin(fPath); doScan() }
    if (r === 'hide') { await window.api.toggleHide(fPath); doScan() }
    if (r === 'enter') push({ path: fPath, name: fName })
  }, [show, data?.pinned, data?.hidden, push, doScan])

  if (!fp) {
    return <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--kq-empty-text)' }}>无效的文件夹路径</div>
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* 头部 */}
      <div className="kq-detail border-b shrink-0" style={{ backgroundColor: 'var(--kq-bg-detail)', borderColor: 'var(--kq-border)' }}>
        <div className="flex gap-4 p-5">
          {/* 封面 */}
          <div className="shrink-0 rounded-lg overflow-hidden" style={{ width: 130, height: 185 }}>
            {meta?.cover ? (
              <img src={`kiroq://cover/${meta.cover}`} alt={dn} className="w-full h-full object-cover"
                onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-3xl" style={{ backgroundColor: 'var(--kq-bg-nav)' }}>🎬</div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-start gap-2">
              <h1 className="text-xl font-bold truncate" style={{ color: 'var(--kq-text-primary)' }}>{dn}</h1>
              {meta?.link && <a href={meta.link} target="_blank" rel="noreferrer" className="p-1 rounded shrink-0"><ExternalLink size={14} color="var(--kq-text-dim)" /></a>}
            </div>

            {(meta?.rating || meta?.note) && (
              <div className="text-xs" style={{ color: 'var(--kq-text-muted)' }}>
                {meta.rating && `⭐ ${meta.rating}/10`}{meta.rating && meta.note && '  |  '}{meta.note && `💬 ${meta.note}`}
              </div>
            )}

            <div className="text-xs" style={{ color: 'var(--kq-text-muted)' }}>
              {videos.length > 0 && `📺 ${existingWatched.length}/${videos.length} 集已看`}
              {subdirs.length > 0 && `  ·  📂 ${subdirs.length} 个子文件夹`}
              {totalSec > 0 && `  ·  已看条目片长共 ${Math.floor(totalSec / 60)} 分钟`}
            </div>

            {meta?.desc ? (
              <div className="p-3 rounded text-xs leading-relaxed max-h-24 overflow-y-auto"
                style={{ backgroundColor: 'var(--kq-desc-bg)', color: 'var(--kq-text-primary)' }}>{meta.desc}</div>
            ) : (
              <div className="text-xs italic" style={{ color: 'var(--kq-empty-text)' }}>暂无简介 — 点 ··· 可编辑</div>
            )}

            <div className="flex items-center gap-2 flex-wrap">
              {autoFetching && (
                <span className="text-xs" style={{ color: 'var(--kq-accent)' }}>
                  🔍 正在从 Bangumi 获取信息…
                  <button onClick={() => { updateMeta(fp, { fetched: true } as any); setAutoFetching(false) }}
                    className="ml-2 text-xs underline" style={{ color: 'var(--kq-text-dim)' }}>取消</button>
                </span>
              )}
              {firstUnwatched && (
                <button onClick={() => { const vp = joinPath(fp, firstUnwatched); void playEpisode(vp) }}
                  className="flex items-center gap-2 px-4 py-1.5 rounded-md text-white text-sm font-medium hover:opacity-90 max-w-full"
                  style={{ backgroundColor: 'var(--kq-btn)' }}>
                  <Play size={14} fill="white" className="shrink-0" />
                  <span className="truncate">{watchedList.length > 0 ? `继续看：${firstUnwatched}` : `开始看：${firstUnwatched}`}</span>
                </button>
              )}
            </div>
          </div>

          {/* ··· 菜单 */}
          <button onClick={() => { setEditFolderPath(fp); openModal('edit') }}
            className="shrink-0 px-3 py-1.5 text-xs rounded border hover:opacity-80 h-fit"
            style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}>···</button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {/* 视频列表/宫格 */}
        {sortedVideos.length > 0 && (
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-sm font-bold" style={{ color: 'var(--kq-text-dim)' }}>📺 视频文件</span>
              <div className="flex-1" />
              <SortMenu sortKey="name" sortDesc={sortDesc} sortKey2={null} sortDesc2={false}
                options={[{ key: 'name', label: '文件名称' }]} allowSecondary={false}
                fileSizeSort={sizeSort}
                onFileSizeSortChange={setSizeSort}
                fileSizeLoading={sizeLoading}
                onChange={patch => { if (patch.sortDesc != null) setSortDesc(patch.sortDesc) }}
              />
              <button onClick={() => { setViewMode(viewMode === 'list' ? 'grid' : 'list'); updateMeta(fp, { videoViewMode: viewMode === 'list' ? 'grid' : 'list' }) }}
                className="p-1 rounded" style={{ color: 'var(--kq-text-primary)' }}>
                {viewMode === 'list' ? <Grid3X3 size={16} /> : <List size={16} />}
              </button>
            </div>

            {viewMode === 'list' ? (
              <div className="space-y-px border rounded overflow-hidden" style={{ borderColor: 'var(--kq-border)' }}>
                <FileSizeHeader />
                {orderedVideos.map((v, i) => {
                  const vp = joinPath(fp, v)
                  const isW = watchedList.includes(vp)
                  const dur = durations[vp] || data?.videoDurations?.[vp]
                  const isSel = sel.has(vp)
                  const rowBg = isSel ? 'var(--kq-accent)' : i % 2 === 0 ? 'var(--kq-row-even)' : 'var(--kq-row-odd)'
                  const textColor = isSel ? '#fff' : isW ? 'var(--kq-watched-text)' : 'var(--kq-text-primary)'
                  return (
                    <div key={v}
                      className="flex items-center gap-2 px-3 py-[7px] text-xs cursor-pointer select-none transition-colors"
                      style={{ backgroundColor: rowBg, color: textColor }}
                      onMouseEnter={e => { if (!isSel) e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
                      onMouseLeave={e => { if (!isSel) e.currentTarget.style.backgroundColor = i % 2 === 0 ? 'var(--kq-row-even)' : 'var(--kq-row-odd)' }}
                      onClick={() => {
                        if (selectMode) { setSel(prev => { const n = new Set(prev); n.has(vp) ? n.delete(vp) : n.add(vp); return n }); return }
                      }}
                      onDoubleClick={() => { if (!selectMode) { void playEpisode(vp) } }}
                      onContextMenu={e => videoCtx(e, vp)}>
                      <span className="w-[18px] h-[18px] rounded flex items-center justify-center text-[10px] font-bold shrink-0"
                        style={selectMode ? {
                          backgroundColor: isSel ? 'rgba(255,255,255,0.3)' : 'var(--kq-cb-unchecked)',
                          color: isSel ? '#fff' : 'var(--kq-text-dim)',
                          border: isSel ? '1px solid rgba(255,255,255,0.5)' : '1px solid var(--kq-border)',
                        } : {
                          color: isW ? 'transparent' : 'var(--kq-text-dim)',
                          backgroundColor: 'transparent',
                        }}>
                        {selectMode ? (isSel ? '✓' : '') : (isW ? '' : '●')}
                      </span>
                      <span className="flex-1 truncate">{v}</span>
                      {dur !== undefined && dur > 0 && <span className="text-[10px] shrink-0 opacity-70" style={{ color: isSel ? 'rgba(255,255,255,0.8)' : 'var(--kq-text-dim)' }}>{fmtDur(dur)}</span>}
                      {isW && <span className="text-[10px] shrink-0 opacity-80" style={{ color: isSel ? 'rgba(255,255,255,0.9)' : 'var(--kq-watched-fg)' }}>✓ 已看</span>}
                      <FileSizeCell bytes={fileSizes[v]} selected={isSel} />
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
                {orderedVideos.map(v => {
                  const vp = joinPath(fp, v); const isW = watchedList.includes(vp)
                  const dur = durations[vp] || data?.videoDurations?.[vp]
                  return (
                    <div key={v} className="rounded-lg border overflow-hidden cursor-pointer relative transition-colors duration-150"
                      style={{ borderColor: sel.has(vp) ? 'var(--kq-accent)' : 'var(--kq-border)', borderWidth: sel.has(vp) ? 2 : 1, backgroundColor: 'var(--kq-bg-card)' }}
                      onMouseEnter={e => { if (!sel.has(vp)) e.currentTarget.style.borderColor = 'var(--kq-border-hover)' }}
                      onMouseLeave={e => { if (!sel.has(vp)) e.currentTarget.style.borderColor = 'var(--kq-border)' }}
                      onClick={() => { if (selectMode) setSel(prev => { const n = new Set(prev); n.has(vp) ? n.delete(vp) : n.add(vp); return n }) }}
                      onDoubleClick={() => { if (!selectMode) { void playEpisode(vp) } }}
                      onContextMenu={e => videoCtx(e, vp)}>
                      {selectMode && (
                        <div className="absolute top-1 left-1 w-[22px] h-[22px] rounded flex items-center justify-center text-xs font-bold z-10"
                          style={{ backgroundColor: sel.has(vp) ? 'var(--kq-accent)' : 'var(--kq-cb-unchecked)', color: sel.has(vp) ? '#fff' : 'transparent' }}>
                          {sel.has(vp) ? '✓' : ''}
                        </div>
                      )}
                      <EpisodeThumbnail videoPath={vp} fileName={v} durationSec={dur} />
                      {isW && <div className="text-center text-[10px] py-0.5" style={{ backgroundColor: 'var(--kq-watched-bg)', color: 'var(--kq-watched-fg)' }}>✓ 已看</div>}
                      <div className="p-2 text-[11px] font-medium leading-snug line-clamp-3" style={{ color: 'var(--kq-text-primary)' }} title={v}>{v}</div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* 子文件夹 */}
        {filteredSubdirs.length > 0 && (
          <>
            {sortedVideos.length > 0 && <hr style={{ borderColor: 'var(--kq-sep-color)' }} />}
            <div>
              <span className="text-sm font-bold" style={{ color: 'var(--kq-text-dim)' }}>📂 子文件夹</span>
              <div className="mt-2 flex flex-wrap gap-3">
                {filteredSubdirs.map(d => {
                  const sfp = joinPath(fp, d)
                  const smeta = data?.folderMeta?.[sfp] || null
                  const swl = data?.watched?.[sfp] || []
                  const pinnedList = data?.pinned || []
                  const hiddenList = data?.hidden || []
                  return (
                    <AnimeCard
                      key={sfp}
                      folderPath={sfp}
                      displayName={smeta?.name || cleanDisplayName(d)}
                      meta={smeta}
                      isPinned={pinnedList.includes(sfp)}
                      isHidden={hiddenList.includes(sfp)}
                      watchedCount={swl.length}
                      totalVideos={0}
                      onEnter={() => push({ path: sfp, name: smeta?.name || d })}
                      onContextMenu={e => folderCtx(e, sfp, smeta?.name || d)}
                      enableAnimation={false}
                    />
                  )
                })}
              </div>
            </div>
          </>
        )}

        {scanStatus === 'loading' && videos.length === 0 && subdirs.length === 0 && (
          <p role="status" className="text-center py-10 text-sm" style={{ color: 'var(--kq-empty-text)' }}>正在读取文件夹…</p>
        )}
        {scanStatus === 'failed' && (
          <div role="status" className="text-center py-10 text-sm" style={{ color: 'var(--kq-empty-text)' }}>
            文件夹读取失败。<button type="button" className="ml-2 underline" onClick={() => void doScan()}>重试</button>
          </div>
        )}
        {scanStatus === 'ready' && filteredSubdirs.length === 0 && sortedVideos.length === 0 && (
          <div className="text-center py-10 text-sm" style={{ color: 'var(--kq-empty-text)' }}>
            {filterQuery ? '没有搜索到符合条件的内容' : '这个文件夹是空的'}
          </div>
        )}
      </div>

      {/* 多选操作栏 */}
      {selectMode && (
        <div className="h-11 flex items-center px-3 gap-2 border-t shrink-0"
          style={{ backgroundColor: 'var(--kq-bg-toolbar)', borderColor: 'var(--kq-border)' }}>
          <span className="text-xs" style={{ color: 'var(--kq-text-primary)' }}>已选 {sel.size} 项</span>
          <button onClick={() => setSel(new Set(videos.map(v => joinPath(fp, v))))}
            className="px-2 py-1 text-xs rounded text-white" style={{ backgroundColor: 'var(--kq-btn-toggle-a)' }}>全选</button>
          <button onClick={() => setSel(new Set())}
            className="px-2 py-1 text-xs rounded text-white" style={{ backgroundColor: 'var(--kq-btn-toggle-a)' }}>取消</button>
          <button onClick={async () => {
            for (const vp of sel) await markWatched(vp, fp)
            setSelectMode(false); setSel(new Set()); refresh()
          }} className="px-2 py-1 text-xs rounded text-white" style={{ backgroundColor: 'var(--kq-btn-toggle-a)' }}>✓ 标记已看</button>
          <button onClick={async () => {
            await unmarkEpisodes(sel)
            setSelectMode(false); setSel(new Set()); refresh()
          }} className="px-2 py-1 text-xs rounded text-white" style={{ backgroundColor: 'var(--kq-btn-toggle-a)' }}>✗ 标记未看</button>
          <button onClick={() => { setSelectMode(false); setSel(new Set()) }}
            className="px-2 py-1 text-xs rounded text-white ml-auto" style={{ backgroundColor: 'var(--kq-accent)' }}>完成</button>
        </div>
      )}
    </div>
  )
}

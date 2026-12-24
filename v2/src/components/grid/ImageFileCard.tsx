import { queueCover } from '@/utils/coverQueue'
import { OriginalImage } from './OriginalImage'
/**
 * 图片库详情页 — 单个资源文件卡片（宫格视图）。
 * kind='ebook' 且没有封面时用 📖 占位；其余同 ImageFolderCard 的封面加载模式。
 */
import { useCallback, useEffect, useState } from 'react'
import type { ImageResourceKind, ImageTagDef } from '@shared/types'
import { TagBadges, WatchedBadge } from './TagBadges'
import { formatFolderReadingLabel, type FolderReadingEntry } from '@/utils/folderReadingHistory'

interface ImageFileCardProps {
  filePath: string
  fileName: string
  kind: ImageResourceKind
  isWatched: boolean
  tagIds: string[]
  tagDefs: ImageTagDef[]
  lastOpenedEntry?: FolderReadingEntry
  onOpen: () => void
  onContextMenu: (e: React.MouseEvent) => void
  selectMode?: boolean
  isSelected?: boolean
  onSelectToggle?: () => void
  onCoverResolved?: () => void
  /** 组件挂载、真正开始请求封面时调用一次（虚拟滚动下只有挂载过的项会调用，
   * 父组件据此统计"实际在追踪"的项目数，而不是文件夹里全部文件数） */
  onCoverStart?: () => void
  /** 卡片宽度(px)，配合缩放滑条使用，默认 140 */
  size?: number
}

const KIND_ICON: Record<ImageResourceKind, string> = {
  image: '🖼️',
  archive: '📦',
  ebook: '📖',
  video: '🎬',
  other: '📄',
}

export function ImageFileCard({
  filePath, fileName, kind, isWatched, tagIds, tagDefs, lastOpenedEntry,
  onOpen, onContextMenu, selectMode, isSelected, onSelectToggle, onCoverResolved, onCoverStart,
  size = 140,
}: ImageFileCardProps) {
  const [coverHash, setCoverHash] = useState<string | null>(null)
  const coverW = size - 6
  const coverH = Math.round(coverW * (170 / 134))
  const cardMinHeight = coverH + 46
  const openedLabel = formatFolderReadingLabel(lastOpenedEntry)

  useEffect(() => {
    // Original images use the independent viewport/decode queue instead.
    if (kind === 'image') return
    let cancelled = false
    queueCover(async () => {
      if (cancelled) return null
      onCoverStart?.()
      return window.api.imageGetCover(filePath)
    }, () => cancelled).then(hash => {
      if (cancelled) return
      setCoverHash(hash)
      onCoverResolved?.()
    }).catch(err => {
      console.error('[ImageFileCard] 获取封面失败:', filePath, err)
      if (!cancelled) onCoverResolved?.()
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, kind])

  const handleClick = useCallback((event: React.MouseEvent) => {
    if (event.detail > 1) return
    if (selectMode && onSelectToggle) { onSelectToggle(); return }
    onOpen()
  }, [selectMode, onSelectToggle, onOpen])

  return (
    <div
      className="kq-poster relative rounded-lg border cursor-pointer transition-colors duration-150 flex flex-col select-none"
      style={{
        backgroundColor: 'var(--kq-bg-card)',
        borderColor: isSelected ? 'var(--kq-accent)' : 'var(--kq-border)',
        borderWidth: isSelected ? 2 : 1,
        width: size, minHeight: cardMinHeight,
      }}
      onClick={handleClick}
      role="button" tabIndex={0} aria-label={fileName}
      aria-pressed={selectMode ? !!isSelected : undefined}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        if (selectMode && onSelectToggle) onSelectToggle()
        else onOpen()
      }}
      onContextMenu={onContextMenu}
      onMouseEnter={e => { if (!isSelected) e.currentTarget.style.borderColor = 'var(--kq-border-hover)' }}
      onMouseLeave={e => { if (!isSelected) e.currentTarget.style.borderColor = 'var(--kq-border)' }}
    >
      {selectMode && (
        <div
          className="absolute top-1 right-1 w-[20px] h-[20px] rounded flex items-center justify-center text-xs font-bold z-20"
          style={{ backgroundColor: isSelected ? 'var(--kq-accent)' : 'var(--kq-cb-unchecked)', color: isSelected ? '#fff' : 'transparent' }}
        >
          {isSelected ? '✓' : ''}
        </div>
      )}

      <WatchedBadge watched={isWatched} />

      <div className="relative mx-[3px] mt-[6px] rounded-lg overflow-hidden" style={{ width: coverW, height: coverH }}>
        {kind === 'image' ? (
          <OriginalImage filePath={filePath} alt={fileName} placeholder={
            <div className="w-full h-full flex items-center justify-center"
              style={{ backgroundColor: 'var(--kq-bg-nav)', fontSize: Math.max(coverW * 0.22, 18) }}>{KIND_ICON.image}</div>
          } />
        ) : coverHash ? (
          <img src={`kiroq://thumbnail/${coverHash}`}
            alt={fileName} className="w-full h-full object-cover"
            onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
        ) : (
          <div className="w-full h-full flex items-center justify-center"
            style={{ backgroundColor: 'var(--kq-bg-nav)', fontSize: Math.max(coverW * 0.22, 18) }}>{KIND_ICON[kind]}</div>
        )}
        {openedLabel && (
          <div className={'absolute left-1 z-10 truncate rounded px-1.5 py-0.5 text-[10px] leading-tight text-white ' + (isWatched ? 'top-6' : 'top-1')}
            style={{ maxWidth: coverW - (selectMode ? 32 : 8), backgroundColor: 'rgba(0,0,0,0.78)' }} title={openedLabel}>
            <span aria-hidden="true">上次打开</span>
            <span className="sr-only">{openedLabel}</span>
          </div>
        )}
        <TagBadges tagIds={tagIds} allDefs={tagDefs} />
      </div>

      <div className="px-[4px] pt-[4px] text-[11px] text-center leading-tight flex-1 flex items-center justify-center break-all"
        style={{ color: 'var(--kq-text-primary)' }}>
        {fileName}
      </div>
    </div>
  )
}

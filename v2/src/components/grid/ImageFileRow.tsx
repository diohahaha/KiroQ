import { queueCover } from '@/utils/coverQueue'
import { OriginalImage } from './OriginalImage'
/**
 * 图片库详情页 — 单个资源文件行（列表视图）。
 */
import { useCallback, useEffect, useState } from 'react'
import type { ImageResourceKind, ImageTagDef } from '@shared/types'
import { TagBadges } from './TagBadges'
import { FileSizeCell } from './FileSizeColumn'
import { formatFolderReadingLabel, type FolderReadingEntry } from '@/utils/folderReadingHistory'

interface ImageFileRowProps {
  filePath: string
  fileName: string
  sizeBytes?: number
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
  even?: boolean
  onCoverResolved?: () => void
  /** 组件挂载、真正开始请求封面时调用一次（虚拟滚动下只有挂载过的项会调用，
   * 父组件据此统计"实际在追踪"的项目数，而不是文件夹里全部文件数） */
  onCoverStart?: () => void
}

const KIND_ICON: Record<ImageResourceKind, string> = { image: '🖼️', archive: '📦', ebook: '📖', video: '🎬', other: '📄' }

export function ImageFileRow({
  filePath, fileName, sizeBytes, kind, isWatched, tagIds, tagDefs, lastOpenedEntry,
  onOpen, onContextMenu, selectMode, isSelected, onSelectToggle, even, onCoverResolved, onCoverStart,
}: ImageFileRowProps) {
  const [coverHash, setCoverHash] = useState<string | null>(null)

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
      // IPC 主进程那边抛异常（不是"正常判定没有封面"的 null，是真的 throw）
      // 之前没有 catch，Promise reject 后 onCoverResolved 永远不会被调用，
      // 这个文件就会卡住整个文件夹的封面进度条。这里兜底：失败也算"出结果了"，
      // 用图标兜底显示，不阻塞进度条。
      console.error('[ImageFileRow] 获取封面失败:', filePath, err)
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

  const openedLabel = formatFolderReadingLabel(lastOpenedEntry)
  const textColor = isWatched ? 'var(--kq-watched-text)' : 'var(--kq-text-primary)'

  return (
    <div
      className="kq-row flex items-center gap-3 px-3 py-1.5 rounded cursor-pointer select-none"
      style={{ backgroundColor: even ? 'var(--kq-row-even)' : 'var(--kq-row-odd)' }}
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
      onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)')}
      onMouseLeave={e => (e.currentTarget.style.backgroundColor = even ? 'var(--kq-row-even)' : 'var(--kq-row-odd)')}
    >
      {selectMode ? (
        <div
          className="w-[18px] h-[18px] rounded flex items-center justify-center text-[10px] font-bold shrink-0"
          style={{ backgroundColor: isSelected ? 'var(--kq-accent)' : 'var(--kq-cb-unchecked)', color: isSelected ? '#fff' : 'transparent' }}
        >{isSelected ? '✓' : ''}</div>
      ) : (
        <span className="shrink-0" style={{ color: isWatched ? 'var(--kq-watched-fg)' : 'var(--kq-unwatched-text)' }}>●</span>
      )}

      <div className="w-8 h-8 rounded overflow-hidden shrink-0 flex items-center justify-center"
        style={{ backgroundColor: 'var(--kq-bg-nav)' }}>
        {kind === 'image' ? <OriginalImage filePath={filePath} placeholder={
          <span className="absolute inset-0 grid place-items-center text-sm">{KIND_ICON.image}</span>
        } /> : coverHash
          ? <img src={`kiroq://thumbnail/${coverHash}`}
              className="w-full h-full object-cover" />
          : <span className="text-sm">{KIND_ICON[kind]}</span>}
      </div>

      <div className="flex-1 min-w-0">
        <div className="text-xs leading-4 truncate" style={{ color: textColor }} title={fileName}>{fileName}</div>
        {openedLabel && (
          <div className="text-[11px] leading-[13px] truncate" style={{ color: "var(--kq-text-muted)" }} title={openedLabel}>{openedLabel}</div>
        )}
      </div>

      <TagBadges tagIds={tagIds} allDefs={tagDefs} maxVisible={3} inline />
      <FileSizeCell bytes={sizeBytes} />
    </div>
  )
}

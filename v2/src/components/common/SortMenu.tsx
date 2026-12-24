/**
 * 排序菜单 — 主排序 + 升降序 + 次要排序子菜单
 * 交互参考游戏管理器：点「排序」展开，次要排序可飞出或内嵌。
 *
 * 小窗口处理：
 * - 主菜单根据按钮位置自动左/右对齐，避免贴边被裁掉
 * - 次要菜单优先向空间大的一侧飞出；两侧都不够时改为内嵌（覆盖主菜单）显示
 * - 上下空间不足时自动向上弹出并限制高度滚动
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight } from 'lucide-react'

export interface SortOption<K extends string = string> {
  label: string
  key: K
}

export interface SortPatch<K extends string = string> {
  sortKey?: K
  sortDesc?: boolean
  sortKey2?: K | null
  sortDesc2?: boolean
}

interface Props<K extends string> {
  sortKey: K
  sortDesc: boolean
  sortKey2: K | null
  sortDesc2: boolean
  options: SortOption<K>[]
  onChange: (patch: SortPatch<K>) => void
  fileSizeSort?: 'asc' | 'desc' | null
  onFileSizeSortChange?: (sort: 'asc' | 'desc' | null) => void
  fileSizeLoading?: boolean
  allowSecondary?: boolean
}

type Align = 'left' | 'right'
type SubMode = 'flyout-left' | 'flyout-right' | 'inline'

const MENU_W = 210
const SUB_W = 195
const EDGE = 8
const GAP = 12

/** 选中这些排序时默认降序：最近打开/添加/观看、评分、视频数量都是“大的在前”更符合直觉 */
const DESC_FIRST_KEYS = new Set<string>(['last_opened', 'added_time', 'last_watched', 'rating', 'video_count'])

const menuBg = { backgroundColor: 'var(--kq-bg-card)', borderColor: 'var(--kq-border)' }
const textColor = { color: 'var(--kq-text-primary)' }
const dimColor = { color: 'var(--kq-text-dim)' }

export function SortMenu<K extends string>({ sortKey, sortDesc, sortKey2, sortDesc2, options, onChange, fileSizeSort, onFileSizeSortChange, fileSizeLoading = false, allowSecondary = true }: Props<K>) {
  const [open, setOpen] = useState(false)
  const [subOpen, setSubOpen] = useState(false)
  const [align, setAlign] = useState<Align>('right')
  const [subMode, setSubMode] = useState<SubMode>('flyout-left')
  const [subUp, setSubUp] = useState(false)
  const [subMaxHeight, setSubMaxHeight] = useState<number | null>(null)
  const [menuUp, setMenuUp] = useState(false)
  const [menuMaxHeight, setMenuMaxHeight] = useState<number | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const secondaryRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const subPinnedRef = useRef(false)

  const cancelCloseSub = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const close = useCallback(() => {
    subPinnedRef.current = false
    cancelCloseSub()
    setOpen(false)
    setSubOpen(false)
  }, [cancelCloseSub])

  // 组件卸载时清掉悬停关闭定时器
  useEffect(() => () => cancelCloseSub(), [cancelCloseSub])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])

  /** 打开主菜单前先算好往哪边展开、次要菜单用飞出还是内嵌 */
  const openMenu = useCallback(() => {
    const btn = btnRef.current
    const vw = window.innerWidth

    let nextAlign: Align = 'right'
    let menuLeft = Math.max(EDGE, vw - MENU_W - EDGE)

    if (btn) {
      const r = btn.getBoundingClientRect()
      nextAlign = r.left + MENU_W <= vw - EDGE ? 'left' : 'right'
      menuLeft = nextAlign === 'left' ? r.left : Math.max(EDGE, r.right - MENU_W)
    }

    const menuRight = Math.min(vw - EDGE, menuLeft + MENU_W)
    const leftSpace = menuLeft
    const rightSpace = vw - menuRight

    let nextMode: SubMode = 'inline'
    if (rightSpace >= SUB_W + GAP) nextMode = 'flyout-right'
    else if (leftSpace >= SUB_W + GAP) nextMode = 'flyout-left'

    // 上下空间不够时向上弹，并限制高度可滚动
    if (btn) {
      const r = btn.getBoundingClientRect()
      const below = window.innerHeight - r.bottom - 16
      const above = r.top - 16
      const up = below < 260 && above > below
      setMenuUp(up)
      setMenuMaxHeight(Math.max(160, up ? above : below))
    }

    setAlign(nextAlign)
    setSubMode(nextMode)
    subPinnedRef.current = false
    setSubOpen(false)
    setOpen(true)
  }, [])

  const hideSub = useCallback(() => {
    subPinnedRef.current = false
    cancelCloseSub()
    setSubOpen(false)
  }, [cancelCloseSub])

  // 鼠标移开不立刻关，留 220ms 给用户移到子菜单；移入子菜单会取消
  const scheduleCloseSub = useCallback(() => {
    if (subPinnedRef.current) return
    cancelCloseSub()
    closeTimerRef.current = setTimeout(() => {
      setSubOpen(false)
      closeTimerRef.current = null
    }, 220)
  }, [cancelCloseSub])

  /** pin=true 表示点击固定展开，不再因为鼠标移开而关闭 */
  const openSub = useCallback((pin = false) => {
    if (pin) subPinnedRef.current = true
    cancelCloseSub()
    const el = secondaryRef.current
    if (el) {
      const r = el.getBoundingClientRect()
      const below = window.innerHeight - r.bottom
      const above = r.top
      const up = below < 300 && above > below
      setSubUp(up)
      setSubMaxHeight(Math.max(140, (up ? above : below) - 12))
    }
    setSubOpen(true)
  }, [cancelCloseSub])

  const pickPrimary = (key: K) => {
    const patch: SortPatch<K> = { sortKey: key }
    // 时间/评分类默认「大的在前」：最近打开、最近添加、最高分
    if (DESC_FIRST_KEYS.has(key)) patch.sortDesc = true
    else patch.sortDesc = false
    onFileSizeSortChange?.(null)
    onChange(patch)
    close()
  }

  const pickSecondary = (key: K | null) => {
    onChange(key ? { sortKey2: key } : { sortKey2: null, sortDesc2: false })
    close()
  }

  const sizeActive = !!onFileSizeSortChange && !!fileSizeSort
  const currentDesc = sizeActive ? fileSizeSort === 'desc' : sortDesc
  const sizePending = sizeActive && fileSizeLoading
  const currentLabel = sizeActive ? '文件大小' : options.find(o => o.key === sortKey)?.label || '排序'
  const secondLabel = sortKey2 ? options.find(o => o.key === sortKey2)?.label : ''
  const title = `排序设置（当前：${currentLabel} ${currentDesc ? '降序' : '升序'}${secondLabel ? `，次要：${secondLabel} ${sortDesc2 ? '降序' : '升序'}` : ''}）`

  const secondaryItems = (
    <>
      <div className="px-3 pb-1 pt-1 text-[10px] leading-snug" style={dimColor}>
        仅当主排序结果相同时生效
      </div>
      <button
        role="menuitemradio"
        aria-checked={!sortKey2}
        onClick={() => pickSecondary(null)}
        className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left"
        style={textColor}
        onMouseOver={e => { e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
        onMouseOut={e => { e.currentTarget.style.backgroundColor = 'transparent' }}
      >
        <span className="w-4 shrink-0 flex justify-center">
          {!sortKey2 && <Check size={13} />}
        </span>
        <span className="flex-1">不启用</span>
      </button>

      <div className="my-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />

      {options.map(option => {
        const active = option.key === sortKey2
        return (
          <button
            key={option.key}
            role="menuitemradio"
            aria-checked={active}
            onClick={() => pickSecondary(option.key)}
            className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left"
            style={{ ...textColor, backgroundColor: active ? 'var(--kq-row-hover)' : 'transparent' }}
            onMouseOver={e => { e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
            onMouseOut={e => { e.currentTarget.style.backgroundColor = active ? 'var(--kq-row-hover)' : 'transparent' }}
          >
            <span className="w-4 shrink-0 flex justify-center">
              {active && <Check size={13} />}
            </span>
            <span className="flex-1 truncate">{option.label}</span>
          </button>
        )
      })}

      <div className="my-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />

      <button
        role="menuitemcheckbox"
        aria-checked={sortDesc2}
        disabled={!sortKey2}
        onClick={() => { onChange({ sortDesc2: !sortDesc2 }); close() }}
        className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left"
        style={{ ...textColor, opacity: sortKey2 ? 1 : 0.4 }}
        onMouseOver={e => { if (sortKey2) e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
        onMouseOut={e => { e.currentTarget.style.backgroundColor = 'transparent' }}
      >
        <span className="w-4 shrink-0 flex justify-center">
          {sortDesc2 ? <Check size={13} /> : <ArrowUp size={12} style={dimColor} />}
        </span>
        <span className="flex-1">降序</span>
      </button>
    </>
  )

  return (
    <div className="relative" ref={wrapRef}>
      <button
        ref={btnRef}
        onClick={() => (open ? close() : openMenu())}
        className="px-1.5 py-0.5 text-xs rounded border flex items-center gap-1 transition-opacity hover:opacity-80"
        style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}
        title={title + (sizeActive ? '；文件夹沿用原排序' : '') + (sizePending ? '；正在读取文件大小' : '')}
        aria-busy={sizePending || undefined}
      >
        <ArrowUpDown size={13} />
        <span style={dimColor}>排序</span>
        <span className="max-w-[92px] truncate">{currentLabel.replace(/^按/, '')}</span>
        <span style={dimColor}>{currentDesc ? '↓' : '↑'}</span>
        {sizePending && <span aria-hidden="true" style={dimColor}>…</span>}
        {sortKey2 && <span style={dimColor}>·2</span>}
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute z-[100] w-[210px] max-w-[calc(100vw-16px)] rounded-lg border py-1 shadow-2xl ${
            subMode === 'inline' ? 'overflow-y-auto' : 'overflow-visible'
          } ${menuUp ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'} ${
            align === 'left' ? 'left-0' : 'right-0'
          }`}
          style={{
            ...menuBg,
            ...(subMode === 'inline'
              ? { maxHeight: menuMaxHeight != null ? `${menuMaxHeight}px` : 'calc(100vh - 80px)' }
              : {}),
          }}
        >
          {subOpen && subMode === 'inline' ? (
            <>
              <button
                onClick={() => hideSub()}
                className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left font-medium"
                style={textColor}
                onMouseOver={e => { e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
                onMouseOut={e => { e.currentTarget.style.backgroundColor = 'transparent' }}
              >
                <ChevronLeft size={13} />
                <span className="flex-1">次要排序方式</span>
              </button>
              <div className="my-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />
              {secondaryItems}
            </>
          ) : (
            <>
              {options.map(option => {
                const active = !sizeActive && option.key === sortKey
                return (
                  <button
                    key={option.key}
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => pickPrimary(option.key)}
                    onMouseEnter={() => hideSub()}
                    className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left transition-colors"
                    style={{ ...textColor, backgroundColor: active ? 'var(--kq-row-hover)' : 'transparent' }}
                    onMouseOver={e => { e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
                    onMouseOut={e => { e.currentTarget.style.backgroundColor = active ? 'var(--kq-row-hover)' : 'transparent' }}
                  >
                    <span className="w-4 shrink-0 flex justify-center">
                      {active && <Check size={13} />}
                    </span>
                    <span className="flex-1 truncate">{option.label}</span>
                  </button>
                )
              })}

              {onFileSizeSortChange && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={sizeActive}
                  onClick={() => { onFileSizeSortChange(fileSizeSort || 'asc'); close() }}
                  onMouseEnter={() => hideSub()}
                  className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left hover:opacity-80"
                  style={{ ...textColor, backgroundColor: sizeActive ? 'var(--kq-row-hover)' : 'transparent' }}
                >
                  <span className="w-4 shrink-0 flex justify-center">{sizeActive && <Check size={13} />}</span>
                  <span className="flex-1 truncate">文件大小</span>
                </button>
              )}

              <div className="my-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />

              <button
                role="menuitemcheckbox"
                aria-checked={currentDesc}
                onClick={() => {
                  if (sizeActive) onFileSizeSortChange?.(currentDesc ? 'asc' : 'desc')
                  else onChange({ sortDesc: !sortDesc })
                  close()
                }}
                onMouseEnter={() => hideSub()}
                className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left"
                style={textColor}
                onMouseOver={e => { e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
                onMouseOut={e => { e.currentTarget.style.backgroundColor = 'transparent' }}
              >
                <span className="w-4 shrink-0 flex justify-center">
                  {currentDesc ? <Check size={13} /> : <ArrowDown size={12} style={dimColor} />}
                </span>
                <span className="flex-1">降序</span>
              </button>

              {allowSecondary && <>
              <div className="my-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />

              <div
                ref={secondaryRef}
                className="relative"
                onMouseEnter={() => { if (subMode !== 'inline') openSub() }}
                onMouseLeave={scheduleCloseSub}
              >
                <button
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={subOpen}
                  onClick={() => openSub(true)}
                  className="w-full flex items-center gap-2 px-3 py-[7px] text-xs text-left"
                  style={{ ...textColor, backgroundColor: subOpen ? 'var(--kq-row-hover)' : 'transparent' }}
                >
                  <span className="w-4 shrink-0" />
                  <span className="flex-1">次要排序方式</span>
                  {sortKey2 && <span className="text-[10px]" style={dimColor}>已启用</span>}
                  <ChevronRight size={13} style={dimColor} />
                </button>

                {subOpen && (
                  <div
                    role="menu"
                    onMouseEnter={cancelCloseSub}
                    onMouseLeave={scheduleCloseSub}
                    className={`absolute z-[110] w-[195px] max-w-[calc(100vw-16px)] rounded-lg border py-1 shadow-2xl overflow-y-auto ${
                      subMode === 'flyout-left' ? 'right-full' : 'left-full'
                    } ${subUp ? 'bottom-[-6px]' : 'top-[-6px]'}`}
                    style={{
                      ...menuBg,
                      maxHeight: subMaxHeight != null ? `${subMaxHeight}px` : 'calc(100vh - 24px)',
                    }}
                  >
                    {secondaryItems}
                  </div>
                )}
              </div>
              </>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

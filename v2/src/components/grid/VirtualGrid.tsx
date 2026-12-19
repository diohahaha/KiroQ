/**
 * 通用虚拟滚动宫格——视频库 AnimeGrid、图片库首页/详情页共用。
 * 支持 separatorIndex：在此索引之后插入一整行分隔符，用于隔开文件夹和视频。
 * 分隔符那一行用独立的矮行高（不跟卡片等高），避免中间空出一大块。
 */
import { useRef, useState, useLayoutEffect, useCallback, useMemo } from 'react'
import { VariableSizeGrid as Grid } from 'react-window'
import { saveScrollPosition, getScrollPosition } from '@/utils/scrollMemory'

/** 分隔符占位标记（VirtualGrid 内部使用，调用方不需要关心） */
const SEP = Symbol('sep')
/** 分隔符独占的那一行高度，比卡片行矮很多，不再空出一整个卡片高度 */
const SEP_ROW_HEIGHT = 40

interface VirtualGridProps<T> {
  items: T[]
  itemKey: (item: T) => string
  cardWidth: number
  cardHeight: number
  minGap?: number
  renderItem: (item: T) => React.ReactNode
  padding?: number
  scrollKey?: string
  /** 在此索引之后插入一整行分隔符（索引基于原始 items），常用于隔开文件夹和视频 */
  separatorAfter?: number
  /** 分隔符之后的行改用这个高度（不传则和 cardHeight 一样）。用于文件夹卡片
   * （竖版、更高）和视频卡片（横版、更矮）混在同一个网格时，视频那几行
   * 不用被迫套用文件夹的高行高，卡片底下留一大片空白。 */
  secondaryCardHeight?: number
  /** 提供精确的外部高度 → block 模式（不用 absolute inset-0），用于包在滚动容器里 */
  height?: number
}

export function VirtualGrid<T>({
  items, itemKey, cardWidth, cardHeight, minGap = 12,
  renderItem, padding = 12, scrollKey, separatorAfter, secondaryCardHeight, height: externalHeight,
}: VirtualGridProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const blockMode = externalHeight != null

  useLayoutEffect(() => {
    if (blockMode) {
      // block 模式：宽高由外层传入，只需要宽度（用于算列数）
      const el = containerRef.current
      if (!el) return
      const update = () => setSize({ width: el.clientWidth, height: externalHeight })
      update()
      const obs = new ResizeObserver(update)
      obs.observe(el)
      return () => obs.disconnect()
    }
    const el = containerRef.current
    if (!el) return
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    update()
    const obs = new ResizeObserver(update)
    obs.observe(el)
    return () => obs.disconnect()
  }, [blockMode, externalHeight])

  const gridRef = useRef<Grid>(null)
  const [gutter, setGutter] = useState(0)
  const outerRef = useRef<HTMLDivElement>(null)
  const usableWidth = Math.max(size.width - gutter - padding * 2, cardWidth)
  const columnCount = Math.max(1, Math.floor((usableWidth + minGap) / (cardWidth + minGap)))
  const columnWidth = usableWidth / columnCount
  const rowHeight = cardHeight + minGap
  const secondaryRowHeight = (secondaryCardHeight ?? cardHeight) + minGap

  // 如果有分隔符，在原始 items 中插入占位，让分隔符独占一整行；同时记录分隔符所在行号
  const { padded, sepRowIndex } = useMemo(() => {
    if (separatorAfter == null || separatorAfter <= 0 || separatorAfter >= items.length) {
      return { padded: items, sepRowIndex: null as number | null }
    }
    // 前半行末尾补空，后半行开头从新行开始
    const rem = separatorAfter % columnCount
    const padEnd = rem === 0 ? 0 : columnCount - rem
    const result: any[] = [
      ...items.slice(0, separatorAfter),
      ...Array(padEnd).fill(null),      // 填充文件夹最后一行剩余格子
      SEP,                                // 分隔符
      ...Array(columnCount - 1).fill(null), // 分隔符行其余格子为空
      ...items.slice(separatorAfter),
    ]
    return { padded: result, sepRowIndex: (separatorAfter + padEnd) / columnCount }
  }, [items, separatorAfter, columnCount])

  const rowCount = Math.ceil(padded.length / columnCount)

  useLayoutEffect(() => {
    // react-window caches column offsets even when the window changes width.
    gridRef.current?.resetAfterColumnIndex(0)
  }, [columnWidth])



  const getRowHeight = useCallback((rowIndex: number) => {
    if (sepRowIndex != null && rowIndex === sepRowIndex) return SEP_ROW_HEIGHT
    if (sepRowIndex != null && rowIndex > sepRowIndex) return secondaryRowHeight
    return rowHeight
  }, [sepRowIndex, rowHeight, secondaryRowHeight])
  const getColumnWidth = useCallback(() => columnWidth, [columnWidth])

  // Cell 作为 react-window 的"单元格渲染组件"传给 <Grid>，react-window 内部会把它
  // 当成一个组件类型来实例化——这意味着只要 Cell 这个函数的引用变了，react-window
  // 就会认为"组件类型变了"，把当前屏幕上所有已渲染的单元格整个卸载重装一遍
  // （不是重渲染，是真的卸载再重新创建）。
  //
  // 之前的写法把 renderItem（父组件传进来的渲染函数）放进了 Cell 的 useCallback
  // 依赖数组，而 renderItem 自己又依赖了整个 store 的 data 对象——只要点了任何
  // 会改 data 的操作（获取封面/置顶/打标签/标记已看…），data 引用变化一路传导到
  // Cell 引用变化，触发"当前屏幕所有卡片整体卸载重装"，卡片内部 state（比如封
  // 面 hash）重新初始化、重新发一次请求，看起来就是"其他封面全部闪一下"。
  //
  // 改成用 ref 存最新的这几个依赖值，Cell 自身引用永远不变（依赖数组清空）—— 这样
  // react-window 只会正常 diff 更新 props，不会再整体卸载重装。真正需要刷新的那
  // 一张卡片，还是会因为调用方在它自己的 key 里加了版本号（如 `${path}:v${n}`）
  // 正常重新挂载、拿到新封面；没变的卡片因为 key 没变，不会再被殃及。
  // 这个 ref 必须在渲染阶段【同步】赋值，不能放进 useLayoutEffect —— 之前放在
  // useLayoutEffect 里翻过车：VirtualGrid 首次挂载时容器宽度还没测出来，
  // columnCount 先算出一个错误的兜底值 1；等 ResizeObserver 测出真实宽度后
  // 重新渲染，columnCount 变成正确值，但 itemDataKey 也跟着变，导致
  // <Grid key={itemDataKey}> 换新实例挂载——react-window 挂载新 Grid、首次
  // 渲染可见单元格是在 React 渲染阶段同步完成的，比 useLayoutEffect 更早，
  // 于是这一批格子拿到的还是 ref 里没来得及更新的旧 columnCount(=1)，
  // 摆到按正确 6 列算出来的位置上，就变成"每行整体错位一格"的重复/错乱。
  // 而且改 ref 本身不会触发重渲染，react-window 不会主动重新调用 Cell 纠正，
  // 这批错误渲染的格子会一直留在画面上，直到用户滚动之类的操作碰巧触发刷新。
  // 改成渲染阶段直接赋值，保证 Grid 挂载、调用 Cell 的那一刻，ref 里已经是
  // 这一次渲染算出来的最新 columnCount，不会再有这个时间差。
  const cellStateRef = useRef({ padded, columnCount, renderItem, itemKey, minGap, cardWidth, padding })
  cellStateRef.current = { padded, columnCount, renderItem, itemKey, minGap, cardWidth, padding }

  const Cell = useCallback(({ columnIndex, rowIndex, style }: any) => {
    const { padded, columnCount, renderItem, itemKey, minGap, cardWidth, padding } = cellStateRef.current
    const index = rowIndex * columnCount + columnIndex
    if (index >= padded.length) return null
    const item = padded[index]
    if (item === null) return null
    if (item === SEP) {
      return (
        <div style={{ ...style, left: padding, display: 'flex', alignItems: 'center' }}>
          <div className="w-full flex items-center px-2" style={{ color: 'var(--kq-text-dim)', fontSize: 11 }}>
            <span className="flex-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />
            <span className="mx-3 font-medium">📺 根目录视频</span>
            <span className="flex-1 border-t" style={{ borderColor: 'var(--kq-border)' }} />
          </div>
        </div>
      )
    }
    // Distribute the spare width across gaps, keeping incomplete rows aligned.
    const fraction = columnCount === 1 ? .5 : columnIndex / (columnCount - 1)
    const left = padding + style.left + (style.width - cardWidth) * fraction
    return (
      <div key={itemKey(item)} style={{ ...style, left, width: cardWidth, display: 'flex', paddingTop: minGap / 2 }}>
        {renderItem(item)}
      </div>
    )
  }, []) // 空依赖 —— Cell 引用永远稳定，react-window 不会因为这个卸载重装单元格

  const itemDataKey = useMemo(() => {
    const base = items.map(itemKey).join(',')
    if (separatorAfter != null) return `${base}|sep${separatorAfter}|col${columnCount}|h${rowHeight}|sh${secondaryRowHeight}`
    return `${base}|col${columnCount}|h${rowHeight}`
  }, [items, itemKey, separatorAfter, columnCount, rowHeight, secondaryRowHeight])

  useLayoutEffect(() => {
    const outer = outerRef.current
    if (!outer) return
    const measure = () => setGutter(outer.offsetWidth - outer.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(outer)
    return () => observer.disconnect()
  }, [itemDataKey, size.width, size.height])

  const handleGridScroll = useCallback(({ scrollTop }: { scrollTop: number }) => {
    if (scrollKey) saveScrollPosition(scrollKey, scrollTop)
  }, [scrollKey])
  const initialScrollTop = scrollKey ? getScrollPosition(scrollKey) : 0

  if (size.width === 0 || size.height === 0) {
    return <div ref={containerRef} className={blockMode ? 'w-full' : 'absolute inset-0'} style={blockMode ? { height: externalHeight, overflow: 'hidden' } : undefined} />
  }

  return (
    <div ref={containerRef} className={blockMode ? 'w-full' : 'absolute inset-0'} style={blockMode ? { height: externalHeight, overflow: 'hidden' } : undefined}>
      <Grid
        ref={gridRef}
        outerRef={outerRef}
        key={itemDataKey}
        columnCount={columnCount}
        columnWidth={getColumnWidth}
        rowCount={rowCount}
        rowHeight={getRowHeight}
        width={size.width}
        height={size.height}
        initialScrollTop={initialScrollTop}
        onScroll={handleGridScroll}
        style={{ scrollbarGutter: 'stable', paddingTop: padding, overflowX: 'hidden' as const, ...(blockMode ? { overflow: 'hidden' as const } : {}) }}
      >
        {Cell}
      </Grid>
    </div>
  )
}

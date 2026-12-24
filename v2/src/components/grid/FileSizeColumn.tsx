import { formatFileSize } from '@/utils/fileSizes'

const cellClass = 'w-[88px] shrink-0 text-right text-[11px] tabular-nums whitespace-nowrap'

export function FileSizeHeader() {
  return (
    <div className="flex shrink-0 items-center justify-between px-3 py-1 border-b text-[11px]"
      style={{ backgroundColor: 'var(--kq-bg-toolbar)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-dim)' }}>
      <span>名称</span>
      <span className={cellClass}>大小</span>
    </div>
  )
}

export function FileSizeCell({ bytes, selected }: { bytes?: number; selected?: boolean }) {
  const label = formatFileSize(bytes)
  return <span className={cellClass} style={{ color: selected ? '#fff' : 'var(--kq-text-dim)' }}
    title={label && typeof bytes === 'number' ? bytes.toLocaleString('zh-CN') + ' 字节' : undefined}>{label}</span>
}

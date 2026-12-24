export type FileSizeSort = 'asc' | 'desc' | null

function known(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

const sizeNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })

export function formatFileSize(bytes: unknown): string {
  if (!known(bytes)) return ''
  if (bytes < 1024 ** 2) return sizeNumber.format(Math.ceil(bytes / 1024)) + ' KB'
  for (const [unit, power] of [['PB', 5], ['TB', 4], ['GB', 3], ['MB', 2]] as const) {
    if (bytes >= 1024 ** power) return sizeNumber.format(bytes / 1024 ** power) + ' ' + unit
  }
  return ''
}

/** Stable: retain the existing sort for equal/missing sizes in either direction. */
export function sortFileNamesBySize(names: string[], sizes: Record<string, number>, direction: FileSizeSort): string[] {
  if (!direction) return names
  return [...names].sort((a, b) => {
    const x = sizes[a]
    const y = sizes[b]
    if (!known(x)) return known(y) ? 1 : 0
    if (!known(y)) return -1
    return direction === 'desc' ? y - x : x - y
  })
}

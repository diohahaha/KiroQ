export interface FolderReadingEntry {
  relativePath: string
  openedAt: number
}

const readingTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
})

export function formatFolderReadingLabel(entry?: FolderReadingEntry) {
  return entry ? '上次打开：' + entry.relativePath + ' · ' + readingTime.format(entry.openedAt) : null
}

// Index by the actual child name (not a display alias). Windows paths are case insensitive.
export function latestByChildFolder(folder: string, children: readonly string[], history: Readonly<Record<string, number>>) {
  const result = new Map<string, FolderReadingEntry>()
  if (!children.length) return result
  const normalized = (path: string) => path.replace(/[\\/]+/g, '/')
  const prefix = normalized(folder).replace(/\/+$/, '') + '/'
  const key = prefix.toLowerCase()
  const childrenByKey = new Map(children.map(name => [name.toLowerCase(), name]))
  for (const [file, openedAt] of Object.entries(history)) {
    if (!Number.isFinite(openedAt) || openedAt <= 0 || openedAt > 8.64e15) continue
    const path = normalized(file)
    if (path.slice(0, prefix.length).toLowerCase() !== key) continue
    const rest = path.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash < 1 || slash === rest.length - 1) continue
    const child = childrenByKey.get(rest.slice(0, slash).toLowerCase())
    if (child === undefined) continue
    const relativePath = rest.slice(slash + 1)
    const previous = result.get(child)
    if (!previous || openedAt > previous.openedAt || (openedAt === previous.openedAt && relativePath < previous.relativePath)) {
      result.set(child, { relativePath, openedAt })
    }
  }
  return result
}

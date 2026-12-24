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

/** Index immediate children by real filename; also retain old descendant history for folders. */
export function indexDetailReading(
  folder: string, children: readonly string[], files: readonly string[], history: Readonly<Record<string, number>>,
) {
  const folders = new Map<string, FolderReadingEntry>()
  const directFiles = new Map<string, FolderReadingEntry>()
  const indexedFolders = new Map(children.map(name => [name.toLowerCase(), name]))
  const indexedFiles = new Map(files.map(name => [name.toLowerCase(), name]))
  const normalized = (p: string) => p.replace(/[\\/]+/g, '/')
  const prefix = normalized(folder).replace(/\/+$/, '') + '/'
  const key = prefix.toLowerCase()
  if (!indexedFolders.size && !indexedFiles.size) return { folders, files: directFiles }
  const remember = (entries: Map<string, FolderReadingEntry>, actual: string, relativePath: string, openedAt: number) => {
    const previous = entries.get(actual)
    if (!previous || openedAt > previous.openedAt || (openedAt === previous.openedAt && relativePath < previous.relativePath)) {
      entries.set(actual,{relativePath,openedAt})
    }
  }
  for (const [name, openedAt] of Object.entries(history)) {
    if (!Number.isFinite(openedAt) || openedAt <= 0 || openedAt > 8.64e15) continue
    const item = normalized(name)
    if (item.slice(0,prefix.length).toLowerCase() !== key) continue
    const rest = item.slice(prefix.length)
    const slash = rest.indexOf('/')
    const childKey = (slash < 0 ? rest : rest.slice(0,slash)).toLowerCase()
    const child = indexedFolders.get(childKey)
    if (child !== undefined && slash !== rest.length - 1) {
      remember(folders,child, slash < 0 ? child : rest.slice(slash+1),openedAt)
    } else if (slash < 0) {
      const file = indexedFiles.get(childKey)
      if (file !== undefined) remember(directFiles,file,file,openedAt)
    }
  }
  return { folders, files: directFiles }
}

// Preserve the existing per-folder history interface used by code and sorting tests.
export function latestByChildFolder(folder: string, children: readonly string[], history: Readonly<Record<string, number>>) {
  return indexDetailReading(folder, children, [], history).folders
}

/** The most recent item across both kinds; do not depend on sort order or filters. */
export function latestDetailReadingMarker(history: { folders: ReadonlyMap<string, FolderReadingEntry>; files: ReadonlyMap<string, FolderReadingEntry> }) {
  let winner: { kind: 'folder' | 'file'; name: string; entry: FolderReadingEntry } | undefined
  for (const [kind, entries] of [['folder',history.folders],['file',history.files]] as const) {
    for (const [name,entry] of entries) {
      if (!winner || entry.openedAt > winner.entry.openedAt ||
          (entry.openedAt === winner.entry.openedAt && name < winner.name)) {
        winner = { kind, name, entry }
      }
    }
  }
  return winner
}

export function latestChildReadingMarker(entries: ReadonlyMap<string, FolderReadingEntry>) {
  const marker = latestDetailReadingMarker({ folders: entries, files: new Map() })
  return marker && { name: marker.name, entry: marker.entry }
}

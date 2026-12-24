import { promises as fs } from 'fs'
import * as path from 'path'

/** One request per live list, direct file entries only, no contents and no recursion. */
export async function readFileSizes(directory: unknown, names: unknown): Promise<Record<string, number>> {
  const sizes: Record<string, number> = Object.create(null)
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0') || !Array.isArray(names)) return sizes
  const entries = Array.from(new Set(names.filter((name): name is string =>
    typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !/[\\/:\x00]/.test(name)
  )))
  let next = 0
  await Promise.all(Array.from({ length: Math.min(12, entries.length) }, async () => {
    while (next < entries.length) {
      const name = entries[next++]
      try {
        const info = await fs.lstat(path.join(directory, name))
        if (info.isFile() && Number.isSafeInteger(info.size) && info.size >= 0) sizes[name] = info.size
      } catch { /* An unreadable or moved file has no size value. */ }
    }
  }))
  return sizes
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FileSizeSort } from '@/utils/fileSizes'

const EMPTY: Record<string, number> = Object.create(null)

type Batch = {
  directory: string
  names: string[]
  result: Promise<Record<string, number>>
}

/** Reuse one batch per current scan and reject stale directory/scan results. */
export function useListFileSizes(directory: string, names: string[], enabled: boolean) {
  const batchRef = useRef<Batch | null>(null)
  const [result, setResult] = useState<{ directory: string; names: string[]; sizes: Record<string, number> } | null>(null)
  const needed = enabled && !!directory && names.length > 0 && typeof window.api?.getFileSizes === 'function'

  useEffect(() => {
    if (!needed) return
    let batch = batchRef.current
    if (!batch || batch.directory !== directory || batch.names !== names) {
      const result = Promise.resolve().then(() => window.api.getFileSizes(directory, names))
      batch = { directory, names, result }
      batchRef.current = batch
    }
    const observed = batch
    let current = true
    observed.result.then(sizes => {
      if (current) setResult({ directory, names, sizes: sizes || EMPTY })
    }).catch(() => {
      if (batchRef.current === observed) batchRef.current = null
      if (current) setResult({ directory, names, sizes: EMPTY })
    })
    return () => { current = false }
  }, [directory, names, needed])

  const ready = result?.directory === directory && result.names === names
  return { sizes: needed && ready ? result.sizes : EMPTY, loading: needed && !ready }
}

function storedSort(key: string): FileSizeSort {
  if (!key) return null
  try {
    const saved = localStorage.getItem(key)
    return saved === 'asc' || saved === 'desc' ? saved : null
  } catch { return null }
}

/** Independent folder preference. Reading or changing views never writes it. */
export function useFileSizeSort(scope: string) {
  const key = scope ? 'kq-file-size-sort:' + scope.toLowerCase() : ''
  const [current, setCurrent] = useState(() => ({ key, value: storedSort(key) }))
  const value = current.key === key ? current.value : storedSort(key)
  const setValue = useCallback((sort: FileSizeSort) => {
    setCurrent({ key, value: sort })
    if (!key) return
    try {
      if (sort) localStorage.setItem(key, sort)
      else localStorage.removeItem(key)
    } catch { /* Keep the current session usable if storage is unavailable. */ }
  }, [key])
  return [value, setValue] as const
}

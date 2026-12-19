import { useEffect, useRef, useState } from 'react'

const inFlight = new Map<string, Promise<string | null>>()
const recentReady = new Map<string, string>()

function requestThumbnail(key: string, path: string, width: number, height: number) {
  const pending = inFlight.get(key)
  if (pending) return pending
  const task = Promise.resolve().then(() => window.api.getThumbnail(path, width, height)).then(hash => {
    recentReady.delete(key)
    if (hash) {
      if (recentReady.size >= 256) recentReady.delete(recentReady.keys().next().value!)
      recentReady.set(key, hash)
    }
    return hash
  }).catch(() => {
    recentReady.delete(key)
    return null
  }).finally(() => {
    if (inFlight.get(key) === task) inFlight.delete(key)
  })
  inFlight.set(key, task)
  return task
}

/** Start near the viewport; share a completion promise across re-mounts, not a one-shot event. */
export function useVideoThumbnail(filePath: string, width: number, height: number) {
  const key = JSON.stringify([filePath, width, height])
  const targetRef = useRef<HTMLDivElement>(null)
  const [result, setResult] = useState<{ key: string; hash: string | null }>()
  const hash = result?.key === key ? result.hash : recentReady.get(key) ?? null

  useEffect(() => {
    let active = true
    let started = false
    let observer: IntersectionObserver | undefined
    const start = () => {
      if (!active || started) return
      started = true
      observer?.disconnect()
      requestThumbnail(key, filePath, width, height).then(next => {
        if (active) setResult({ key, hash: next })
      })
    }
    if (targetRef.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) start()
      }, { rootMargin: '220px' })
      observer.observe(targetRef.current)
    } else {
      start()
    }
    return () => {
      active = false
      observer?.disconnect()
    }
  }, [key, filePath, width, height])

  return {
    targetRef,
    thumbnailSrc: hash ? `kiroq://thumbnail/${hash}` : undefined,
    onThumbnailError: () => {
      if (recentReady.get(key) === hash) recentReady.delete(key)
      // A removed or unreadable cache file falls back to the placeholder, without polling.
      setResult(current => current && current.key === key && current.hash !== hash ? current : { key, hash: null })
    },
  }
}

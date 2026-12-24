import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { loadOriginal, queueVisibleOriginal } from '@/utils/originalImageQueue'

interface Props {
  filePath: string
  alt?: string
  placeholder: ReactNode
}

/** A virtualized card reserves its space immediately; original decode starts only when visible. */
export function OriginalImage({ filePath, alt = '', placeholder }: Props) {
  const gate = useRef<HTMLDivElement>(null)
  const bitmap = useRef<HTMLImageElement>(null)
  const [shownPath, setShownPath] = useState<string | null>(null)

  useEffect(() => {
    const holder = gate.current
    const image = bitmap.current
    if (!holder || !image) return
    const control = new AbortController()
    let visible = false
    let admitted = false
    let dropQueued: (() => void) | undefined
    const reveal = (inView: boolean) => {
      visible = inView
      if (!visible) {
        dropQueued?.()
        dropQueued = undefined
        return
      }
      if (admitted || dropQueued) return
      dropQueued = queueVisibleOriginal(async () => {
        dropQueued = undefined
        if (!visible || admitted || control.signal.aborted) return
        admitted = true
        const source = 'kiroq://cover/' + encodeURIComponent(filePath)
        const loaded = await loadOriginal(image, source, control.signal)
        if (!control.signal.aborted) setShownPath(loaded ? filePath : null)
      })
    }
    // IntersectionObserver with root=null also clips against ancestors' scrollports;
    // no positive rootMargin means an overscan-mounted card cannot fetch early.
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      const latest = entries[entries.length - 1]
      if (latest) reveal(latest.isIntersecting && latest.intersectionRatio > 0)
    }, { threshold: [0, 0.001] })
    if (observer) observer.observe(holder)
    else reveal(true)
    return () => {
      observer?.disconnect()
      dropQueued?.()
      control.abort()
    }
  }, [filePath])
  const ready = shownPath === filePath
  return (
    <div ref={gate} className="relative w-full h-full">
      {!ready && placeholder}
      <img key={filePath} ref={bitmap} alt={alt} draggable={false} decoding="async"
        className="absolute inset-0 w-full h-full object-cover"
        style={{ visibility: ready ? 'visible' : 'hidden' }} />
    </div>
  )
}

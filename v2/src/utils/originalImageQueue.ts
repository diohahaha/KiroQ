/** Ordinary originals are admitted only while visible. Keep slots until actual decode settles. */
const MAX_ACTIVE = 2
let active = 0
const waiting = new Set<() => Promise<void>>()

function pump(): void {
  while (active < MAX_ACTIVE) {
    const next = waiting.values().next().value
    if (!next) return
    waiting.delete(next)
    active++
    void Promise.resolve().then(next).catch(() => {}).finally(() => {
      active--
      pump()
    })
  }
}

/** Cancel only pending work; the job owns cancellation of an admitted request. */
export function queueVisibleOriginal(job: () => Promise<void>): () => void {
  waiting.add(job)
  pump()
  return () => { waiting.delete(job) }
}

export function loadOriginal(image: HTMLImageElement, url: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    let settled = false
    let aborted = false
    let decoderStarted = false
    let timeout: ReturnType<typeof setTimeout>
    const finish = (loaded: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      image.removeEventListener('error', error)
      image.removeEventListener('load', loadedEvent)
      if (aborted) image.removeAttribute('src')
      resolve(loaded && !aborted)
    }
    const cancel = () => {
      if (aborted || settled) return
      aborted = true
      // Do not clear src while Chromium owns an admitted decode: its native
      // promise may stall after an abrupt src change. Discard the result,
      // but let this bounded slot finish before admitting another original.
      if (!decoderStarted) finish(false)
    }
    const error = () => finish(false)
    const loadedEvent = () => finish(true)
    const canDecode = typeof image.decode === 'function'
    signal.addEventListener('abort', cancel, { once: true })
    if (!canDecode) {
      image.addEventListener('error', error, { once: true })
      image.addEventListener('load', loadedEvent, { once: true })
    }
    timeout = setTimeout(() => {
      aborted = true
      finish(false)
    }, 45000)
    try {
      image.src = url
      if (canDecode) {
        const pending = image.decode()
        decoderStarted = true
        void pending.then(loadedEvent, error)
      }
    } catch { error() }
  })
}

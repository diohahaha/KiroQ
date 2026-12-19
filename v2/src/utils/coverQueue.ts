// Bound renderer requests before they enter the main process. Off-screen
// cells can drop queued work without touching the disk or decoding archives.
const waiting: Array<() => void> = []
let running = 0
const limit = 6

function pump() {
  while (running < limit && waiting.length) waiting.shift()!()
}

export function queueCover(load: () => Promise<string | null>, cancelled: () => boolean) {
  return new Promise<string | null>((resolve, reject) => {
    waiting.push(() => {
      if (cancelled()) { resolve(null); return }
      running++
      Promise.resolve().then(load).then(resolve, reject).finally(() => {
        running--
        pump()
      })
    })
    pump()
  })
}

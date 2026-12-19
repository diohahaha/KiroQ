// Limit concurrent work before beginning asynchronous disk scans or utility cover generation.
export class ConcurrencyQueue {
  private running = 0
  private waiters: Array<() => void> = []

  constructor(private concurrency: number) {}

  async run<T>(task: () => T | Promise<T>): Promise<T> {
    await this.acquire()
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      return await task()
    } finally {
      this.release()
    }
  }

  private acquire(): Promise<void> {
    if (this.running < this.concurrency) {
      this.running++
      return Promise.resolve()
    }
    return new Promise(resolve => {
      this.waiters.push(() => { this.running++; resolve() })
    })
  }

  private release(): void {
    this.running--
    const next = this.waiters.shift()
    if (next) next()
  }
}

// 封面生成（含 zip/cbz/epub 解压）统一走这个队列，同时最多 2 个任务在跑
export const coverQueue = new ConcurrencyQueue(2)

// Bound simultaneous asynchronous directory reads.
export const scanQueue = new ConcurrencyQueue(6)

// PDF 封面渲染（pdftoppm 走独立进程，不会阻塞主线程，但同时起太多进程还是
// 会抢 CPU/内存，给个并发上限；比 zip 那条队列宽松一些，因为不占用 Node 主线程）
export const pdfQueue = new ConcurrencyQueue(3)

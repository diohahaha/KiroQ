/** 并发执行异步任务，避免一次向主进程灌几十上百个扫描请求 */
export async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void> | void,
): Promise<void> {
  let next = 0
  const workerCount = Math.min(Math.max(1, limit), items.length)
  const run = async () => {
    while (true) {
      const i = next++
      if (i >= items.length) return
      await worker(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: workerCount }, run))
}

/** A small lazy pool for disk/decode jobs. Only metadata travels back to the main process. */
import { utilityProcess, app } from 'electron'
import type { UtilityProcess } from 'electron'
import * as path from 'node:path'
import type { ImageCoverRequest, ImageCoverResult } from './coverLimits'

type Pending = { job: ImageCoverRequest; resolve: (result: ImageCoverResult) => void }
type Current = Pending & { started: NodeJS.Timeout }

const JOB_TIMEOUT = 60000
const IDLE_TIMEOUT = 30000
const queued: Pending[] = []
let nextId = 0
let stopping = false
let listenerInstalled = false

class Slot {
  private proc: UtilityProcess | undefined
  private current: Current | undefined
  private idle: NodeJS.Timeout | undefined

  get busy(): boolean { return !!this.current }

  private finish(result: ImageCoverResult): void {
    const running = this.current
    if (!running) return
    this.current = undefined
    clearTimeout(running.started)
    running.resolve(result)
    if (this.proc) this.idle = setTimeout(() => this.stop('封面进程闲置'), IDLE_TIMEOUT).unref()
    if (!stopping) drain()
  }

  stop(reason: string): void {
    if (this.idle) clearTimeout(this.idle)
    const proc = this.proc
    this.proc = undefined
    const current = this.current
    if (current) {
      // Cancel the worker's ffmpeg/7z child first. Kill the utility only after a brief grace period.
      try { proc?.postMessage({ cancel: current.job.id }) } catch { /* process already gone */ }
      if (proc) setTimeout(() => { proc.kill() }, 300).unref()
    } else proc?.kill()
    this.finish({ status:'retry', warnings:[reason] })
  }

  start(pending: Pending): void {
    if (this.idle) clearTimeout(this.idle)
    this.current = { ...pending, started: setTimeout(() => this.stop('封面处理超过时间上限，请重试'), JOB_TIMEOUT).unref() }
    try {
      if (!this.proc) {
        const proc = utilityProcess.fork(path.join(__dirname,'archive-cover-worker.js'), [], { serviceName:'KiroQ cover worker' })
        this.proc = proc
        proc.on('message', (message: {id?:number; result?:ImageCoverResult}) => {
          if (proc !== this.proc || message?.id !== this.current?.job.id || !message?.result) return
          this.finish(message.result)
        })
        proc.once('exit', code => {
          if (proc !== this.proc) return
          this.proc = undefined
          this.finish({ status:'retry', warnings:['封面进程中断（退出码 ' + code + '），请重试'] })
        })
      }
      const proc = this.proc
      if (proc.pid !== undefined) proc.postMessage(pending.job)
      else proc.once('spawn', () => {
        if (proc !== this.proc || this.current?.job.id !== pending.job.id) return
        try { proc.postMessage(pending.job) } catch { this.stop('无法发送封面任务，请重试') }
      })
    } catch {
      this.stop('无法启动封面进程，请重试')
    }
  }
}

const slots = [new Slot(), new Slot()]
function drain(): void {
  if (stopping) return
  for (const slot of slots) {
    if (!queued.length) return
    if (!slot.busy) slot.start(queued.shift()!)
  }
}

export function requestImageCover(job: Omit<ImageCoverRequest,'id'>): Promise<ImageCoverResult> {
  if (stopping) return Promise.resolve({ status:'retry', warnings:[] })
  if (!listenerInstalled) {
    listenerInstalled = true
    app.once('before-quit', () => {
      stopping = true
      for (const pending of queued.splice(0)) pending.resolve({ status:'retry', warnings:[] })
      for (const slot of slots) slot.stop('软件正在关闭')
    })
  }
  return new Promise(resolve => {
    queued.push({ job:{ id:++nextId, ...job }, resolve })
    drain()
  })
}

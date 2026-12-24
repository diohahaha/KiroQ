/** Record an opening only after it was accepted; an external viewer can stay open indefinitely. */
import { shell } from 'electron'
import { spawn } from 'child_process'
import { stat } from 'fs/promises'
import { recordOpened } from './imageStore'

function launchViewer(viewerPath: string, filePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const proc = spawn(viewerPath, [filePath], { detached: true, stdio: 'ignore' })
      proc.once('spawn', () => { proc.unref(); resolve(true) })
      // A later exit (or error after spawn) must not trigger a second app launch.
      proc.once('error', () => resolve(false))
    } catch { resolve(false) }
  })
}

export async function openImageResourceWithTime(filePath: string, viewerPath: string | null): Promise<number | null> {
  try {
    if (typeof filePath !== 'string' || !(await stat(filePath)).isFile()) return null
    if (typeof viewerPath === 'string' && viewerPath.trim() && await launchViewer(viewerPath, filePath)) {
      return recordOpened(filePath)
    }
    if (await shell.openPath(filePath) === '') return recordOpened(filePath)
  } catch { /* invalid or no available viewer: do not displace the last accepted open */ }
  return null
}

export async function openImageResource(filePath: string, viewerPath: string | null): Promise<boolean> {
  return (await openImageResourceWithTime(filePath, viewerPath)) !== null
}

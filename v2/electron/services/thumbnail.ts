/**
 * Video JPEG cache. Image/ebook consumers keep their existing IDs and image bytes.
 */
import { app } from 'electron'
import { execFile } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import * as path from 'path'
import * as fs from 'fs'
import { findFfmpeg } from './ffmpegLocator'
import { ConcurrencyQueue } from './taskQueue'

function thumbDir(): string {
  const dir = path.join(app.getPath('userData'), 'thumbnails')
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function thumbnailPath(videoId: string): string {
  return path.join(thumbDir(), `${videoId}.jpg`)
}

export function thumbnailExists(videoId: string): boolean {
  return fs.existsSync(thumbnailPath(videoId))
}

const videoQueue = new ConcurrencyQueue(2)
const inFlight = new Map<string, Promise<string | null>>()
const retryAfter = new Map<string, number>()

async function hasBytes(file: string): Promise<boolean> {
  try {
    const info = await fs.promises.stat(file)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

async function fingerprint(file: string): Promise<string | null> {
  try {
    const info = await fs.promises.stat(file, { bigint: true })
    if (!info.isFile()) return null
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } catch {
    return null
  }
}

/** Keep the legacy generateThumbnail(file,id,w,h) API for image-library video entries. */
export function generateThumbnail(
  videoPath: string,
  videoId: string,
  width: number,
  height: number,
  stillCurrent?: () => Promise<boolean>,
): Promise<string | null> {
  const output = thumbnailPath(videoId)
  const active = inFlight.get(output)
  if (active) return active
  const task = videoQueue.run(async () => {
    if (stillCurrent && !await stillCurrent()) return null
    if (await hasBytes(output)) return output
    if ((retryAfter.get(output) ?? 0) > Date.now()) return null

    const exe = findFfmpeg()
    if (!exe) return null

    // Keep the temporary file beside the final file so rename publishes it atomically.
    const tmp = path.join(path.dirname(output), `.${videoId}.${randomUUID()}.tmp`)
    try {
      const args = [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-ss', '5', '-i', videoPath,
        '-vframes', '1',
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:exact=1`,
        '-q:v', '3', '-c:v', 'mjpeg', '-f', 'image2', '-update', '1', tmp,
      ]
      const ok = await new Promise<boolean>(resolve => {
        execFile(exe, args, { timeout: 20000, windowsHide: true }, err => {
          if (err) console.debug('[thumbnail] ffmpeg failed:', err.message)
          resolve(!err)
        })
      })
      if (!ok || !await hasBytes(tmp)) {
        // Avoid restarting ffmpeg repeatedly on a broken file during virtual scroll.
        if (retryAfter.size >= 256) retryAfter.delete(retryAfter.keys().next().value!)
        retryAfter.set(output, Date.now() + 30000)
        return null
      }
      if (stillCurrent && !await stillCurrent()) return null
      await fs.promises.rename(tmp, output)
      retryAfter.delete(output)
      return output
    } catch (err) {
      console.debug('[thumbnail] cache publication failed:', err)
      return null
    } finally {
      await fs.promises.unlink(tmp).catch(() => {})
    }
  }).catch(() => null).finally(() => {
    if (inFlight.get(output) === task) inFlight.delete(output)
  })
  inFlight.set(output, task)
  return task
}

/** Return an ID only once its JPEG is ready; changed source metadata produces a new ID. */
export async function getVideoThumbnail(videoPath: string, width: number, height: number): Promise<string | null> {
  if (typeof videoPath !== 'string' || !videoPath || !Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > 4096 || height > 4096) return null
  const input = path.resolve(videoPath)
  const stamp = await fingerprint(input)
  if (!stamp) return null
  const hash = createHash('sha256').update(JSON.stringify(['video-jpeg-v2', input, stamp, width, height])).digest('hex')
  // A ready hit avoids the queue; the second stat is for queued/in-flight generation only.
  if (await hasBytes(thumbnailPath(hash))) return hash
  const output = await generateThumbnail(input, hash, width, height, async () => await fingerprint(input) === stamp)
  return output ? hash : null
}

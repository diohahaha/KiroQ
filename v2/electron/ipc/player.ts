/**
 * Player IPC handlers
 */
import { app, shell } from 'electron'
import { ipcMain, BrowserWindow } from 'electron'
import { spawn } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import { IPC } from '../../shared/types'
import { startWatching, stopWatching } from '../services/potplayerWatcher'
import { actualPlaybackTotal, addActualPlaybackTime, checkpointActualPlayback, markWatched } from '../services/store'
import { isPotPlayerPath, startPlaybackTiming, stopPlaybackTiming } from '../services/potplayerClock'
import { resolveDefaultPotPlayer } from '../services/defaultPotPlayer'
import { scanFolder } from '../services/scanner'

function getPlayerPath(): string {
  const fp = path.join(app.getPath('userData'), 'kiroq-settings.json')
  try {
    if (fs.existsSync(fp)) {
      const s = JSON.parse(fs.readFileSync(fp, 'utf-8'))
      return s.playerPath || ''
    }
  } catch { /* ignore */ }
  return ''
}

let playerLaunchGeneration = 0

export function registerPlayerIpc(mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC.PLAYER_LAUNCH, async (_e, videoFilePath: string, folderPath: string) => {
    const generation = ++playerLaunchGeneration
    let fileExists = false
    try { fileExists = (await fs.promises.stat(videoFilePath)).isFile() } catch { /* missing media */ }
    if (!fileExists || generation !== playerLaunchGeneration) return false
    const configuredPlayer = getPlayerPath()
    const playerPath = configuredPlayer || await resolveDefaultPotPlayer(videoFilePath)
    if (generation !== playerLaunchGeneration) return false
    let proc: ReturnType<typeof spawn> | null = null
    if (playerPath) {
      try {
        const child = spawn(playerPath, [videoFilePath], { detached: true, stdio: "ignore", windowsHide: true })
        const started = await new Promise<boolean>(resolve => {
          child.once("spawn", () => resolve(true))
          child.once("error", () => resolve(false))
        })
        if (started) proc = child
      } catch { /* invalid player executable */ }
      if (!proc && configuredPlayer) return false
    }
    if (generation !== playerLaunchGeneration) { proc?.unref(); return false }
    if (!proc) {
      const error = await shell.openPath(path.normalize(videoFilePath)).catch(() => "open failed")
      if (error || generation !== playerLaunchGeneration) return false
    }
    stopPlaybackTiming()
    const monitoredPotPlayer = !!proc && !!playerPath && isPotPlayerPath(playerPath)
    if (monitoredPotPlayer) stopWatching()
    markWatched(videoFilePath, folderPath)

    if (configuredPlayer && proc && proc.pid && !monitoredPotPlayer) {
      const { videos } = scanFolder(folderPath)
      startWatching(
        { procPid: proc.pid, videos, folderPath },
        mainWindow,
        (playedFiles) => {
          for (const fileName of playedFiles) {
            const fp = path.join(folderPath, fileName)
            markWatched(fp, folderPath)
          }
          mainWindow.webContents.send('player:closed')
        },
      )
    }

    if (proc && proc.pid) {
      if (monitoredPotPlayer) {
        const sourceFolder = path.dirname(videoFilePath)
        const { videos: siblings } = scanFolder(sourceFolder)
        const markedEpisodes = new Set([path.normalize(videoFilePath).toLowerCase()])
        let lastUpdate = 0
        const publishPlayback = (total: number) => {
          if (!mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.PLAYER_PLAYBACK_ELAPSED, total)
        }
        startPlaybackTiming(proc.pid, videoFilePath, (elapsed, verifiedFile) => {
          if (verifiedFile) {
            const key = path.normalize(verifiedFile).toLowerCase()
            if (!markedEpisodes.has(key)) {
              markedEpisodes.add(key)
              markWatched(verifiedFile, sourceFolder)
            }
          }
          const total = addActualPlaybackTime(elapsed)
          const now = Date.now()
          if (now - lastUpdate >= 1500) { lastUpdate = now; publishPlayback(total) }
        }, () => {
          checkpointActualPlayback()
          publishPlayback(actualPlaybackTotal())
          if (!mainWindow.isDestroyed()) mainWindow.webContents.send('player:closed')
        }, siblings)
      }
      proc.unref()
    }

    return true
  })
}

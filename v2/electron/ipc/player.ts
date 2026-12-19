/**
 * Player IPC handlers
 */
import { app } from 'electron'
import { ipcMain, BrowserWindow } from 'electron'
import { spawn, exec } from 'child_process'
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
    stopPlaybackTiming()
    const configuredPlayer = getPlayerPath()
    const playerPath = configuredPlayer || await resolveDefaultPotPlayer(videoFilePath)
    if (generation !== playerLaunchGeneration) return false
    const monitoredPotPlayer = !!playerPath && isPotPlayerPath(playerPath)
    if (monitoredPotPlayer) stopWatching()

    let proc: ReturnType<typeof spawn> | null = null

    if (playerPath) {
      proc = spawn(playerPath, [videoFilePath], {
        detached: true, stdio: 'ignore', windowsHide: true,
      })
      if (!configuredPlayer) {
        proc.once('error', () => {
          if (generation === playerLaunchGeneration) {
            exec(`start "" "${videoFilePath}"`, { windowsHide: true })
          }
        })
      }
    } else {
      exec(`start "" "${videoFilePath}"`, { windowsHide: true })
    }

    if (configuredPlayer && proc && proc.pid) {
      const { videos } = scanFolder(folderPath)
      markWatched(videoFilePath, folderPath)

      // A monitored PotPlayer needs verified episode identity, not fuzzy caption matches.
      if (!monitoredPotPlayer) startWatching(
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
    } else if (!configuredPlayer) {
      // Preserve the system-default watched behavior, including when we've resolved
      // its command directly in order to know which process we launched.
      markWatched(videoFilePath, folderPath)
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

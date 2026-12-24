/**
 * Settings IPC handlers
 */
import { wallpaperAccent } from '../services/wallpaperAccent'
import { app, shell } from 'electron'
import { ipcMain, dialog, BrowserWindow } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import { IPC } from '../../shared/types'

export function registerSettingsIpc(mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC.SETTINGS_PICK_FOLDER, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择动漫根目录',
      properties: ['openDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(IPC.SETTINGS_PICK_PLAYER, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择播放器',
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(IPC.SETTINGS_PICK_IMAGE, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择封面图片',
      filters: [{ name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // ── 自定义背景图 ──
  ipcMain.handle(IPC.SETTINGS_PICK_BG_IMAGE, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择背景图片',
      filters: [{ name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(IPC.SETTINGS_PICK_BG_FOLDER, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择背景图片文件夹（每次启动随机换一张）',
      properties: ['openDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // 列出文件夹内的图片文件名（用于 folder 模式启动时随机选一张）
  ipcMain.handle('settings:wallpaperAccent', (_e, file: string) => wallpaperAccent(file))
  ipcMain.handle(IPC.SETTINGS_LIST_IMAGES_IN_FOLDER, async (_e, folderPath: string) => {
    try {
      const IMG_RE = /\.(jpe?g|png|webp|bmp|gif)$/i
      const files = (await fs.promises.readdir(folderPath)).filter(f => IMG_RE.test(f))
      return files.map(f => path.join(folderPath, f))
    } catch { return [] }
  })

  // ── 图片库：图片/压缩包查看器 + 电子书阅读器 ──
  ipcMain.handle(IPC.SETTINGS_PICK_IMAGE_VIEWER, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择图片/压缩包查看器',
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle(IPC.SETTINGS_PICK_EBOOK_VIEWER, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择电子书阅读器',
      filters: [{ name: '可执行文件', extensions: ['exe'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // 启动画面：选单张图
  ipcMain.handle('settings:pickSplashImage', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择启动画面图片',
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // 启动画面：选文件夹
  ipcMain.handle('settings:pickSplashFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择启动画面图片文件夹',
      properties: ['openDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  // 启动画面：保存配置到主进程可读的位置
  ipcMain.handle('settings:saveSplashConfig', async (_e, cfg: { mode: string; path: string | null }) => {
    const fp = path.join(app.getPath('userData'), 'splash.json')
    try { fs.writeFileSync(fp, JSON.stringify(cfg), 'utf-8') } catch {}
  })

  ipcMain.handle(IPC.SETTINGS_GET, async () => {
    const fp = path.join(app.getPath('userData'), 'kiroq-settings.json')
    try {
      if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, 'utf-8'))
    } catch { /* ignore */ }
    return null
  })

  // 在资源管理器打开文件夹
  ipcMain.handle(IPC.SHELL_OPEN_FOLDER, async (_e, filePath: string) => {
    shell.showItemInFolder(filePath)
  })

  // Only use the OS Recycle Bin; never fall back to permanent deletion.
  ipcMain.handle(IPC.SHELL_DELETE_FILE, async (event, filePath: unknown, confirmed?: unknown) => {
    const fail = async () => {
      await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '未移入回收站',
        message: '无法移入回收站，KiroQ 未永久删除。',
        buttons: ['知道了'],
      })
      return false
    }
    if (typeof filePath !== 'string' || filePath.includes('\0') || !path.isAbsolute(filePath)) return fail()
    if (process.platform === 'win32') {
      // A drive-relative/root-relative path or a device namespace is not a media path.
      const win = filePath.replace(/\//g, '\\')
      if (!/^(?:[a-z]:\\|\\\\[^\\?\.]+\\[^\\]+\\)/i.test(win)) return fail()
    }
    const target = path.resolve(filePath)
    if (target === path.parse(target).root) return fail()
    const inAppConfirmed = confirmed === true && event?.sender === mainWindow.webContents &&
      event?.senderFrame === mainWindow.webContents?.mainFrame && !!event?.senderFrame
    if (!inAppConfirmed) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '移入回收站',
        message: path.basename(target),
        buttons: ['取消', '移入'],
        defaultId: 0,
        cancelId: 0,
      })
      if (response !== 1) return false
    }
    try {
      await shell.trashItem(target)
      return true
    } catch {
      return fail()
    }
  })
}

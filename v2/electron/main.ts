/**
 * Electron Main Process — 装配所有服务
 */
import { app, BrowserWindow, protocol, Menu, ipcMain, dialog } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import { localOrigin, registerLocalRenderer } from './services/localRenderer'
import { initStore, flush, getData, save, videoStorageStatus } from './services/store'
import { migrateOldData } from './services/migrateOldData'
import { registerLibraryIpc } from './ipc/library'
import { registerSettingsIpc } from './ipc/settings'
import { registerPlayerIpc } from './ipc/player'
import { stopPlaybackTiming } from './services/potplayerClock'
import { registerBangumiIpc } from './ipc/bangumi'
import { registerImageLibraryIpc } from './ipc/imageLibrary'
import { flushImageStore, imageStorageStatus } from './services/imageStore'
import { flushCoverFailures } from './services/imageCover'
import { thumbnailPath } from './services/thumbnail'
import { IPC } from '../shared/types'

// 禁止重复启动
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) { app.quit() } else {
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

let mainWindow: BrowserWindow | null = null

// 启动画面：读用户设置 → 转 base64 → 拼成 CSS background 字符串
// 通过同步 IPC 直接发给 preload 用，不再写文件到渲染目录（不依赖 dev/build 目录结构，更可靠）
function computeSplashBg(): string {
  let splashBg = '#fff'
  try {
    const settingsPath = path.join(app.getPath('userData'), 'splash.json')
    console.log('[splash] 读取配置文件:', settingsPath, '是否存在:', fs.existsSync(settingsPath))
    if (fs.existsSync(settingsPath)) {
      const cfg = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'))
      console.log('[splash] 配置内容:', cfg)
      let imgPath: string | null = null
      if (cfg.mode === 'single' && cfg.path && fs.existsSync(cfg.path)) {
        imgPath = cfg.path
      } else if (cfg.mode === 'folder' && cfg.path && fs.existsSync(cfg.path)) {
        const IMG_RE = /\.(jpe?g|png|webp|bmp|gif)$/i
        const files = fs.readdirSync(cfg.path).filter(f => IMG_RE.test(f))
        if (files.length > 0) {
          imgPath = path.join(cfg.path, files[Math.floor(Math.random() * files.length)])
        }
      }
      if (imgPath) {
        const stat = fs.statSync(imgPath)
        if (stat.size < 5 * 1024 * 1024) { // 5MB 以内才内嵌，太大的跳过（原来是 2MB，放宽一点）
          const buf = fs.readFileSync(imgPath)
          const ext = path.extname(imgPath).slice(1).toLowerCase()
          const mime = ext === 'jpg' ? 'jpeg' : ext
          splashBg = `url(data:image/${mime};base64,${buf.toString('base64')}) center / cover no-repeat, #12121e`
        }
      }
    }
  } catch (err) {
    console.error('[splash] computeSplashBg 出错:', err)
  }
  console.log('[splash] 最终背景值:', splashBg.slice(0, 80), '...')
  return splashBg
}

function initialWindowBg(): string {
  // 和主题背景保持一致，避免窗口最小化/恢复时先露出一帧白色
  try {
    const fp = path.join(app.getPath('userData'), 'kiroq-settings.json')
    if (fs.existsSync(fp)) {
      const s = JSON.parse(fs.readFileSync(fp, 'utf-8'))
      const preset = String(s.themePreset || 'dark_blue')
      const isLight = preset.startsWith('light_')
        || (preset === 'custom' && s.customAccentMode === 'light')
      return isLight ? '#f2f2f7' : '#12121e'
    }
  } catch { /* ignore */ }
  return '#12121e'
}

function createWindow(): void {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'build', 'icon.ico')
    : path.join(process.cwd(), 'build', 'icon.ico')

  // 恢复上一次窗口位置/大小
  const statePath = path.join(app.getPath('userData'), 'window-state.json')
  let savedBounds: any = null
  try {
    if (fs.existsSync(statePath)) savedBounds = JSON.parse(fs.readFileSync(statePath, 'utf-8'))
  } catch {}

  mainWindow = new BrowserWindow({
    width: savedBounds?.width || 980,
    height: savedBounds?.height || 700,
    x: savedBounds?.x,
    y: savedBounds?.y,
    minWidth: 700, minHeight: 500,
    icon: iconPath, title: 'KiroQ',
    backgroundColor: initialWindowBg(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
    },
  })

  // 最小化恢复时强制重绘，避免先露出窗口底色的一帧白屏
  mainWindow.on('restore', () => {
    if (!mainWindow) return
    mainWindow.setBackgroundColor(initialWindowBg())
    mainWindow.webContents.invalidate()
  })

  // 关闭时保存窗口状态
  let geomTimer: ReturnType<typeof setTimeout> | null = null
  const saveWindowState = () => {
    if (!mainWindow || mainWindow.isMinimized()) return
    const [x, y] = mainWindow.getPosition()
    const [w, h] = mainWindow.getSize()
    try {
      fs.writeFileSync(statePath, JSON.stringify({ x, y, width: w, height: h }))
    } catch {}
  }
  mainWindow.on('resize', () => {
    if (geomTimer) clearTimeout(geomTimer)
    geomTimer = setTimeout(saveWindowState, 800)
  })
  mainWindow.on('move', () => {
    if (geomTimer) clearTimeout(geomTimer)
    geomTimer = setTimeout(saveWindowState, 800)
  })

  // 右键菜单 IPC（支持一层子菜单，目前只有图片库"标记标签"用到）
  ipcMain.handle(IPC.WINDOW_CONTEXT_MENU, async (_event, items) => {
    return new Promise<string | null>((resolve) => {
      const buildTemplate = (list: any[]): Electron.MenuItemConstructorOptions[] =>
        list.map((item: any) => {
          if (item.type === 'separator') return { type: 'separator' as const }
          const base: Electron.MenuItemConstructorOptions = {
            label: item.label,
            enabled: item.enabled !== false,
          }
          if (item.submenu && item.submenu.length > 0) {
            base.submenu = buildTemplate(item.submenu)
          } else {
            base.type = item.type === 'checkbox' ? ('checkbox' as const) : ('normal' as const)
            base.checked = item.checked
            base.click = () => resolve(item.id)
          }
          return base
        })
      Menu.buildFromTemplate(buildTemplate(items)).popup({
        window: mainWindow!,
        callback: () => resolve(null),
      })
    })
  })

  if (!app.isPackaged) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL || localOrigin)
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  mainWindow.on('closed', () => { mainWindow = null })
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.kiroq.app')
  Menu.setApplicationMenu(null)  // 去掉默认英文菜单栏
  initStore()

  // Only a real first launch can import legacy data. Never fill a blocked or recovered store.
  if (videoStorageStatus() === 'fresh') {
    const result = migrateOldData()
    if (result.data && (result.data.root || Object.keys(result.data.folderMeta).length > 0)) {
      // 合并迁移数据到 store（直接修改内存对象然后保存）
      const current = getData()
      Object.assign(current, result.data)
      save()
      console.log(`[main] migrated ${result.migrated} entries from old data`)
    }
  }

  // 注册 kiroq:// 协议（缩略图 + 封面图）
  // 注意：图片库的封面（图片原图/zip首图/epub封面）也统一走 thumbnailPath() 写盘，
  // 复用同一个 kiroq://thumbnail/{hash} 协议，不需要新增协议分支。
  protocol.registerFileProtocol('kiroq', (request, callback) => {
    const raw = decodeURIComponent(request.url.replace('kiroq://', ''))
    const url = raw.split('?')[0] // 去掉 query 参数（缓存破坏用）
    // 缩略图: kiroq://thumbnail/{hash}
    if (url.startsWith('thumbnail/')) {
      const hash = url.slice('thumbnail/'.length)
      const p = thumbnailPath(hash)
      if (p && p.includes('thumbnails')) { callback({ path: p }); return }
    }
    // 封面图: kiroq://cover/{absolutePath}
    if (url.startsWith('cover/')) {
      const filePath = url.slice('cover/'.length)
      if (filePath && /^[A-Za-z]:[\\\/]/.test(filePath)) {
        callback({ path: filePath }); return
      }
    }
    callback({ error: -2 })
  })

  // 启动画面：preload 用同步 IPC 在渲染前拿背景样式（必须在 createWindow() 之前注册）
  ipcMain.on('splash:getBg', (event) => {
    event.returnValue = computeSplashBg()
  })

  if (!app.isPackaged && !process.env.ELECTRON_RENDERER_URL) {
    registerLocalRenderer(path.join(__dirname, '..', 'dist'))
  }
  createWindow()
  registerLibraryIpc(mainWindow!)
  registerSettingsIpc(mainWindow!)
  registerPlayerIpc(mainWindow!)
  registerBangumiIpc()
  registerImageLibraryIpc(mainWindow!)
  const statuses = [ { name: '视频库', status: videoStorageStatus() }, { name: '图片库', status: imageStorageStatus() } ]
  const notices = statuses.flatMap(({ name, status }) => status === 'recovered'
    ? [name + '：已从最近的有效备份恢复。损坏原件（如果存在）已保留。']
    : status === 'blocked' ? [name + '：原档无法安全加载，已保护原件并停写。此时显示的内容可能不完整，改动不会保存。'] : [])
  if (notices.length && mainWindow) {
    void dialog.showMessageBox(mainWindow, { type: 'warning', title: 'KiroQ 数据保护',
      message: 'KiroQ 检查到本地数据问题', detail: notices.join('\n'), buttons: ['知道了'] }).catch(() => {})
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') { flush(); flushImageStore(); flushCoverFailures(); app.quit() }
})
app.on('before-quit', () => { stopPlaybackTiming(); flush(); flushImageStore(); flushCoverFailures() })
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
} // 关闭 gotTheLock else 块

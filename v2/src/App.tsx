/**
 * 顶层组件：NavBar 始终可见 + 页面路由 + 全局弹窗
 * ── 本版追加：视频库/图片库切换 ──
 * 两个库共用同一个 navigationStore（单一 stack），切换库模式时把 stack 重置到
 * 对应库的根目录，这样面包屑、goHome 等逻辑完全不用改。
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useCallback, useState } from 'react'
import { PageTransition } from '@/components/layout/PageTransition'
import { NavBar } from '@/components/layout/NavBar'
import { LibraryPage } from '@/pages/LibraryPage'
const DetailPage = lazy(() => import('@/pages/DetailPage').then(m => ({ default: m.DetailPage })))
import { ImageLibraryPage } from '@/pages/ImageLibraryPage'
const ImageDetailPage = lazy(() => import('@/pages/ImageDetailPage').then(m => ({ default: m.ImageDetailPage })))
const SettingsDialog = lazy(() => import('@/components/dialogs/SettingsDialog').then(m => ({ default: m.SettingsDialog })))
const EditDialog = lazy(() => import('@/components/dialogs/EditDialog').then(m => ({ default: m.EditDialog })))
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { SkeletonScreen } from '@/components/common/SkeletonScreen'
import { useNavigationStore } from '@/state/navigationStore'
import { useSettingsStore } from '@/state/settingsStore'
import { useUiStore } from '@/state/uiStore'
import { useLibraryStore } from '@/state/libraryStore'
import { useImageLibraryStore } from '@/state/imageLibraryStore'
import { np } from '@/utils/path'

export function App() {
  const current = useNavigationStore(s => s.current)
  const reset = useNavigationStore(s => s.reset)
  const customBg = useSettingsStore(s => s.customBg)
  const activeModal = useUiStore(s => s.activeModal)
  const confirmState = useUiStore(s => s.confirmState)
  const editFolderPath = useUiStore(s => s.editFolderPath)
  const closeModal = useUiStore(s => s.closeModal)
  const openModal = useUiStore(s => s.openModal)
  const data = useLibraryStore(s => s.data)
  const loadData = useLibraryStore(s => s.load)
  const imageData = useImageLibraryStore(s => s.data)

  // settingsStore 是同步从 localStorage 加载的（模块加载时就跑完了 load()），
  // 不需要 subscribe/等待，直接在初始化函数里取当前值即可。
  const [libraryMode, setLibraryMode] = useState<'video' | 'image'>(
    () => useSettingsStore.getState().defaultLibraryMode,
  )

  // 冷启动骨架屏：loadData/loadImageData 是走 IPC 读磁盘文件的，哪怕正常情况
  // 下很快，也不是 0 耗时——之前这段时间界面是纯白的，现在显示骨架屏占位。
  // Promise.resolve(...) 包一层是因为不确定这两个 action 是不是一定返回
  // promise（有的 store 实现可能是同步的），统一按"可能是异步"处理最安全。
  // Mount each library on first visit, then keep its scroll position and filters.
  const [bothVisited, setBothVisited] = useState(false)
  const [preview, setPreview] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)

  useEffect(() => {
    Promise.all([loadData(), useImageLibraryStore.getState().load()])
      .finally(() => setInitialLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 自定义背景图：folder 模式每次启动随机挑一张，挑完这次启动期间就不再变
  // （亮度/模糊/透明度这些参数不受影响，本来就是单独存的，跟选中哪张图无关）
  const [resolvedBgPath, setResolvedBgPath] = useState<string | null>(null)
  const [loadedBgPath, setLoadedBgPath] = useState<string | null>(null)
  useEffect(() => {
    if (!customBg?.enabled || !customBg.path) { setResolvedBgPath(null); return }
    if (customBg.mode === 'single') {
      setResolvedBgPath(customBg.path)
    } else {
      let cancelled = false
      setResolvedBgPath(null)
      window.api.listImagesInFolder(customBg.path).then(files => {
        if (!cancelled && files.length) setResolvedBgPath(files[Math.floor(Math.random() * files.length)])
      }).catch(() => {})
      return () => { cancelled = true }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customBg?.enabled, customBg?.mode, customBg?.path])

  useEffect(() => {
    const apply = useSettingsStore.getState().setWallpaperColor
    apply(null)
    if (!customBg?.enabled || !customBg.followWallpaper || !resolvedBgPath) return
    let cancelled = false
    window.api.wallpaperAccent(resolvedBgPath).then(color => {
      if (!cancelled) apply(color)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [customBg?.enabled, customBg?.followWallpaper, resolvedBgPath])

  // Match the kiroq://cover protocol: only a decoded, currently displayed local file is revealable.
  const canPreview = !!(customBg?.enabled && resolvedBgPath && loadedBgPath === resolvedBgPath)
  const previewOpen = preview && canPreview
  const canReveal = !!(canPreview && resolvedBgPath && /^[A-Za-z]:[\\/]/.test(resolvedBgPath))
  useEffect(() => { if (!canPreview) setPreview(false) }, [canPreview])
  const showOriginalWallpaper = previewOpen && customBg?.showOriginalInPreview === true
  const onWallpaperMenu = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!previewOpen || !canReveal || !resolvedBgPath) return
    const action = await window.api.showContextMenu([{ id: 'reveal-wallpaper', label: '打开本地位置' }])
    if (action === 'reveal-wallpaper') await window.api.openFolder(resolvedBgPath)
  }

  // 当前库模式对应的根目录
  const currentRoot = libraryMode === 'video' ? data.root : imageData.root

  // 有根目录但导航栈没对上当前库的根 → 重置到该库首页
  // （覆盖：首次加载、切库、以及图片库刚设置完根目录这几种情况）
  useEffect(() => {
    if (!currentRoot) return
    const stack = useNavigationStore.getState().stack
    if (stack.length === 0 || np(stack[0].path) !== np(currentRoot)) {
      reset({ path: np(currentRoot), name: '首页' })
    }
  }, [libraryMode, currentRoot, reset])

  const handlePickRoot = useCallback(async () => {
    const path = await window.api.pickFolder()
    if (!path) return
    if (libraryMode === 'video') {
      const newData = await (window.api as any).setRoot(path)
      if (newData?.root) useLibraryStore.setState({ data: newData })
    } else {
      await useImageLibraryStore.getState().setRoot(path)
    }
    reset({ path: np(path), name: '首页' })
  }, [reset, libraryMode])

  const handleSwitchLibraryMode = useCallback((mode: 'video' | 'image') => {
    if (mode !== libraryMode) {
      setBothVisited(true)
    }
    setLibraryMode(mode)
    // 具体的 reset 交给上面那个 useEffect（依赖 currentRoot 变化）处理，
    // 这里不用重复判断，避免和 effect 打架。
  }, [libraryMode])

  // 判断是否在根目录：统一归一化后比较
  const isRoot = !current || np(current.path) === np(currentRoot)

  // 搜索只作用于当前列表，不把首页关键词带入目录或另一个库。
  const searchScope = current ? np(current.path) : null
  useLayoutEffect(() => {
    useUiStore.setState({ searchQuery: '', filterQuery: '' })
  }, [libraryMode, searchScope, currentRoot])

  const editMeta = editFolderPath ? data.folderMeta[editFolderPath] || null : null

  if (initialLoading) {
    return <SkeletonScreen />
  }

  return (
    <div className="h-full flex flex-col relative">
      {customBg?.enabled && resolvedBgPath && (
        <>
          <img key={resolvedBgPath} alt="" draggable={false}
            className="fixed inset-0 pointer-events-none w-full h-full object-cover object-center"
            src={'kiroq://cover/' + encodeURIComponent(resolvedBgPath)}
            onLoad={() => setLoadedBgPath(resolvedBgPath)} onError={() => setLoadedBgPath(null)}
            style={{ zIndex: 0, filter: showOriginalWallpaper ? 'none' : `brightness(${customBg.brightness}) blur(${customBg.blur}px)` }}
          />
          {!showOriginalWallpaper && (
            <div
              className="fixed inset-0 pointer-events-none"
              style={{ zIndex: 0, backgroundColor: customBg.baseColor, opacity: 1 - customBg.opacity }}
            />
          )}
        </>
      )}
      {previewOpen && (
        <button autoFocus className="kq-preview" aria-label="返回媒体库"
          onClick={() => setPreview(false)} onContextMenu={onWallpaperMenu}
          onKeyDown={e => { if (e.key === 'Escape') setPreview(false) }}>
          <span>点击或按 Esc 返回{canReveal ? ' · 右键可打开本地位置' : ''}</span>
        </button>
      )}
      {/* Hide the entire composited layer immediately; keep grid bounds, state and scroll intact. */}
      <div className="relative flex flex-col h-full" aria-hidden={previewOpen || undefined}
        ref={node => { node?.toggleAttribute('inert', previewOpen) }}
        style={{ zIndex: 1, visibility: previewOpen ? 'hidden' : 'visible', opacity: previewOpen ? 0 : 1 }}>
      <NavBar
        onPreview={canPreview ? () => setPreview(true) : undefined}
        onPickRoot={handlePickRoot}
        onOpenSettings={() => openModal('settings')}
        libraryMode={libraryMode}
        onSwitchLibraryMode={handleSwitchLibraryMode}
      />

      <div className="flex-1 flex flex-col overflow-hidden relative">
        {/* 首页：视频库/图片库常驻挂载，只切 CSS 显隐，完全不进 PageTransition
           那套 AnimatePresence，进/退详情页都不会连累它重新挂载 */}
        <div style={{ display: isRoot && libraryMode === 'video' ? 'contents' : 'none' }}>
          {(bothVisited || libraryMode === 'video') && <LibraryPage />}
        </div>
        <div style={{ display: isRoot && libraryMode === 'image' ? 'contents' : 'none' }}>
          {(bothVisited || libraryMode === 'image') && <ImageLibraryPage />}
        </div>

        {/* 详情页：单独走滑入滑出转场，只在“有没有详情页”这件事上触发动画 */}
        <PageTransition show={!isRoot} page={{ type: 'detail', videoId: current?.path }}>
          <Suspense fallback={<SkeletonScreen />}>
          {libraryMode === 'video' ? (
            !isRoot && <DetailPage key={current!.path} folderPath={current!.path} />
          ) : (
            !isRoot && <ImageDetailPage key={current!.path} folderPath={current!.path} />
          )}
          </Suspense>
        </PageTransition>
      </div>

      <Suspense fallback={null}>
      {activeModal === 'settings' && <SettingsDialog open bgPreviewPath={resolvedBgPath} onClose={closeModal} />}
      {activeModal === 'edit' && <EditDialog open folderPath={editFolderPath} meta={editMeta}
        onSave={(partial) => { if (editFolderPath) useLibraryStore.getState().updateMeta(editFolderPath, partial) }}
        onClose={closeModal} />}
      </Suspense>
      <ConfirmDialog open={activeModal === 'confirm'} title={confirmState?.title || '确认'}
        message={confirmState?.message || ''} variant={confirmState?.variant}
        onConfirm={() => useUiStore.getState().confirmModal()}
        onCancel={closeModal} />
      </div>
    </div>
  )
}

import { create } from 'zustand'

type ModalType = 'settings' | 'edit' | 'confirm' | 'bangumi' | null

interface ConfirmState {
  title: string
  message: string
  variant?: 'recycle'
  onConfirm: () => void
  onCancel?: () => void
}

interface UiState {
  searchQuery: string
  filterQuery: string
  activeModal: ModalType
  confirmState: ConfirmState | null
  editFolderPath: string | null

  setSearchQuery: (q: string) => void
  setFilterQuery: (q: string) => void
  openModal: (modal: ModalType) => void
  closeModal: () => void
  confirmModal: () => void
  showConfirm: (state: ConfirmState) => void
  setEditFolderPath: (path: string | null) => void
}

export const useUiStore = create<UiState>((set, get) => ({
  searchQuery: '',
  filterQuery: '',
  activeModal: null,
  confirmState: null,
  editFolderPath: null,

  setSearchQuery: (q) => set({ searchQuery: q }),
  setFilterQuery: (q) => set({ filterQuery: q }),
  openModal: (modal) => {
    const previous = get().confirmState
    set({ activeModal: modal, confirmState: null })
    previous?.onCancel?.()
  },
  closeModal: () => {
    const previous = get().confirmState
    set({ activeModal: null, confirmState: null })
    previous?.onCancel?.()
  },
  confirmModal: () => {
    const previous = get().confirmState
    if (get().activeModal !== 'confirm' || !previous) return
    set({ activeModal: null, confirmState: null })
    previous.onConfirm()
  },
  showConfirm: (state) => {
    const previous = get().confirmState
    set({ activeModal: 'confirm', confirmState: state })
    previous?.onCancel?.()
  },
  setEditFolderPath: (path) => set({ editFolderPath: path }),
}))

/** Shared confirmation for both libraries; safe defaults and one prompt per action. */
export function confirmRecyclePaths(paths: string[]): Promise<boolean> {
  if (paths.length === 0) return Promise.resolve(false)
  const path = paths[0]
  const name = paths.length === 1
    ? path.split(/[\\/]+/).filter(Boolean).pop() || path
    : '已选 ' + paths.length + ' 项'
  return new Promise<boolean>((resolve) => {
    useUiStore.getState().showConfirm({
      variant: 'recycle',
      title: '移入回收站？',
      message: name,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    })
  })
}

/** The operating-system request is sent only after explicit confirmation. */
export async function recycleVideoPath(filePath: string): Promise<'moved' | 'failed' | 'cancelled'> {
  if (!await confirmRecyclePaths([filePath])) return 'cancelled'
  try {
    return await window.api.deleteFile(filePath, true) ? 'moved' : 'failed'
  } catch (error) {
    console.warn('[videoLibrary] Recycle Bin request failed', error)
    return 'failed'
  }
}

/**
 * 通用确认对话框。
 * 已核对旧版 confirm_dialog()：标题 + 消息 + 确定（红色）+ 取消
 */
import { Modal } from '@/components/common/Modal'
import { Trash2 } from 'lucide-react'

interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  variant?: 'recycle'
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({ open, title, message, variant, onConfirm, onCancel }: ConfirmDialogProps) {
  if (variant === 'recycle') {
    return (
      <Modal open={open} onClose={onCancel} className="w-[420px] max-w-full">
        <div className="p-5">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl"
              style={{ backgroundColor: 'var(--kq-bg-nav)', color: 'var(--kq-text-muted)' }}>
              <Trash2 size={19} aria-hidden="true" />
            </div>
            <h3 className="text-base font-semibold" style={{ color: 'var(--kq-text-primary)' }}>{title}</h3>
          </div>
          <div className="mt-4 rounded-lg border px-3 py-2.5" style={{ borderColor: 'var(--kq-border)', backgroundColor: 'var(--kq-bg-nav)' }}>
            <p className="max-h-20 overflow-y-auto break-all text-sm font-medium leading-relaxed"
              style={{ color: 'var(--kq-text-primary)' }} title={message}>{message}</p>
          </div>
          <p className="mt-2 text-xs" style={{ color: 'var(--kq-text-muted)' }}>可从系统回收站还原。</p>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" autoFocus onClick={onCancel}
              className="rounded-md border px-3.5 py-2 text-sm hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}>取消</button>
            <button type="button" onClick={onConfirm}
              className="rounded-md px-3.5 py-2 text-sm font-medium text-white hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{ backgroundColor: '#a8443e' }}>移入回收站</button>
          </div>
        </div>
      </Modal>
    )
  }
  return (
    <Modal open={open} onClose={onCancel} className="w-[360px]">
      <div className="p-6 space-y-4">
        <h3 className="text-base font-semibold" style={{ color: 'var(--kq-text-primary)' }}>
          {title}
        </h3>
        <p className="text-sm leading-relaxed" style={{ color: 'var(--kq-text-muted)' }}>
          {message}
        </p>
        <div className="flex justify-end gap-3 pt-2">
          <button
            onClick={onCancel}
            className="px-4 py-2 text-sm rounded-md border transition-colors hover:opacity-80"
            style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            className="px-4 py-2 text-sm rounded-md text-white transition-colors hover:opacity-90"
            style={{ backgroundColor: '#aa3a3a' }}
          >
            确定
          </button>
        </div>
      </div>
    </Modal>
  )
}

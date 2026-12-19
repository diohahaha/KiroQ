import type { ImageResourceKind } from '../../shared/types'

export const MAX_ARCHIVE_SIZE = 300 * 1024 * 1024
export const ABSOLUTE_MAX_SIZE = 3 * 1024 * 1024 * 1024

export interface ImageCoverRequest {
  id: number
  source: string
  kind: ImageResourceKind
  temporary: string
  force: boolean
}
export interface ImageCoverResult {
  status: 'ok' | 'none' | 'skip' | 'retry'
  warnings: string[]
}

import type { UserRole } from '@/types/contract'
import type { Store } from './mockStorage'
import { resolveApiMode, type ApiMode } from './api'
import { createHttpReviewApi, type ReviewOptions } from './httpReviewApi'

export type * from './reviewApi.types'
export { ReviewError } from './httpReviewApi'

// Demo-only actions and unpublished mock results stay outside the D7 interface.
export function createReviewApi(role: UserRole | (() => UserRole),
  options: ReviewOptions & { mode?: ApiMode; storage?: Store } = {}) {
  const current = typeof role === 'function' ? role : () => role
  if (resolveApiMode(options.mode) === 'http') return createHttpReviewApi(current, options)
  return {
    mode: 'mock' as const,
    async openStore() {
      const { reviewStorage } = await import('@/features/review/review.storage')
      const { reviewCatalogue } = await import('@/features/review/review.demo')
      return reviewStorage(options.storage, reviewCatalogue())
    },
  }
}

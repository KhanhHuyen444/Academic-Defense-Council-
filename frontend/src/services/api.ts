import type { UserRole } from '@/types/contract'
import { createMockApi, type MockOptions } from './mockApi'
import { ApiError } from './apiError'

export { ApiError }
export type { ApiErrorCode } from './apiError'
export type * from '@/types/api'
export type { MockOptions }
export { demoCitations } from './mockData'

// Supply useRole().role when constructing the client, or a getter for a long-lived client.
// HTTP is not installed. An explicit non-mock mode must never read demo storage.
export function createApi(role: UserRole | (() => UserRole), options: MockOptions & { mode?: 'mock' | 'http' } = {}) {
  if (options.mode !== undefined && options.mode !== 'mock') throw new ApiError('SERVICE_UNAVAILABLE')
  return createMockApi(typeof role === 'function' ? role : () => role, options)
}

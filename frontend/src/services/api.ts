import type { UserRole } from '@/types/contract'
import type { Api } from '@/types/api'
import { createHttpApi, type HttpOptions } from './httpApi'
import { createMockApi, type MockOptions } from './mockApi'
import { ApiError } from './apiError'

export { ApiError }
export type { ApiErrorCode } from './apiError'
export type * from '@/types/api'
export type { HttpOptions, MockOptions }
export { demoCitations } from './mockData'

export type ApiMode = 'mock' | 'http'

export function resolveApiMode(explicitMode?: ApiMode, envUseMock?: string): ApiMode {
  if (explicitMode === 'mock' || explicitMode === 'http') return explicitMode
  const raw =
    envUseMock ??
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_USE_MOCK as string | undefined)
      : undefined)
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'false') return 'http'
  return 'mock'
}

export function isHttpApiMode(explicitMode?: ApiMode): boolean {
  return resolveApiMode(explicitMode) === 'http'
}

export type CreateApiOptions = MockOptions & HttpOptions & { mode?: ApiMode }

// Supply useRole().role when constructing the client, or a getter for a long-lived client.
// HTTP mode never falls back to mock storage.
export function createApi(
  role: UserRole | (() => UserRole),
  options: CreateApiOptions = {},
): Api & { resetMockFixtures?: () => Promise<void> } {
  const mode = resolveApiMode(options.mode)
  const roleGetter = typeof role === 'function' ? role : () => role
  if (mode === 'http') {
    return createHttpApi(roleGetter, options)
  }
  return createMockApi(roleGetter, options)
}

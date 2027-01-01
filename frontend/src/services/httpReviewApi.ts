import type { UserRole } from '@/types/contract'
import { ApiError, isApiErrorCode, type ApiErrorCode } from './apiError'
import { normalizeApiBaseUrl, READ_TIMEOUT_MS, type HttpOptions } from './httpApi'
import type { Comparison, Mutations, ReviewRecord } from './reviewApi.types'
import * as valid from './reviewApi.validation'

export type ReviewOptions = Pick<HttpOptions, 'baseUrl' | 'fetchImpl'> & { timeoutMs?: number }
type Failure = 'backend' | 'network' | 'timeout' | 'cancelled' | 'json' | 'schema' | 'id-mismatch' | 'status'

export class ReviewError extends ApiError {
  readonly kind: Failure
  readonly commitUnknown: boolean
  constructor(kind: Failure, sentWrite: boolean, code?: ApiErrorCode) {
    super(code ?? (kind === 'network' || kind === 'timeout' ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR'))
    this.kind = kind
    this.commitUnknown = sentWrite && (kind !== 'backend' || code === 'SESSION_COMMIT_UNKNOWN')
  }
}

function backendError(data: unknown, status: number, write: boolean) {
  if (valid.shape(data, 'error') && valid.shape(data.error, 'code message') &&
      typeof data.error.message === 'string' && isApiErrorCode(data.error.code)) {
    const error = new ReviewError('backend', write, data.error.code)
    if (error.status === status) return error
  }
  return new ReviewError('schema', write)
}

export function createHttpReviewApi(role: () => UserRole, options: ReviewOptions = {}) {
  const base = normalizeApiBaseUrl(options.baseUrl ?? import.meta.env.VITE_API_BASE_URL)
    .replace(/(?:\/api)+\/*$/i, '').replace(/\/+$/, '')
  const timeout = options.timeoutMs ?? READ_TIMEOUT_MS
  const send = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  // Only retain proof of an immutable server lock. Never store scores or responses.
  const locked = new Set<string>()
  const root = '/lecturer/sessions'

  function guard(expected: UserRole) {
    const current = role()
    if (current !== 'LECTURER') locked.clear()
    if (!current) throw new ApiError('INVALID_USER')
    if (current !== expected) throw new ApiError('NOT_AUTHORIZED')
  }

  async function request<T>(actor: UserRole, path: string, signal: AbortSignal | undefined,
    accept: (data: unknown) => data is T, id?: string, method = 'GET', body?: string): Promise<T> {
    if (signal?.aborted) throw new ReviewError('cancelled', false)
    const write = method !== 'GET'
    const controller = new AbortController()
    let stop: (kind: 'cancelled' | 'timeout') => void
    const interrupted = new Promise<never>((_, reject) => {
      stop = kind => {
        reject(new ReviewError(kind, write))
        controller.abort()
      }
    })
    const cancel = () => stop('cancelled')
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => stop('timeout'), timeout)
    async function run() {
      const response = await send(base + '/api' + path, {
        method, signal: controller.signal, cache: 'no-store', redirect: 'error',
        headers: {
          Accept: 'application/json', 'x-demo-role': actor,
          ...(write ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(write ? { body } : {}),
      })
      let data: unknown
      try { data = await response.json() }
      catch (e) { throw new ReviewError(e instanceof SyntaxError ? 'json' : 'network', write) }
      if (!response.ok) throw backendError(data, response.status, write)
      if (response.status !== 200) throw new ReviewError('status', write)
      if (id && data && typeof data === 'object' && 'session_id' in data && valid.uuid(data.session_id)
        && data.session_id.toLowerCase() !== id.toLowerCase()) throw new ReviewError('id-mismatch', write)
      if (!accept(data)) throw new ReviewError('schema', write)
      if (role() !== actor) throw new ReviewError('cancelled', write)
      return data
    }
    try {
      return await Promise.race([run(), interrupted])
    } catch (e) {
      if (e instanceof ReviewError) throw e
      throw new ReviewError('network', write)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }

  function checkId(actor: UserRole, id: string) {
    guard(actor)
    if (!valid.uuid(id)) throw new ApiError('INVALID_SESSION_ID')
    return id.toLowerCase()
  }
  function observe(r: ReviewRecord) {
    if (r.independent_locked) locked.add(r.session_id.toLowerCase())
    else locked.delete(r.session_id.toLowerCase())
  }

  async function mutate(action: keyof Mutations, id: string, input: Mutations[keyof Mutations],
    signal?: AbortSignal, snapshot?: Comparison) {
    const key = checkId('LECTURER', id)
    const body = valid.encode(action, key, input)
    const revision = input.revision
    if (snapshot && 'final' in input) {
      if (!valid.comparison(snapshot, key) || snapshot.revision !== revision) throw new ApiError('REVIEW_CONFLICT')
      if (!valid.justified(input.final, snapshot.ai_pre_hitl)) throw new ApiError('OVERRIDE_REASON_REQUIRED')
    }
    const status = 'action' in input && input.action === 'REQUEST_REVIEW' ? 'NEEDS_REVIEW' : 'PENDING'
    const updated = await request('LECTURER', root + '/' + key + '/' + action, signal,
      (v): v is ReviewRecord => valid.record(v, key) && v.revision === revision + 1 &&
        (action === 'approve' ? v.review_status === 'APPROVED' : v.review_status !== 'APPROVED') &&
        (action !== 'lock' || v.independent_locked) && (action !== 'review' || v.review_status === status),
      key, action === 'draft' ? 'PUT' : 'POST', body)
    observe(updated)
    return updated
  }

  return {
    mode: 'http' as const,
    async listSessions(signal?: AbortSignal) {
      guard('LECTURER')
      return request('LECTURER', root, signal, valid.list)
    },
    async getSession(id: string, signal?: AbortSignal) {
      const key = checkId('LECTURER', id)
      const detail = await request('LECTURER', root + '/' + key, signal, v => valid.detail(v, key), key)
      observe(detail.review)
      return detail
    },
    saveDraft: (id: string, body: Mutations['draft'], signal?: AbortSignal) => mutate('draft', id, body, signal),
    lock: (id: string, body: Mutations['lock'], signal?: AbortSignal) => mutate('lock', id, body, signal),
    async getComparison(id: string, signal?: AbortSignal) {
      const key = checkId('LECTURER', id)
      if (!locked.has(key)) throw new ApiError('INDEPENDENT_NOT_LOCKED')
      return request('LECTURER', root + '/' + key + '/comparison', signal, v => valid.comparison(v, key), key)
    },
    review: (id: string, body: Mutations['review'], signal?: AbortSignal) => mutate('review', id, body, signal),
    approve: (id: string, body: Mutations['approve'], signal?: AbortSignal, snapshot?: Comparison) =>
      mutate('approve', id, body, signal, snapshot),
    async getResult(id: string, signal?: AbortSignal) {
      const key = checkId('STUDENT', id)
      return request('STUDENT', '/sessions/' + key + '/result', signal, v => valid.result(v, key), key)
    },
  }
}

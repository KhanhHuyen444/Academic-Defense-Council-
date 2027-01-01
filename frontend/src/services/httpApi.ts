import type {
  AgentRole,
  DefenseTurn,
  DomainContext,
  EvidenceChunk,
  ExperimentCondition,
  QuestionStrategy,
  UserRole,
} from '@/types/contract'
import type {
  Api,
  AnsweredTurn,
  DocumentInfo,
  DocumentStatus,
  PendingTurn,
  SessionListItem,
  SessionStatus,
  SessionSummary,
  Transcript,
  TurnResult,
  UploadDocument,
} from '@/types/api'
import { ApiError, CreationError, isApiErrorCode, type ApiErrorCode } from './apiError'
import { validateUpload } from './validateUpload'
import { sameId, validHistory } from './defenseRecovery'
import { shape, time as utcTimestamp, transcript, uuid } from './reviewApi.validation'

export const DEFAULT_API_BASE_URL = 'http://localhost:4000'
export const UPLOAD_TIMEOUT_MS = 60_000
export const READ_TIMEOUT_MS = 15_000
export const DEFENSE_TURN_TIMEOUT_MS = 130_000
export const END_SESSION_TIMEOUT_MS = 30_000

const DOC_STATUSES: readonly DocumentStatus[] = ['UPLOADED', 'PROCESSING', 'READY', 'FAILED']
const SESSION_STATUSES: readonly SessionStatus[] = ['ACTIVE', 'COMPLETED', 'FAILED_SYSTEM']
const CONDITIONS: readonly ExperimentCondition[] = ['A', 'B', 'C']
const AGENTS: readonly AgentRole[] = ['RESEARCH_AGENT', 'METHOD_AGENT', 'CRITICAL_REVIEWER']
const STRATEGIES: readonly QuestionStrategy[] = ['OPENING', 'CLARIFY', 'PROBE', 'MOVE_ON']

type Creation = 'upload' | 'create'
const rejections: Record<Creation, ApiErrorCode[]> = {
  upload: ['INVALID_UUID','FILE_REQUIRED','TITLE_REQUIRED','INVALID_TITLE','INVALID_FILE_NAME','UNEXPECTED_FIELD',
    'TOO_MANY_FILES','INVALID_MULTIPART','INVALID_USER','NOT_AUTHORIZED','DOCUMENT_NOT_FOUND','DOCUMENT_EXISTS',
    'FILE_TOO_LARGE','UNSUPPORTED_MEDIA_TYPE','INVALID_PDF'],
  create: ['INVALID_THESIS_ID','INVALID_JSON','INVALID_REQUEST','UNEXPECTED_FIELD','INVALID_USER','NOT_AUTHORIZED',
    'DOCUMENT_NOT_FOUND','DOCUMENT_NOT_READY','REQUEST_TOO_LARGE','UNSUPPORTED_CONTENT_TYPE',
    'QUESTION_PROVIDER_ERROR','QUESTION_PROVIDER_UNAVAILABLE','QUESTION_PROVIDER_TIMEOUT'],
}

function creationFailure(operation: Creation, status: number, data: unknown) {
  if (shape(data, 'error') && shape(data.error, 'code message') && typeof data.error.message === 'string' &&
    isApiErrorCode(data.error.code) && rejections[operation].includes(data.error.code)) {
    const error = new ApiError(data.error.code, operation === 'upload')
    if (error.status === status) return error
  }
  return new CreationError(operation)
}

export interface HttpOptions {
  onCreationStart?: (operation: Creation) => void
  baseUrl?: string
  fetchImpl?: typeof fetch
  timeouts?: Partial<{
    uploadMs: number
    readMs: number
    defenseMs: number
    endMs: number
  }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const isUuid = uuid

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new ApiError('INTERNAL_ERROR')
}

export function normalizeApiBaseUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return DEFAULT_API_BASE_URL
  return trimmed.replace(/\/api$/i, '')
}

function validateDomainContext(value: unknown): DomainContext {
  requireValid(isRecord(value))
  requireValid(
    isUuid(value.thesis_id) &&
      typeof value.field === 'string' &&
      typeof value.topic === 'string' &&
      Array.isArray(value.technologies) &&
      value.technologies.every(item => typeof item === 'string') &&
      typeof value.methodology === 'string' &&
      Array.isArray(value.key_objectives) &&
      value.key_objectives.every(item => typeof item === 'string') &&
      typeof value.summary === 'string',
  )
  return {
    thesis_id: value.thesis_id,
    field: value.field,
    topic: value.topic,
    technologies: [...value.technologies],
    methodology: value.methodology,
    key_objectives: [...value.key_objectives],
    summary: value.summary,
  }
}

function validateEvidenceChunk(value: unknown): EvidenceChunk {
  requireValid(isRecord(value))
  requireValid(
    isUuid(value.chunk_id) &&
      typeof value.page_number === 'number' &&
      Number.isSafeInteger(value.page_number) &&
      value.page_number > 0 &&
      typeof value.snippet === 'string',
  )
  const chunk: EvidenceChunk = {
    chunk_id: value.chunk_id,
    page_number: value.page_number,
    snippet: value.snippet,
  }
  if (value.score !== undefined) {
    requireValid(typeof value.score === 'number' && Number.isFinite(value.score))
    chunk.score = value.score
  }
  return chunk
}

function validateTurn(value: unknown): DefenseTurn {
  requireValid(isRecord(value))
  requireValid(
    isUuid(value.turn_id) &&
      typeof value.turn_index === 'number' &&
      Number.isSafeInteger(value.turn_index) &&
      value.turn_index > 0 &&
      typeof value.agent_role === 'string' &&
      (AGENTS as readonly string[]).includes(value.agent_role) &&
      typeof value.strategy === 'string' &&
      (STRATEGIES as readonly string[]).includes(value.strategy) &&
      typeof value.raw_ai_question === 'string' &&
      Array.isArray(value.evidence_chunks) &&
      isIsoDate(value.created_at),
  )
  const turn: DefenseTurn = {
    turn_id: value.turn_id,
    turn_index: value.turn_index,
    agent_role: value.agent_role as AgentRole,
    strategy: value.strategy as QuestionStrategy,
    raw_ai_question: value.raw_ai_question,
    evidence_chunks: value.evidence_chunks.map(validateEvidenceChunk),
    created_at: value.created_at,
  }
  if (value.student_answer !== undefined) {
    requireValid(
      typeof value.student_answer === 'string' &&
        (value.input_mode === 'CHAT' || value.input_mode === 'VOICE'),
    )
    turn.student_answer = value.student_answer
    turn.input_mode = value.input_mode
  }
  return turn
}

function validateSessionSummary(value: unknown): SessionSummary {
  requireValid(isRecord(value))
  requireValid(
    isUuid(value.session_id) &&
      isUuid(value.thesis_id) &&
      typeof value.condition === 'string' &&
      (CONDITIONS as readonly string[]).includes(value.condition) &&
      typeof value.status === 'string' &&
      (SESSION_STATUSES as readonly string[]).includes(value.status) &&
      isIsoDate(value.started_at) &&
      (value.ended_at === null || isIsoDate(value.ended_at)),
  )
  return {
    session_id: value.session_id,
    thesis_id: value.thesis_id,
    condition: value.condition as ExperimentCondition,
    status: value.status as SessionStatus,
    started_at: value.started_at,
    ended_at: value.ended_at,
  }
}

function mapHttpStatusToError(status: number, fallback: ApiErrorCode = 'INTERNAL_ERROR'): ApiErrorCode {
  switch (status) {
    case 400:
      return 'INVALID_REQUEST'
    case 401:
      return 'INVALID_USER'
    case 403:
      return 'NOT_AUTHORIZED'
    case 404:
      return fallback === 'DOCUMENT_NOT_FOUND' ? 'DOCUMENT_NOT_FOUND' : 'SESSION_NOT_FOUND'
    case 413:
      return fallback === 'FILE_TOO_LARGE' ? 'FILE_TOO_LARGE' : 'REQUEST_TOO_LARGE'
    case 415:
      return fallback === 'UNSUPPORTED_MEDIA_TYPE' ? 'UNSUPPORTED_MEDIA_TYPE' : 'UNSUPPORTED_CONTENT_TYPE'
    case 422:
      return 'INVALID_PDF'
    case 502:
      return 'QUESTION_PROVIDER_ERROR'
    case 503:
      return 'SERVICE_UNAVAILABLE'
    case 504:
      return 'QUESTION_PROVIDER_TIMEOUT'
    default:
      return 'INTERNAL_ERROR'
  }
}

export function createHttpApi(role: () => UserRole, options: HttpOptions = {}): Api {
  const envBase =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_API_BASE_URL as string | undefined)
      : undefined
  const baseUrl = normalizeApiBaseUrl(options.baseUrl ?? envBase)
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
  const timeouts = {
    uploadMs: options.timeouts?.uploadMs ?? UPLOAD_TIMEOUT_MS,
    readMs: options.timeouts?.readMs ?? READ_TIMEOUT_MS,
    defenseMs: options.timeouts?.defenseMs ?? DEFENSE_TURN_TIMEOUT_MS,
    endMs: options.timeouts?.endMs ?? END_SESSION_TIMEOUT_MS,
  }

  function currentStudentRole(): UserRole {
    const current = role()
    if (!current) throw new ApiError('INVALID_USER')
    if (current !== 'STUDENT') throw new ApiError('NOT_AUTHORIZED')
    return current
  }

  async function requestJson(
    path: string,
    init: {
      method: 'GET' | 'POST'
      body?: BodyInit
      headers?: Record<string, string>
      timeoutMs: number
      timeoutCode: ApiErrorCode
      notFoundCode?: ApiErrorCode
      form?: boolean
      signal?: AbortSignal
      defense?: boolean
      creation?: Creation
    },
  ): Promise<unknown> {
    const actorRole = currentStudentRole()
    const controller = new AbortController()
    if (init.signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    let stop: (cancelled: boolean) => void
    const interrupted = new Promise<never>((_, reject) => {
      stop = cancelled => {
        reject(init.creation ? new CreationError(init.creation, !cancelled)
          : cancelled ? new DOMException('Cancelled', 'AbortError')
          : new ApiError(init.defense ? 'SESSION_COMMIT_UNKNOWN' : init.timeoutCode))
        controller.abort()
      }
    })
    const cancel = () => stop(true)
    init.signal?.addEventListener('abort', cancel, { once: true })
    const bounded = !!init.creation || init.defense || !!init.signal
    const timer = globalThis.setTimeout(() => bounded ? stop(false) : controller.abort(), init.timeoutMs)

    async function send() {
      if (init.creation) options.onCreationStart?.(init.creation)
      const response = await fetchFn(`${baseUrl}/api${path}`, {
        method: init.method,
        body: init.body,
        ...(bounded ? { cache: 'no-store', redirect: 'error' } as const : {}),
        headers: {
          ...(bounded ? { Accept: 'application/json' } : {}),
          'x-demo-role': actorRole,
          ...init.headers,
        },
        signal: controller.signal,
      })

      let parsed: unknown
      try {
        parsed = await response.json()
      } catch {
        if (init.creation) throw new CreationError(init.creation)
        if (init.defense) throw new ApiError('SESSION_COMMIT_UNKNOWN')
        if (!response.ok) {
          throw new ApiError(mapHttpStatusToError(response.status, init.notFoundCode), init.form)
        }
        throw new ApiError('INTERNAL_ERROR')
      }

      if (init.creation) {
        if (!response.ok || response.status !== 201) throw creationFailure(init.creation, response.status, parsed)
        return parsed
      }
      if (init.defense && (!response.ok || response.status !== 200)) {
        // Only a contract rejection with a consistent status proves that the write failed.
        if (shape(parsed, 'error') && shape(parsed.error, 'code message') &&
          typeof parsed.error.message === 'string' && isApiErrorCode(parsed.error.code)) {
          const rejected = new ApiError(parsed.error.code)
          if (rejected.status === response.status && [
            'INVALID_SESSION_ID','INVALID_TURN_ID','INVALID_ANSWER','INVALID_INPUT_MODE','INVALID_JSON',
            'INVALID_REQUEST','UNEXPECTED_FIELD','INVALID_USER','NOT_AUTHORIZED','SESSION_NOT_FOUND',
            'TURN_NOT_FOUND','SESSION_COMPLETED','SESSION_FAILED_SYSTEM','TURN_ALREADY_ANSWERED',
            'TURN_CONFLICT','REQUEST_TOO_LARGE','UNSUPPORTED_CONTENT_TYPE','QUESTION_PROVIDER_ERROR',
            'QUESTION_PROVIDER_UNAVAILABLE','QUESTION_PROVIDER_TIMEOUT',
          ].includes(parsed.error.code)) throw rejected
        }
        throw new ApiError('SESSION_COMMIT_UNKNOWN')
      }
      if (!response.ok) {
        const code = isRecord(parsed) && isRecord(parsed.error) ? parsed.error.code : undefined
        if (isApiErrorCode(code)) {
          throw new ApiError(code, init.form)
        }
        throw new ApiError(mapHttpStatusToError(response.status, init.notFoundCode), init.form)
      }

      if (bounded && response.status !== 200) throw new ApiError('INTERNAL_ERROR')
      return parsed
    }
    try {
      return bounded ? await Promise.race([send(), interrupted]) : await send()
    } catch (error) {
      if (init.creation && !(error instanceof ApiError)) throw new CreationError(init.creation)
      if (init.signal?.aborted && !init.creation) throw new DOMException('Cancelled', 'AbortError')
      if (error instanceof ApiError) throw error
      if (init.defense) throw new ApiError('SESSION_COMMIT_UNKNOWN')
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new ApiError(init.timeoutCode)
      }
      throw new ApiError('SERVICE_UNAVAILABLE')
    } finally {
      globalThis.clearTimeout(timer)
      init.signal?.removeEventListener('abort', cancel)
    }
  }

  async function defensePost<T>(id: string, action: 'turns' | 'end', body: object,
    signal: AbortSignal | undefined, decode: (data: unknown) => T): Promise<T> {
    const data = await requestJson(`/sessions/${encodeURIComponent(id)}/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      timeoutMs: action === 'turns' ? timeouts.defenseMs : timeouts.endMs,
      timeoutCode: 'SESSION_COMMIT_UNKNOWN', signal, defense: true,
    })
    try { return decode(data) }
    catch { throw new ApiError('SESSION_COMMIT_UNKNOWN') }
  }

  return {
    async uploadDocument(body, progress, signal) {
      if (!(body?.file instanceof File)) throw new ApiError('FILE_REQUIRED')
      if (typeof body.title !== 'string' || !body.title.trim()) throw new ApiError('TITLE_REQUIRED')
      const { file, title } = body
      await validateUpload(file, title)
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')

      const form = new FormData()
      form.append('file', file)
      form.append('title', title)

      progress?.(15)
      const data = await requestJson('/documents/upload', {
        creation: 'upload', signal,
        method: 'POST',
        body: form,
        timeoutMs: timeouts.uploadMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
        notFoundCode: 'DOCUMENT_NOT_FOUND',
        form: true,
      })

      if (!shape(data, 'thesis_id status') || !uuid(data.thesis_id) || data.status !== 'UPLOADED')
        throw new CreationError('upload')

      try {
        progress?.(100)
      } catch {
        // Upload already succeeded on the server.
      }

      const result: UploadDocument = {
        thesis_id: data.thesis_id,
        status: data.status,
      }
      return result
    },

    async getDocumentStatus(thesisId, signal) {
      if (!isUuid(thesisId)) throw new ApiError('INVALID_UUID')
      const data = await requestJson(`/documents/${encodeURIComponent(thesisId)}/status`, {
        method: 'GET',
        timeoutMs: timeouts.readMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
        notFoundCode: 'DOCUMENT_NOT_FOUND',
        signal,
      })

      requireValid(
        isRecord(data) &&
          isUuid(data.thesis_id) && sameId(data.thesis_id, thesisId) &&
          typeof data.status === 'string' &&
          (DOC_STATUSES as readonly string[]).includes(data.status) &&
          (data.total_pages === null ||
            (typeof data.total_pages === 'number' &&
              Number.isSafeInteger(data.total_pages) &&
              data.total_pages > 0)),
      )

      const domain_context =
        data.domain_context === null ? null : validateDomainContext(data.domain_context)
      requireValid(!domain_context || sameId(domain_context.thesis_id, data.thesis_id))

      const info: DocumentInfo = {
        thesis_id: data.thesis_id,
        status: data.status as DocumentStatus,
        total_pages: data.total_pages,
        domain_context,
      }
      return info
    },

    async createSession(body, signal) {
      if (!isRecord(body) || !uuid(body.thesis_id)) throw new ApiError('INVALID_THESIS_ID')
      const thesisId = body.thesis_id
      const data = await requestJson('/sessions', {
        creation: 'create', signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thesis_id: body.thesis_id }),
        timeoutMs: timeouts.defenseMs,
        timeoutCode: 'QUESTION_PROVIDER_TIMEOUT',
        notFoundCode: 'DOCUMENT_NOT_FOUND',
      })

      if (!shape(data, 'session_id thesis_id condition status started_at ended_at current_turn') ||
        !uuid(data.session_id) || !uuid(data.thesis_id) || !sameId(data.thesis_id, thesisId) ||
        data.status !== 'ACTIVE' || data.ended_at !== null || !utcTimestamp(data.started_at) ||
        !isRecord(data.current_turn) || data.current_turn.strategy !== 'OPENING' ||
        'student_answer' in data.current_turn || 'input_mode' in data.current_turn || !transcript([data.current_turn]))
        throw new CreationError('create')
      try {
        return { ...validateSessionSummary(data), current_turn: validateTurn(data.current_turn) as PendingTurn }
      } catch {
        throw new CreationError('create')
      }
    },

    async submitTurn(sessionId, body, signal) {
      if (!uuid(sessionId)) throw new ApiError('INVALID_SESSION_ID')
      if (!isRecord(body) || !uuid(body.turn_id)) throw new ApiError('INVALID_TURN_ID')
      if (body.input_mode !== 'CHAT' && body.input_mode !== 'VOICE') {
        throw new ApiError('INVALID_INPUT_MODE')
      }

      const { turn_id, student_answer, input_mode } = body
      return defensePost<TurnResult>(sessionId, 'turns', { turn_id, student_answer, input_mode }, signal, data => {
        requireValid(shape(data, 'session_id status answered_turn next_turn') &&
          typeof data.session_id === 'string' && sameId(data.session_id, sessionId) &&
          (data.status === 'ACTIVE' || data.status === 'COMPLETED' || data.status === 'FAILED_SYSTEM'))
        const answered = validateTurn(data.answered_turn)
        requireValid(sameId(answered.turn_id, turn_id) && answered.student_answer !== undefined &&
          answered.student_answer === student_answer && answered.input_mode === input_mode)
        const next = data.next_turn === null ? null : validateTurn(data.next_turn)
        requireValid((data.status === 'ACTIVE') === !!next)
        if (next) requireValid(uuid(next.turn_id) && !sameId(next.turn_id, turn_id) &&
          next.turn_index === answered.turn_index + 1 && next.student_answer === undefined &&
          isRecord(data.next_turn) && !('input_mode' in data.next_turn))
        return { session_id: data.session_id, status: data.status,
          answered_turn: answered as AnsweredTurn, next_turn: next as PendingTurn | null }
      })
    },

    async getSession(sessionId, signal) {
      if (!isUuid(sessionId)) throw new ApiError('INVALID_SESSION_ID')
      const data = await requestJson(`/sessions/${encodeURIComponent(sessionId)}`, {
        signal,
        method: 'GET',
        timeoutMs: timeouts.readMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
      })

      const summary = validateSessionSummary(data)
      requireValid(
        isRecord(data) &&
          (data.current_turn_id === null || isUuid(data.current_turn_id)) &&
          Array.isArray(data.turns) && data.turns.every(turn => isRecord(turn) &&
            ('student_answer' in turn) === ('input_mode' in turn)),
      )

      const transcript: Transcript = {
        ...summary,
        current_turn_id: data.current_turn_id,
        turns: data.turns.map(validateTurn),
      }
      requireValid(validHistory(transcript, sessionId))
      return transcript
    },

    async endSession(sessionId, body = {}, signal) {
      if (!uuid(sessionId)) throw new ApiError('INVALID_SESSION_ID')
      if (!isRecord(body) || Object.keys(body).length > 0) throw new ApiError('UNEXPECTED_FIELD')

      return defensePost(sessionId, 'end', {}, signal, data => {
        requireValid(shape(data, 'session_id thesis_id condition status started_at ended_at'))
        const summary = validateSessionSummary(data)
        requireValid(sameId(summary.session_id, sessionId) && uuid(summary.thesis_id) &&
          summary.status === 'COMPLETED' && !!summary.ended_at)
        return summary
      })
    },

    async getRecentSessions() {
      const data = await requestJson('/sessions', {
        method: 'GET',
        timeoutMs: timeouts.readMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
      })

      requireValid(isRecord(data) && Array.isArray(data.sessions))
      return data.sessions.map(item => {
        const summary = validateSessionSummary(item)
        requireValid(
          isRecord(item) &&
            typeof item.thesis_title === 'string' &&
            typeof item.turn_count === 'number' &&
            Number.isSafeInteger(item.turn_count) &&
            item.turn_count >= 0,
        )
        const listItem: SessionListItem = {
          ...summary,
          thesis_title: item.thesis_title,
          turn_count: item.turn_count,
        }
        return listItem
      })
    },
  }
}

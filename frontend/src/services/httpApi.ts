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
import { ApiError, isApiErrorCode, type ApiErrorCode } from './apiError'

export const DEFAULT_API_BASE_URL = 'http://localhost:4000'
export const UPLOAD_TIMEOUT_MS = 60_000
export const READ_TIMEOUT_MS = 15_000
export const DEFENSE_TURN_TIMEOUT_MS = 130_000
export const END_SESSION_TIMEOUT_MS = 30_000

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DOC_STATUSES: readonly DocumentStatus[] = ['UPLOADED', 'PROCESSING', 'READY', 'FAILED']
const SESSION_STATUSES: readonly SessionStatus[] = ['ACTIVE', 'COMPLETED', 'FAILED_SYSTEM']
const CONDITIONS: readonly ExperimentCondition[] = ['A', 'B', 'C']
const AGENTS: readonly AgentRole[] = ['RESEARCH_AGENT', 'METHOD_AGENT', 'CRITICAL_REVIEWER']
const STRATEGIES: readonly QuestionStrategy[] = ['OPENING', 'CLARIFY', 'PROBE', 'MOVE_ON']

export interface HttpOptions {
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

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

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
    },
  ): Promise<unknown> {
    const actorRole = currentStudentRole()
    const controller = new AbortController()
    const timer = globalThis.setTimeout(() => controller.abort(), init.timeoutMs)

    try {
      const response = await fetchFn(`${baseUrl}/api${path}`, {
        method: init.method,
        body: init.body,
        headers: {
          'x-demo-role': actorRole,
          ...init.headers,
        },
        signal: controller.signal,
      })

      let parsed: unknown = null
      try {
        parsed = await response.json()
      } catch {
        if (!response.ok) {
          throw new ApiError(mapHttpStatusToError(response.status, init.notFoundCode), init.form)
        }
        throw new ApiError('INTERNAL_ERROR')
      }

      if (!response.ok) {
        const code = isRecord(parsed) && isRecord(parsed.error) ? parsed.error.code : undefined
        if (isApiErrorCode(code)) {
          throw new ApiError(code, init.form)
        }
        throw new ApiError(mapHttpStatusToError(response.status, init.notFoundCode), init.form)
      }

      return parsed
    } catch (error) {
      if (error instanceof ApiError) throw error
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new ApiError(init.timeoutCode)
      }
      throw new ApiError('SERVICE_UNAVAILABLE')
    } finally {
      globalThis.clearTimeout(timer)
    }
  }

  return {
    async uploadDocument(body, progress) {
      if (!(body?.file instanceof File)) throw new ApiError('FILE_REQUIRED')
      if (typeof body.title !== 'string' || !body.title.trim()) throw new ApiError('TITLE_REQUIRED')

      const form = new FormData()
      form.append('file', body.file)
      form.append('title', body.title)

      progress?.(15)
      const data = await requestJson('/documents/upload', {
        method: 'POST',
        body: form,
        timeoutMs: timeouts.uploadMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
        notFoundCode: 'DOCUMENT_NOT_FOUND',
        form: true,
      })

      requireValid(
        isRecord(data) &&
          isUuid(data.thesis_id) &&
          typeof data.status === 'string' &&
          (DOC_STATUSES as readonly string[]).includes(data.status),
      )

      try {
        progress?.(100)
      } catch {
        // Upload already succeeded on the server.
      }

      const result: UploadDocument = {
        thesis_id: data.thesis_id,
        status: data.status as DocumentStatus,
      }
      return result
    },

    async getDocumentStatus(thesisId) {
      if (!isUuid(thesisId)) throw new ApiError('INVALID_UUID')
      const data = await requestJson(`/documents/${encodeURIComponent(thesisId)}/status`, {
        method: 'GET',
        timeoutMs: timeouts.readMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
        notFoundCode: 'DOCUMENT_NOT_FOUND',
      })

      requireValid(
        isRecord(data) &&
          isUuid(data.thesis_id) &&
          typeof data.status === 'string' &&
          (DOC_STATUSES as readonly string[]).includes(data.status) &&
          (data.total_pages === null ||
            (typeof data.total_pages === 'number' &&
              Number.isSafeInteger(data.total_pages) &&
              data.total_pages > 0)),
      )

      const domain_context =
        data.domain_context === null ? null : validateDomainContext(data.domain_context)

      const info: DocumentInfo = {
        thesis_id: data.thesis_id,
        status: data.status as DocumentStatus,
        total_pages: data.total_pages,
        domain_context,
      }
      return info
    },

    async createSession(body) {
      if (!isRecord(body) || !isUuid(body.thesis_id)) throw new ApiError('INVALID_THESIS_ID')
      const data = await requestJson('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thesis_id: body.thesis_id }),
        timeoutMs: timeouts.defenseMs,
        timeoutCode: 'QUESTION_PROVIDER_TIMEOUT',
        notFoundCode: 'DOCUMENT_NOT_FOUND',
      })

      const summary = validateSessionSummary(data)
      requireValid(isRecord(data))
      const current_turn = validateTurn(data.current_turn)
      requireValid(current_turn.student_answer === undefined)
      return { ...summary, current_turn: current_turn as PendingTurn }
    },

    async submitTurn(sessionId, body) {
      if (!isUuid(sessionId)) throw new ApiError('INVALID_SESSION_ID')
      if (!isRecord(body) || !isUuid(body.turn_id)) throw new ApiError('INVALID_TURN_ID')
      if (body.input_mode !== 'CHAT' && body.input_mode !== 'VOICE') {
        throw new ApiError('INVALID_INPUT_MODE')
      }

      const data = await requestJson(`/sessions/${encodeURIComponent(sessionId)}/turns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          turn_id: body.turn_id,
          student_answer: body.student_answer,
          input_mode: body.input_mode,
        }),
        timeoutMs: timeouts.defenseMs,
        timeoutCode: 'QUESTION_PROVIDER_TIMEOUT',
      })

      requireValid(
        isRecord(data) &&
          isUuid(data.session_id) &&
          typeof data.status === 'string' &&
          (SESSION_STATUSES as readonly string[]).includes(data.status),
      )

      const answered = validateTurn(data.answered_turn)
      requireValid(answered.student_answer !== undefined && answered.input_mode !== undefined)
      const next = data.next_turn === null ? null : validateTurn(data.next_turn)
      if (next !== null) requireValid(next.student_answer === undefined)

      const result: TurnResult = {
        session_id: data.session_id,
        status: data.status as SessionStatus,
        answered_turn: answered as AnsweredTurn,
        next_turn: next as PendingTurn | null,
      }
      return result
    },

    async getSession(sessionId) {
      if (!isUuid(sessionId)) throw new ApiError('INVALID_SESSION_ID')
      const data = await requestJson(`/sessions/${encodeURIComponent(sessionId)}`, {
        method: 'GET',
        timeoutMs: timeouts.readMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
      })

      const summary = validateSessionSummary(data)
      requireValid(
        isRecord(data) &&
          (data.current_turn_id === null || isUuid(data.current_turn_id)) &&
          Array.isArray(data.turns),
      )

      const transcript: Transcript = {
        ...summary,
        current_turn_id: data.current_turn_id,
        turns: data.turns.map(validateTurn),
      }
      return transcript
    },

    async endSession(sessionId, body = {}) {
      if (!isUuid(sessionId)) throw new ApiError('INVALID_SESSION_ID')
      if (!isRecord(body) || Object.keys(body).length > 0) throw new ApiError('UNEXPECTED_FIELD')

      const data = await requestJson(`/sessions/${encodeURIComponent(sessionId)}/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        timeoutMs: timeouts.endMs,
        timeoutCode: 'SERVICE_UNAVAILABLE',
      })

      return validateSessionSummary(data)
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

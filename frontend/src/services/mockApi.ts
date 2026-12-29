import type { UserRole } from '@/types/contract'
import type { Api, DocumentStatus, SessionSummary } from '@/types/api'
import { ApiError, type ApiErrorCode } from './apiError'
import { demoContext, question } from './mockData'
import { mockStorage, uuid, validAnswer, type Store, type Doc, type Session, type Turn } from './mockStorage'

export interface MockOptions {
  storage?: Store
  now?: () => number
  latencyMs?: number
  processingMs?: number
  failProcessing?: boolean
}

interface MockApi extends Api {
  // Local demo helpers, not HTTP endpoints.
  getRecentSessions(): Promise<SessionSummary[]>
  resetMockFixtures(): Promise<void>
}

function fields(body: unknown, names: string[], form = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(body)))
    throw new ApiError(form ? 'INVALID_MULTIPART' : 'INVALID_REQUEST')
  if (Object.keys(body).some(key => !names.includes(key))) throw new ApiError('UNEXPECTED_FIELD', form)
}

function id(value: unknown, code: ApiErrorCode) {
  if (!uuid(value)) throw new ApiError(code)
  return value.toLowerCase()
}

async function validateUpload(file: File, title: string) {
  if (!(file instanceof File)) throw new ApiError('FILE_REQUIRED')
  const bytes = new TextEncoder()
  const name = file.name
  if (!name || name.trim() !== name || bytes.encode(name).length > 255 ||
      /[<>:"/\\|?*\u202a-\u202e\u2066-\u2069\ufffd\p{Cc}]|%2f|%5c|%00/iu.test(name) ||
      /^(?:\.|(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *\.)/i.test(name)) throw new ApiError('INVALID_FILE_NAME')
  if (!name.toLowerCase().endsWith('.pdf') || file.type !== 'application/pdf') throw new ApiError('UNSUPPORTED_MEDIA_TYPE')
  if (file.size > 20 * 1024 * 1024) throw new ApiError('FILE_TOO_LARGE')
  if (title === undefined) throw new ApiError('TITLE_REQUIRED')
  if (typeof title !== 'string' || bytes.encode(title).length > 4096 ||
      !title.trim() || [...title.trim()].length > 255 ||
      /[\p{Cc}]/u.test(title.trim())) throw new ApiError('INVALID_TITLE')
  if (await file.slice(0, 5).text() !== '%PDF-') throw new ApiError('INVALID_PDF')
}

async function readPageCount(file: File): Promise<number | null> {
  try {
    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false })
    const count = pdf.getPageCount()
    return Number.isSafeInteger(count) && count > 0 ? count : null
  } catch {
    // Unreadable or encrypted files have no reliable page count.
    return null
  }
}

function status(doc: Doc, now: number): DocumentStatus {
  if (now < doc.processing) return 'UPLOADED'
  if (now < doc.finish) return 'PROCESSING'
  return doc.failed ? 'FAILED' : 'READY'
}

function summary(s: Session): SessionSummary {
  return { session_id: s.id, thesis_id: s.doc, condition: 'C', status: s.ended ? 'COMPLETED' : 'ACTIVE',
    started_at: s.turns[0].created, ended_at: s.ended }
}

function findSession(sessions: Session[], key: string) {
  const s = sessions.find(item => item.id === key)
  if (!s) throw new ApiError('SESSION_NOT_FOUND')
  return s
}

function wait(ms: number) {
  return ms > 0 ? new Promise<void>(resolve => setTimeout(resolve, ms)) : Promise.resolve()
}

export function createMockApi(role: () => UserRole, options: MockOptions): MockApi {
  const { latencyMs = 160, processingMs = 2400, now = Date.now, failProcessing = false } = options
  const storage = mockStorage(options.storage)
  const newTurn = (previous = ''): Turn => ({
    id: crypto.randomUUID(), created: new Date(Math.max(now(), previous ? Date.parse(previous) : 0)).toISOString(),
  })

  function authorize() {
    const current = role()
    if (!current) throw new ApiError('INVALID_USER')
    if (current !== 'STUDENT') throw new ApiError('NOT_AUTHORIZED')
  }

  async function run<T>(action: () => T | Promise<T>, delay = latencyMs): Promise<T> {
    try {
      authorize()
      await wait(delay)
      authorize()
      return await action()
    } catch (error) {
      if (error instanceof ApiError) throw error
      throw new ApiError('INTERNAL_ERROR')
    }
  }

  return {
    uploadDocument(body, progress) {
      return run(async () => {
        fields(body, ['file','title'], true)
        await validateUpload(body.file, body.title)
        for (let p = 0; p < 100; p += 10) {
          await progress?.(p)
          await wait(latencyMs / 2)
        }
        const total_pages = await readPageCount(body.file)
        authorize()
        const data = storage.read()
        const thesis_id = crypto.randomUUID()
        const start = now()
        data.docs.push({ id: thesis_id, total_pages, processing: start + Math.floor(processingMs / 4),
          finish: start + processingMs, failed: failProcessing })
        storage.save(data)
        // A UI observer cannot undo the completed write or trigger a second upload.
        try { await progress?.(100) } catch { /* Already saved. */ }
        return { thesis_id, status: 'UPLOADED' as const }
      }, 0)
    },
    getDocumentStatus(thesisId) {
      return run(() => {
        const thesis_id = id(thesisId, 'INVALID_UUID')
        const doc = storage.read().docs.find(d => d.id === thesis_id)
        if (!doc) throw new ApiError('DOCUMENT_NOT_FOUND')
        const phase = status(doc, now())
        return { thesis_id, status: phase, total_pages: phase === 'READY' ? doc.total_pages ?? null : null,
          domain_context: phase === 'READY' ? demoContext(thesis_id) : null }
      })
    },
    createSession(body) {
      return run(() => {
        fields(body, ['thesis_id'])
        const key = id(body.thesis_id, 'INVALID_THESIS_ID')
        const data = storage.read()
        const doc = data.docs.find(d => d.id === key)
        if (!doc) throw new ApiError('DOCUMENT_NOT_FOUND')
        if (!['UPLOADED','READY'].includes(status(doc, now()))) throw new ApiError('DOCUMENT_NOT_READY')
        const first = newTurn()
        const session = { id: crypto.randomUUID(), doc: key, ended: null, turns: [first] }
        data.sessions.unshift(session)
        storage.save(data)
        return { ...summary(session), current_turn: question(first.id, first.created, 0) }
      })
    },
    submitTurn(sessionId, body) {
      return run(async () => {
        const key = id(sessionId, 'INVALID_SESSION_ID')
        fields(body, ['turn_id','student_answer','input_mode'])
        const turnId = id(body.turn_id, 'INVALID_TURN_ID')
        const { student_answer, input_mode } = body
        if (!validAnswer(student_answer)) throw new ApiError('INVALID_ANSWER')
        if (input_mode !== 'CHAT' && input_mode !== 'VOICE') throw new ApiError('INVALID_INPUT_MODE')
        const before = findSession(storage.read().sessions, key)
        if (before.ended) throw new ApiError('SESSION_COMPLETED')
        const target = before.turns.find(t => t.id === turnId)
        if (!target) throw new ApiError('TURN_NOT_FOUND')
        if (target.answer) throw new ApiError('TURN_ALREADY_ANSWERED')
        await wait(latencyMs * 2)
        authorize()
        // Synchronous reread through save: no yield or shared pending write in this tab.
        const data = storage.read()
        const s = findSession(data.sessions, key)
        if (s.ended) throw new ApiError('SESSION_COMPLETED')
        const index = s.turns.length - 1
        const last = s.turns[index]
        if (last.id !== turnId || last.answer) throw new ApiError('TURN_CONFLICT')
        last.answer = { student_answer, input_mode }
        const next = newTurn(last.created)
        s.turns.push(next)
        storage.save(data)
        return { session_id: key, status: 'ACTIVE' as const,
          answered_turn: { ...question(last.id, last.created, index), ...last.answer },
          next_turn: question(next.id, next.created, index + 1) }
      }, 0)
    },
    getSession(sessionId) {
      return run(() => {
        const key = id(sessionId, 'INVALID_SESSION_ID')
        const s = findSession(storage.read().sessions, key)
        return { ...summary(s), current_turn_id: s.ended ? null : s.turns[s.turns.length - 1].id,
          turns: s.turns.map((t, i) => ({ ...question(t.id, t.created, i), ...t.answer })) }
      })
    },
    endSession(sessionId, body = {}) {
      return run(() => {
        const key = id(sessionId, 'INVALID_SESSION_ID')
        fields(body, [])
        const data = storage.read()
        const s = findSession(data.sessions, key)
        if (!s.ended) {
          s.ended = new Date(Math.max(now(), Date.parse(s.turns[s.turns.length - 1].created))).toISOString()
          storage.save(data)
        }
        return summary(s)
      })
    },
    getRecentSessions() {
      return run(() => storage.read().sessions.map(summary).sort((a,b) => b.started_at.localeCompare(a.started_at)))
    },
    resetMockFixtures() {
      return run(() => storage.reset(), 0)
    },
  }
}

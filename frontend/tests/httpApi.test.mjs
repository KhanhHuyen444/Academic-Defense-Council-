import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { File } from 'node:buffer'
import { createServer } from 'vite'

let vite, createApi, resolveApiMode, normalizeApiBaseUrl, ApiError

before(async () => {
  vite = await createServer({
    cacheDir: 'node_modules/.vite-http-api-test',
    server: { host: '127.0.0.1', port: 0 },
  })
  await vite.listen()
  const apiMod = await vite.ssrLoadModule('/src/services/api.ts')
  const httpMod = await vite.ssrLoadModule('/src/services/httpApi.ts')
  createApi = apiMod.createApi
  resolveApiMode = apiMod.resolveApiMode
  ApiError = apiMod.ApiError
  normalizeApiBaseUrl = httpMod.normalizeApiBaseUrl
})

after(async () => {
  await vite?.close()
})

const THESIS_ID = '20000000-0000-4000-8000-000000000001'
const SESSION_ID = '10000000-0000-4000-8000-000000000001'
const TURN_1 = '30000000-0000-4000-8000-000000000001'
const TURN_2 = '30000000-0000-4000-8000-000000000002'
const CHUNK_ID = '40000000-0000-4000-8000-000000000001'

test('Node test server defaults to isolated mock even with external Vite settings', () => {
  assert.equal(resolveApiMode(), 'mock')
  assert.equal(Object.keys(vite.config.env).some(key => key.startsWith('VITE_')), false)
  assert.equal(vite.config.define['import.meta.env.VITE_API_BASE_URL'], JSON.stringify('http://127.0.0.1:1'))
})

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

test('resolveApiMode & normalizeApiBaseUrl: priority options.mode > VITE_USE_MOCK > default mock, no /api/api', () => {
  assert.equal(resolveApiMode(undefined, undefined), 'mock')
  assert.equal(resolveApiMode(undefined, 'true'), 'mock')
  assert.equal(resolveApiMode(undefined, 'false'), 'http')
  assert.equal(resolveApiMode('mock', 'false'), 'mock')
  assert.equal(resolveApiMode('http', 'true'), 'http')

  assert.equal(normalizeApiBaseUrl(undefined), 'http://localhost:4000')
  assert.equal(normalizeApiBaseUrl('http://localhost:4000/'), 'http://localhost:4000')
  assert.equal(normalizeApiBaseUrl('http://localhost:4000/api'), 'http://localhost:4000')
  assert.equal(normalizeApiBaseUrl('http://localhost:4000/api/'), 'http://localhost:4000')
})

test('HTTP client implements all 7 Document & Session endpoints per API_CONTRACT', async () => {
  const calls = []
  const turn1Dto = {
    turn_id: TURN_1,
    turn_index: 1,
    agent_role: 'RESEARCH_AGENT',
    strategy: 'OPENING',
    raw_ai_question: 'Mục tiêu nghiên cứu chính là gì?',
    evidence_chunks: [{ chunk_id: CHUNK_ID, page_number: 4, snippet: 'Mục tiêu dự đoán ROI', score: 0.91 }],
    created_at: '2026-12-30T08:00:00.000Z',
  }
  const turn1Answered = { ...turn1Dto, student_answer: 'Em dự đoán ROI chiến dịch.', input_mode: 'CHAT' }
  const turn2Dto = {
    turn_id: TURN_2,
    turn_index: 2,
    agent_role: 'METHOD_AGENT',
    strategy: 'PROBE',
    raw_ai_question: 'Bạn chọn mô hình hồi quy nào?',
    evidence_chunks: [],
    created_at: '2026-12-30T08:01:00.000Z',
  }
  const domainContext = {
    thesis_id: THESIS_ID,
    field: 'Marketing Analytics',
    topic: 'Dự đoán ROI',
    technologies: ['Python', 'Random Forest'],
    methodology: 'So sánh hồi quy',
    key_objectives: ['Dự đoán ROI'],
    summary: 'Tóm tắt luận văn',
  }

  const responses = [
    jsonResponse({ thesis_id: THESIS_ID, status: 'UPLOADED' }, 201),
    jsonResponse({ thesis_id: THESIS_ID, status: 'READY', total_pages: 42, domain_context: domainContext }, 200),
    jsonResponse({
      session_id: SESSION_ID,
      thesis_id: THESIS_ID,
      condition: 'C',
      status: 'ACTIVE',
      started_at: '2026-12-30T08:00:00.000Z',
      ended_at: null,
      current_turn: turn1Dto,
    }, 201),
    jsonResponse({
      session_id: SESSION_ID,
      status: 'ACTIVE',
      answered_turn: turn1Answered,
      next_turn: turn2Dto,
    }, 200),
    jsonResponse({
      session_id: SESSION_ID,
      thesis_id: THESIS_ID,
      condition: 'C',
      status: 'ACTIVE',
      started_at: '2026-12-30T08:00:00.000Z',
      ended_at: null,
      current_turn_id: TURN_2,
      turns: [turn1Answered, turn2Dto],
    }, 200),
    jsonResponse({
      session_id: SESSION_ID,
      thesis_id: THESIS_ID,
      condition: 'C',
      status: 'COMPLETED',
      started_at: '2026-12-30T08:00:00.000Z',
      ended_at: '2026-12-30T08:05:00.000Z',
    }, 200),
    jsonResponse({
      sessions: [{
        session_id: SESSION_ID,
        thesis_id: THESIS_ID,
        condition: 'C',
        status: 'COMPLETED',
        started_at: '2026-12-30T08:00:00.000Z',
        ended_at: '2026-12-30T08:05:00.000Z',
        thesis_title: 'Đồ án Marketing ML',
        turn_count: 2,
      }],
    }, 200),
  ]

  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return responses.shift()
  }

  const api = createApi('STUDENT', { mode: 'http', baseUrl: 'http://localhost:3001/api/', fetchImpl })
  assert.equal(api.resetMockFixtures, undefined)

  // 1. Upload (FormData, no manual Content-Type)
  const progressMarks = []
  const file = new File(['%PDF-1.4'], 'thesis.pdf', { type: 'application/pdf' })
  const up = await api.uploadDocument({ file, title: 'Đồ án Marketing ML' }, p => progressMarks.push(p))
  assert.deepEqual(up, { thesis_id: THESIS_ID, status: 'UPLOADED' })
  assert.equal(calls[0].url, 'http://localhost:3001/api/documents/upload')
  assert.equal(calls[0].init.method, 'POST')
  assert.ok(calls[0].init.body instanceof globalThis.FormData)
  assert.equal(calls[0].init.headers['Content-Type'], undefined)
  assert.equal(calls[0].init.headers['x-demo-role'], 'STUDENT')
  assert.equal(progressMarks.at(-1), 100)

  // 2. Document status
  const status = await api.getDocumentStatus(THESIS_ID)
  assert.equal(status.status, 'READY')
  assert.equal(status.total_pages, 42)
  assert.deepEqual(status.domain_context, domainContext)
  assert.equal(calls[1].url, `http://localhost:3001/api/documents/${THESIS_ID}/status`)

  // 3. Create session
  const created = await api.createSession({ thesis_id: THESIS_ID })
  assert.equal(created.session_id, SESSION_ID)
  assert.equal(created.current_turn.turn_id, TURN_1)
  assert.equal(calls[2].url, 'http://localhost:3001/api/sessions')
  assert.equal(calls[2].init.body, JSON.stringify({ thesis_id: THESIS_ID }))

  // 4. Submit turn
  const submitted = await api.submitTurn(SESSION_ID, {
    turn_id: TURN_1,
    student_answer: 'Em dự đoán ROI chiến dịch.',
    input_mode: 'CHAT',
  })
  assert.equal(submitted.next_turn?.turn_id, TURN_2)
  assert.equal(calls[3].url, `http://localhost:3001/api/sessions/${SESSION_ID}/turns`)

  // 5. Get session
  const transcript = await api.getSession(SESSION_ID)
  assert.equal(transcript.turns.length, 2)
  assert.equal(transcript.current_turn_id, TURN_2)
  assert.equal(calls[4].url, `http://localhost:3001/api/sessions/${SESSION_ID}`)

  // 6. End session (body must be '{}')
  const ended = await api.endSession(SESSION_ID)
  assert.equal(ended.status, 'COMPLETED')
  assert.equal(calls[5].url, `http://localhost:3001/api/sessions/${SESSION_ID}/end`)
  assert.equal(calls[5].init.body, '{}')

  // 7. List sessions (unwraps { sessions }, preserves thesis_title & turn_count)
  const recent = await api.getRecentSessions()
  assert.equal(recent.length, 1)
  assert.equal(recent[0].thesis_title, 'Đồ án Marketing ML')
  assert.equal(recent[0].turn_count, 2)
  assert.equal(calls[6].url, 'http://localhost:3001/api/sessions')
})

test('HTTP client error normalization, timeout, no POST retry, no raw error leak, no MOCK fallback', async () => {
  // Server contract error code preserved, raw secret message never leaked
  const api409 = createApi('STUDENT', {
    mode: 'http',
    fetchImpl: async () => jsonResponse({ error: { code: 'TURN_CONFLICT', message: 'SECRET_RAW_STACK' } }, 409),
  })
  await assert.rejects(
    api409.submitTurn(SESSION_ID, { turn_id: TURN_1, student_answer: 'x', input_mode: 'CHAT' }),
    err => {
      assert.ok(err instanceof ApiError)
      assert.equal(err.status, 409)
      assert.equal(err.error.code, 'TURN_CONFLICT')
      assert.ok(!err.message.includes('SECRET_RAW_STACK'))
      return true
    },
  )

  // Timeout via AbortController does NOT retry POST
  let postAttempts = 0
  const apiTimeout = createApi('STUDENT', {
    mode: 'http',
    timeouts: { defenseMs: 25 },
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      postAttempts += 1
      init.signal.addEventListener('abort', () => {
        reject(new globalThis.DOMException('Aborted', 'AbortError'))
      })
    }),
  })
  await assert.rejects(
    apiTimeout.createSession({ thesis_id: THESIS_ID }),
    err => err instanceof ApiError && err.error.code === 'QUESTION_PROVIDER_TIMEOUT' && err.status === 504 &&
      err.commitUnknown === true,
  )
  assert.equal(postAttempts, 1)

  // Network failure -> SERVICE_UNAVAILABLE (never falls back to MOCK)
  const apiNetwork = createApi('STUDENT', {
    mode: 'http',
    fetchImpl: async () => { throw new Error('ECONNREFUSED secret-host:3001') },
  })
  await assert.rejects(
    apiNetwork.getRecentSessions(),
    err => err instanceof ApiError && err.error.code === 'SERVICE_UNAVAILABLE' && !err.message.includes('secret-host'),
  )

  // Invalid schema from server -> INTERNAL_ERROR
  const apiBadSchema = createApi('STUDENT', {
    mode: 'http',
    fetchImpl: async () => jsonResponse({ sessions: [{ session_id: 'not-a-uuid' }] }, 200),
  })
  await assert.rejects(
    apiBadSchema.getRecentSessions(),
    err => err instanceof ApiError && err.error.code === 'INTERNAL_ERROR',
  )

  // Role gate rejects LECTURER before calling fetch
  let lecturerFetched = false
  const apiLecturer = createApi('LECTURER', {
    mode: 'http',
    fetchImpl: async () => { lecturerFetched = true; return jsonResponse({ sessions: [] }) },
  })
  await assert.rejects(
    apiLecturer.getRecentSessions(),
    err => err instanceof ApiError && err.error.code === 'NOT_AUTHORIZED' && err.status === 403,
  )
  assert.equal(lecturerFetched, false)
})

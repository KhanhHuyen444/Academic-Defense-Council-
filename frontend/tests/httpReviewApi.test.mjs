import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { createServer } from 'vite'

const { structuredClone, Response, AbortController } = globalThis
let server, create, ApiError, validateDetail
before(async () => {
  server = await createServer({ envDir: false, cacheDir: 'node_modules/.vite-review-api',
    server: { host: '127.0.0.1', port: 0 }, define: {
      'import.meta.env.VITE_USE_MOCK': JSON.stringify('false'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('https://review.invalid/api/'),
    } })
  await server.listen()
  create = (await server.ssrLoadModule('/src/services/reviewApi.ts')).createReviewApi
  ApiError = (await server.ssrLoadModule('/src/services/apiError.ts')).ApiError
  validateDetail = (await server.ssrLoadModule('/src/services/reviewApi.validation.ts')).detail
})
after(async () => server?.close())

const id = 'a0000001-0000-4000-8000-000000000001'
const other = 'b0000001-0000-4000-8000-000000000002'
const date = '2026-12-20T01:00:00Z'
const student = { id: other, name: 'Example' }
const base = { session_id: id, thesis_id: other, started_at: date, ended_at: date,
  status: 'COMPLETED', condition: 'C', student, thesis_title: 'Fixture' }
const state = { revision: 0, independent_locked: false, review_status: 'PENDING' }
const summary = { ...base, ...state }
const draft = { comment: '', override_reason: '' }
const initial = { ...state, session_id: id, draft, independent: null, review_reason: null,
  final_post_hitl: null, lecturer: null, approved_at: null, updated_at: null }
const turn = { turn_id: other, turn_index: 1, created_at: date, agent_role: 'METHOD_AGENT',
  strategy: 'OPENING', raw_ai_question: 'Q', student_answer: 'A', input_mode: 'VOICE', evidence_chunks: [] }
const detail = { ...base, turns: [turn], current_turn_id: null, ai_public: false, ai_pre_hitl: null, review: initial }
const rubric = { overall_feedback: '', dimensions: Object.fromEntries([1,2,3,'NE-O','NE-V'].map((score, i) =>
  ['D' + (i + 1), { score, rationale: '', evidence_turns: [1] }])) }
const partial = structuredClone(rubric)
partial.dimensions.D1.score = null
const independent = { ...rubric, scorer_type: 'LECTURER_INDEPENDENT', session_id: id }
const ai = { ...independent, scorer_type: 'AI_PRE_HITL' }
const final = { ...independent, scorer_type: 'FINAL_POST_HITL' }
const saved = { ...initial, updated_at: date, revision: 1, independent_draft: partial }
const locked = { ...initial, updated_at: date, independent_locked: true, independent, revision: 2 }
const comparison = { session_id: id, revision: 2, independent, ai_pre_hitl: ai, final_post_hitl: null }
const approved = { ...locked, revision: 5, approved_at: date, lecturer: { id, name: 'Reviewer' },
  review_status: 'APPROVED', final_post_hitl: final }
const result = { session_id: id, started_at: date, ended_at: date, turn_count: 1,
  thesis_title: 'Fixture', student_name: 'Example', review_status: 'APPROVED', ai_visible: false,
  ai_pre_hitl: null, published: { assessment: final, approved_at: date, lecturer_name: 'Reviewer' } }
const respond = (data, status = 200) => new Response(JSON.stringify(data), { status })
const client = (fetchImpl, role = 'LECTURER', timeoutMs = 1000) =>
  create(role, { fetchImpl, mode: 'http', timeoutMs, baseUrl: 'https://review.invalid/api///' })
const code = expected => e => e instanceof ApiError && e.error.code === expected
const kind = (expected, uncertain = false) => e =>
  e instanceof ApiError && e.kind === expected && e.commitUnknown === uncertain

test('environment selects HTTP, explicit mock opens the existing isolated catalogue and reset', async () => {
  let calls = 0
  const fetchImpl = async url => {
    calls++
    assert.equal(url, 'https://review.invalid/api/lecturer/sessions')
    return respond({ sessions: [] })
  }
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  const api = create('LECTURER', { fetchImpl, storage })
  assert.equal(api.mode, 'http')
  assert.equal(api.openStore, undefined)
  await api.listSessions()
  const mock = create('LECTURER', { mode: 'mock', storage, fetchImpl })
  const store = await mock.openStore()
  assert.ok(store.list().length > 0)
  assert.equal(store.resetDemo('d0000004-0000-4000-8000-000000000001').review.revision, 0)
  assert.equal(calls, 1)
})

test('explicit HTTP overrides mock environment without loading demo modules or touching storage', async () => {
  const vite = await createServer({ envDir: false, logLevel: 'silent', cacheDir: 'node_modules/.vite-review-mode',
    server: { host: '127.0.0.1', port: 0 }, define: { 'import.meta.env.VITE_USE_MOCK': JSON.stringify('true') },
    plugins: [{ name: 'forbid-demo-execution', transform(_, file) {
      if (file.endsWith('/review.storage.ts') || file.endsWith('/review.demo.ts'))
        return "throw new Error('unexpected demo initialization')"
    } }] })
  try {
    await vite.listen()
    const { createReviewApi } = await vite.ssrLoadModule('/src/services/reviewApi.ts')
    assert.equal(createReviewApi('STUDENT').mode, 'mock')
    const api = createReviewApi('LECTURER', { mode: 'http', fetchImpl: () => respond({ sessions: [] }),
      get storage() { throw new Error('mock storage accessed') } })
    await api.listSessions()
    await assert.rejects(vite.ssrLoadModule('/src/features/review/review.storage.ts'), /unexpected demo initialization/)
  } finally {
    await vite.close()
  }
})

test('all eight routes, revisions, no implicit comparison, REQUEST_REVIEW and RESUME', async () => {
  const calls = []
  let role = 'LECTURER'
  const replies = [{ sessions: [summary] }, detail, saved, locked, comparison,
    { ...locked, revision: 3, review_status: 'NEEDS_REVIEW' }, { ...locked, revision: 4 }, approved, result]
  const api = client(async (url, init) => {
    calls.push([url, init])
    return respond(replies.shift())
  }, () => role)
  const save = { revision: 0, independent_draft: partial, draft }
  const lock = { revision: 1, assessment: independent }
  const review = { revision: 2, action: 'REQUEST_REVIEW', reason: '' }
  const resume = { revision: 3, action: 'RESUME' }
  const approve = { revision: 4, final }
  assert.deepEqual((await api.listSessions()).sessions, [summary])
  assert.deepEqual(await api.getSession(id.toUpperCase()), detail)
  assert.deepEqual(await api.saveDraft(id, save), saved)
  await assert.rejects(api.getComparison(id), code('INDEPENDENT_NOT_LOCKED'))
  assert.equal(calls.length, 3)
  assert.deepEqual(await api.lock(id, lock), locked)
  assert.equal(calls.length, 4)
  assert.deepEqual(await api.getComparison(id), comparison)
  await api.review(id, review)
  await api.review(id, resume)
  assert.deepEqual(await api.approve(id, approve), approved)
  role = 'STUDENT'
  assert.deepEqual(await api.getResult(id), result)
  const root = '/lecturer/sessions'
  const path = root + '/' + id
  const expected = [['GET', root], ['GET', path], ['PUT', path + '/draft', save],
    ['POST', path + '/lock', lock], ['GET', path + '/comparison'], ['POST', path + '/review', review],
    ['POST', path + '/review', resume], ['POST', path + '/approve', approve], ['GET', '/sessions/' + id + '/result']]
  assert.equal(calls.length, expected.length)
  calls.forEach(([url, init], i) => {
    const [method, suffix, body] = expected[i]
    assert.equal(url, 'https://review.invalid/api' + suffix)
    assert.equal(init.method, method)
    assert.equal(init.cache, 'no-store')
    assert.equal(init.headers.Accept, 'application/json')
    assert.equal(init.headers['x-demo-role'], i === 8 ? 'STUDENT' : 'LECTURER')
    assert.equal(init.headers['Content-Type'], body ? 'application/json' : undefined)
    assert.equal(init.body, JSON.stringify(body))
  })
})

test('live role and invalid inputs fail before dispatch', async () => {
  let role = 'STUDENT', calls = 0
  const api = client(() => { calls++ }, () => role)
  for (const fn of ['listSessions','getSession','saveDraft','lock','getComparison','review','approve'])
    await assert.rejects(api[fn](id), code('NOT_AUTHORIZED'))
  role = 'LECTURER'
  await assert.rejects(api.getResult(id), code('NOT_AUTHORIZED'))
  for (const bad of [undefined, 'bad', '00000000-0000-0000-0000-000000000000'])
    await assert.rejects(api.getSession(bad), code('INVALID_SESSION_ID'))
  for (const revision of [-1, 0.5, '1', null]) await assert.rejects(api.lock(id, { revision }), code('INVALID_REQUEST'))
  await assert.rejects(api.saveDraft(id, { revision: 0, independent, independent_draft: partial }), code('INVALID_REQUEST'))
  await assert.rejects(api.saveDraft(id, { revision: 0, draft: { ...draft, comment: '字'.repeat(50000) } }), code('REQUEST_TOO_LARGE'))
  await assert.rejects(api.lock(id, { revision: 0, assessment: ai }), code('INVALID_ASSESSMENT'))
  await assert.rejects(api.review(id, { revision: 0, action: 'RESUME', reason: '' }), code('INVALID_REVIEW_ACTION'))
  await assert.rejects(api.approve(id, { revision: 0, final, lecturer: student }), code('INVALID_REQUEST'))
  role = null
  await assert.rejects(api.listSessions(), code('INVALID_USER'))
  assert.equal(calls, 0)
})

test('fail closed on malformed transcripts, lock state, evidence, AI leak and mismatched ID', async () => {
  for (const bad of [
    { ...detail, ai_pre_hitl: ai }, { ...detail, ai_public: true }, { ...detail, ended_at: 'bad' },
    { ...detail, turns: [turn, turn] }, { ...detail, turns: [{ ...turn, input_mode: null }] },
    { ...detail, review: { ...locked, independent: null } },
    { ...detail, review: { ...saved, revision: -1 } },
    { ...detail, review: { ...approved, lecturer: null }, ai_pre_hitl: ai },
  ]) await assert.rejects(client(() => respond(bad)).getSession(id), kind('schema'))
  const bad = structuredClone({ ...detail, review: locked })
  bad.review.independent.dimensions.D2.evidence_turns = [2]
  await assert.rejects(client(() => respond(bad)).getSession(id), kind('schema'))
  await assert.rejects(client(() => respond({ ...detail, session_id: other })).getSession(id), kind('id-mismatch'))
  await assert.rejects(client(() => respond({ sessions: [{ ...summary, turn_count: 0 }] })).listSessions(), kind('schema'))
})

test('student publication excludes private keys, invalid scores and unpublished states', async () => {
  for (const change of [
    v => { v.independent = independent }, v => { v.draft = draft }, v => { v.review_reason = '' },
    v => { v.ai_pre_hitl = ai }, v => { v.published.assessment.override_reason = 'private' },
    v => { v.published.assessment.dimensions.D1.score = 0 }, v => { v.published.assessment.scorer_type = ai.scorer_type },
    v => { v.review_status = 'NEEDS_REVIEW' }, v => { v.published.lecturer_name = ' ' },
  ]) {
    const bad = structuredClone(result)
    change(bad)
    await assert.rejects(client(() => respond(bad), 'STUDENT').getResult(id), kind('schema'))
  }
})

test('locked reload permits explicit comparison, changed NE requires reason with comparison snapshot', async () => {
  const api = client(url => respond(url.endsWith('comparison') ? comparison : { ...detail, review: locked, ai_pre_hitl: ai }))
  await api.getSession(id)
  const snapshot = await api.getComparison(id)
  const edited = structuredClone(final)
  edited.dimensions.D4.score = 'NE-V'
  await assert.rejects(api.approve(id, { revision: 2, final: edited }, undefined, snapshot), code('OVERRIDE_REASON_REQUIRED'))
  await assert.rejects(api.getComparison(other), code('INDEPENDENT_NOT_LOCKED'))
})

test('§8.11 preserves backend codes and never propagates raw messages', async () => {
  const errors = { 400: ['INVALID_DRAFT','INVALID_ASSESSMENT','INVALID_REVIEW_ACTION','OVERRIDE_REASON_REQUIRED'],
    404: ['RESULT_NOT_PUBLISHED'], 409: ['REVIEW_CONFLICT','INDEPENDENT_REQUIRED','INDEPENDENT_ALREADY_LOCKED',
      'INDEPENDENT_NOT_LOCKED','AI_ASSESSMENT_UNAVAILABLE','INVALID_REVIEW_TRANSITION','REVIEW_RESUME_REQUIRED','REVIEW_ALREADY_APPROVED'],
    500: ['SESSION_COMMIT_UNKNOWN'] }
  for (const [status, names] of Object.entries(errors)) for (const name of names) {
    const api = client(() => respond({ error: { code: name, message: 'RAW_SECRET' } }, Number(status)),
      status === '404' ? 'STUDENT' : 'LECTURER')
    await assert.rejects(status === '404' ? api.getResult(id) : api.lock(id, { revision: 0 }), e =>
      code(name)(e) && kind('backend', name === 'SESSION_COMMIT_UNKNOWN')(e) && !e.message.includes('RAW_SECRET'))
  }
})

test('network, invalid JSON, status and mutation response failures never retry or fallback', async () => {
  for (const [expected, send] of [
    ['network', () => { throw new Error('secret') }], ['json', () => new Response('{')],
    ['status', () => respond(saved, 201)], ['schema', () => respond(initial)],
  ]) {
    let count = 0
    const api = client(() => { count++; return send() })
    await assert.rejects(api.saveDraft(id, { revision: 0, draft }), kind(expected, true))
    await assert.rejects(api.approve(id, { revision: 0, final }), kind(expected, true))
    assert.equal(count, 2)
  }
})

test('timeouts cover fetch and JSON, caller cancellation before and after dispatch', async () => {
  for (const body of [false, true]) {
    let signal
    const pending = () => new Promise(() => {})
    const api = client((_, init) => {
      signal = init.signal
      return body ? { json: pending } : pending()
    }, 'LECTURER', 20)
    await assert.rejects(api.lock(id, { revision: 1 }), kind('timeout', true))
    assert.ok(signal.aborted)
  }
  const controller = new AbortController()
  let calls = 0
  const api = client(() => { calls++; return new Promise(() => {}) })
  const request = api.lock(id, { revision: 1 }, controller.signal)
  controller.abort()
  await assert.rejects(request, kind('cancelled', true))
  await assert.rejects(api.lock(id, { revision: 1 }, controller.signal), kind('cancelled'))
  assert.equal(calls, 1)
})

test('D8-2: evidence_turns rejects duplicates, rejects unanswered/whitespace turns, and validates by answered turn_index Set', () => {
  const turn2Id = 'c0000001-0000-4000-8000-000000000003'
  const turn3Id = 'd0000001-0000-4000-8000-000000000004'

  // (a) Rejects duplicate evidence_turns [1, 1] within a dimension; allows [1] shared across D1..D5
  const dupDetail = structuredClone({ ...detail, review: { ...locked, independent_locked: false } })
  dupDetail.review.independent.dimensions.D1.evidence_turns = [1, 1]
  assert.equal(validateDetail(dupDetail, id), false)

  const sharedDetail = structuredClone({ ...detail, review: { ...locked, independent_locked: false } })
  assert.equal(validateDetail(sharedDetail, id), true)

  // (b) Rejects unanswered turn 2 in review.independent and review.independent_draft
  const unansweredTurn2 = {
    turn_id: turn2Id, turn_index: 2, created_at: date, agent_role: 'RESEARCH_AGENT',
    strategy: 'PROBE', raw_ai_question: 'Q2', evidence_chunks: [],
  }
  const badIndep = structuredClone({ ...detail, turns: [turn, unansweredTurn2], review: { ...locked, independent_locked: false } })
  badIndep.review.independent.dimensions.D1.evidence_turns = [2]
  assert.equal(validateDetail(badIndep, id), false)

  const badDraft = structuredClone({ ...detail, turns: [turn, unansweredTurn2], review: saved })
  badDraft.review.independent_draft.dimensions.D1.evidence_turns = [2]
  assert.equal(validateDetail(badDraft, id), false)

  // (c) 3 turns where turn 1 is whitespace-only (not answered) and turns 2, 3 are answered:
  //     ai_pre_hitl with evidence_turns: [3] MUST be accepted (Set contains 3 even though answered count is 2),
  //     while evidence_turns: [1] MUST be rejected for both ai_pre_hitl and review.independent.
  const turns3 = [
    { ...turn, turn_index: 1, student_answer: '   \t\n ' },
    { ...turn, turn_id: turn2Id, turn_index: 2, student_answer: 'Answer 2' },
    { ...turn, turn_id: turn3Id, turn_index: 3, student_answer: 'Answer 3' },
  ]
  const validLocked = structuredClone({ ...detail, turns: turns3, review: locked, ai_pre_hitl: ai })
  for (const k of ['D1', 'D2', 'D3', 'D4', 'D5']) {
    validLocked.review.independent.dimensions[k].evidence_turns = [2]
    validLocked.ai_pre_hitl.dimensions[k].evidence_turns = [3]
  }
  assert.equal(validateDetail(validLocked, id), true)

  const badAiTurn1 = structuredClone(validLocked)
  badAiTurn1.ai_pre_hitl.dimensions.D1.evidence_turns = [1]
  assert.equal(validateDetail(badAiTurn1, id), false)

  const badIndepTurn1 = structuredClone(validLocked)
  badIndepTurn1.review.independent.dimensions.D1.evidence_turns = [1]
  assert.equal(validateDetail(badIndepTurn1, id), false)
})

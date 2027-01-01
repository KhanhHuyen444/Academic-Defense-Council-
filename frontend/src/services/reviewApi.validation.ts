import type { AIAssessment, FinalAssessment } from '@/features/review/review.types'
import type { Comparison, LecturerDetail, LecturerSummary, Mutations, PublishedResult, ReviewRecord } from './reviewApi.types'
import { ApiError } from './apiError'

type Obj = Record<string, unknown>
export function shape(v: unknown, required: string, optional = ''): v is Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const keys = required.split(' ')
  const allowed = keys.concat(optional ? optional.split(' ') : [])
  return keys.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => allowed.includes(k))
}

function text(v: unknown): v is string {
  return typeof v === 'string' && !/[\0\uD800-\uDFFF]/u.test(v)
}
function name(v: unknown) { return text(v) && !!v.trim() }
export function uuid(v: unknown): v is string {
  return typeof v === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v)
    && v !== '00000000-0000-0000-0000-000000000000'
}
export function time(v: unknown): v is string {
  return text(v) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v)
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 19) === v.slice(0, 19)
}
function dates(v: Obj) {
  return time(v.started_at) && time(v.ended_at) && Date.parse(v.ended_at) >= Date.parse(v.started_at)
}
function integer(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 }
function positive(v: unknown): v is number { return integer(v) && v > 0 }
function identity(v: unknown) { return shape(v, 'id name') && uuid(v.id) && name(v.name) }
function session(v: Obj, id: string) {
  return uuid(v.session_id) && v.session_id.toLowerCase() === id.toLowerCase()
}
const base = 'session_id thesis_id condition status started_at ended_at thesis_title student'
const state = 'review_status independent_locked revision'
function completed(v: Obj) {
  return uuid(v.session_id) && uuid(v.thesis_id) && v.status === 'COMPLETED' && dates(v)
    && text(v.condition) && ['A','B','C'].includes(v.condition) && text(v.thesis_title) && identity(v.student)
}
function validState(v: Obj) {
  return integer(v.revision) && typeof v.independent_locked === 'boolean'
    && (v.review_status === 'PENDING' || v.review_status === 'NEEDS_REVIEW' ||
      (v.review_status === 'APPROVED' && v.independent_locked))
    && (v.revision > 0 || (v.review_status === 'PENDING' && !v.independent_locked))
}
export function list(v: unknown): v is { sessions: LecturerSummary[] } {
  return shape(v, 'sessions') && Array.isArray(v.sessions) &&
    v.sessions.every((s: unknown) => shape(s, base + ' ' + state) && completed(s) && validState(s))
}

function chunk(v: unknown) {
  return shape(v, 'chunk_id page_number snippet', 'score') && uuid(v.chunk_id) &&
    positive(v.page_number) && text(v.snippet) && (!('score' in v) || Number.isFinite(v.score))
}
export function transcript(turns: unknown): turns is LecturerDetail['turns'] {
  const ids = new Set<string>()
  return Array.isArray(turns) && turns.length > 0 && turns.every((v: unknown, i) => {
    if (!shape(v, 'turn_id turn_index agent_role strategy raw_ai_question evidence_chunks created_at',
      'student_answer input_mode') || !uuid(v.turn_id) || ids.has(v.turn_id.toLowerCase())) return false
    ids.add(v.turn_id.toLowerCase())
    return v.turn_index === i + 1 && time(v.created_at) && text(v.raw_ai_question) &&
      text(v.agent_role) && ['RESEARCH_AGENT','METHOD_AGENT','CRITICAL_REVIEWER'].includes(v.agent_role) &&
      text(v.strategy) && ['OPENING','CLARIFY','PROBE','MOVE_ON'].includes(v.strategy) &&
      Array.isArray(v.evidence_chunks) && v.evidence_chunks.every(chunk) &&
      (('student_answer' in v || 'input_mode' in v)
        ? text(v.student_answer) && (v.input_mode === 'CHAT' || v.input_mode === 'VOICE')
        : i === turns.length - 1)
  })
}

const axes = ['D1','D2','D3','D4','D5'] as const
const ai = 'AI_PRE_HITL'
const independent = 'LECTURER_INDEPENDENT'
const final = 'FINAL_POST_HITL'
type TurnBound = number | Set<number>
function rubric(v: Obj, partial: boolean, allowed?: TurnBound) {
  const d = v.dimensions
  return text(v.overall_feedback) && shape(d, axes.join(' ')) && axes.every(k => {
    const row = d[k]
    return shape(row, 'score rationale evidence_turns') && text(row.rationale)
      && ((partial && row.score === null) || [1,2,3,4,'NE-O','NE-V'].some(s => s === row.score))
      && Array.isArray(row.evidence_turns)
      && row.evidence_turns.every((n: unknown) => positive(n) && (allowed === undefined
        ? true
        : allowed instanceof Set ? allowed.has(n) : n <= allowed))
      && new Set(row.evidence_turns).size === row.evidence_turns.length
  })
}
function assessment(v: unknown, id: string, type: string, allowed?: TurnBound, published = false) {
  return shape(v, 'session_id scorer_type dimensions overall_feedback',
    type === final && !published ? 'override_reason' : '') &&
    session(v, id) && v.scorer_type === type && rubric(v, false, allowed) &&
    (!('override_reason' in v) || text(v.override_reason))
}
function draft(v: unknown) {
  return shape(v, 'comment override_reason') && text(v.comment) && text(v.override_reason)
}
function partial(v: unknown, allowed?: TurnBound) {
  return shape(v, 'dimensions overall_feedback') && rubric(v, true, allowed)
}
export function justified(f: FinalAssessment, a: AIAssessment) {
  return !!f.override_reason?.trim() || axes.every(k => f.dimensions[k].score === a.dimensions[k].score)
}
export function record(v: unknown, id: string, allowed?: TurnBound): v is ReviewRecord {
  if (!shape(v, state + ' session_id updated_at draft independent review_reason final_post_hitl lecturer approved_at',
    'independent_draft') || !session(v, id) || !validState(v) || !draft(v.draft)) return false
  if (v.revision === 0) {
    if (v.updated_at !== null || v.independent !== null || 'independent_draft' in v ||
      !shape(v.draft, 'comment override_reason') || v.draft.comment !== '' || v.draft.override_reason !== '') return false
  } else if (!time(v.updated_at)) return false
  if (v.review_reason !== null && (v.review_status !== 'NEEDS_REVIEW' || !name(v.review_reason))) return false
  if ('independent_draft' in v && (v.independent !== null || !partial(v.independent_draft, allowed))) return false
  if (v.independent === null ? v.independent_locked : !assessment(v.independent, id, independent, allowed)) return false
  return v.review_status === 'APPROVED'
    ? identity(v.lecturer) && time(v.approved_at) && assessment(v.final_post_hitl, id, final, allowed)
    : v.lecturer === null && v.approved_at === null && v.final_post_hitl === null
}

export function answeredTurnIndices(turns: readonly { turn_index: number; student_answer?: string | null }[]): Set<number> {
  return new Set(
    turns
      .filter(t => typeof t.student_answer === 'string' && t.student_answer.trim().length > 0)
      .map(t => t.turn_index),
  )
}

export function detail(v: unknown, id: string): v is LecturerDetail {
  if (!shape(v, base + ' current_turn_id turns ai_public ai_pre_hitl review') || !completed(v) ||
    !session(v, id) || v.current_turn_id !== null || v.ai_public !== false || !transcript(v.turns)) return false
  const answered = answeredTurnIndices(v.turns)
  if (!record(v.review, id, answered)) return false
  if (v.ai_pre_hitl === null) return v.review.review_status !== 'APPROVED'
  return v.review.independent_locked && answered.size > 0 && validAI(v.ai_pre_hitl, id, answered)
    && (!v.review.final_post_hitl || justified(v.review.final_post_hitl, v.ai_pre_hitl))
}
function validAI(v: unknown, id: string, allowed?: TurnBound): v is AIAssessment {
  return assessment(v, id, ai, allowed)
}
function validFinal(v: unknown, id: string): v is FinalAssessment {
  return assessment(v, id, final)
}
export function comparison(v: unknown, id: string): v is Comparison {
  return shape(v, 'session_id revision independent ai_pre_hitl final_post_hitl') && session(v, id)
    && positive(v.revision) && assessment(v.independent, id, independent) && validAI(v.ai_pre_hitl, id)
    && (v.final_post_hitl === null || (validFinal(v.final_post_hitl, id) && justified(v.final_post_hitl, v.ai_pre_hitl)))
}

// Reject private keys at every level, including final.override_reason.
export function result(v: unknown, id: string, allowed?: TurnBound): v is PublishedResult {
  return shape(v, 'session_id thesis_title student_name started_at ended_at turn_count review_status ai_visible ai_pre_hitl published')
    && session(v, id) && text(v.thesis_title) && text(v.student_name) && dates(v) && positive(v.turn_count)
    && v.review_status === 'APPROVED' && v.ai_visible === false && v.ai_pre_hitl === null
    && shape(v.published, 'assessment lecturer_name approved_at') && name(v.published.lecturer_name)
    && time(v.published.approved_at) && assessment(v.published.assessment, id, final, allowed ?? v.turn_count, true)
}

export function encode(action: keyof Mutations, id: string, v: unknown) {
  const allowed = { draft: 'draft independent independent_draft', lock: 'assessment', review: 'action reason', approve: 'final' }
  if (!shape(v, 'revision', allowed[action]) || !integer(v.revision)) throw new ApiError('INVALID_REQUEST')
  switch (action) {
    case 'draft':
      if (Object.keys(v).length < 2 || ('independent' in v && 'independent_draft' in v)) throw new ApiError('INVALID_REQUEST')
      if (('draft' in v && !draft(v.draft)) || ('independent_draft' in v && !partial(v.independent_draft)))
        throw new ApiError('INVALID_DRAFT')
      if ('independent' in v && !assessment(v.independent, id, independent)) throw new ApiError('INVALID_ASSESSMENT')
      break
    case 'lock':
      if ('assessment' in v && !assessment(v.assessment, id, independent)) throw new ApiError('INVALID_ASSESSMENT')
      break
    case 'review':
      if (v.action === 'REQUEST_REVIEW' ? !text(v.reason) : v.action !== 'RESUME' || 'reason' in v)
        throw new ApiError('INVALID_REVIEW_ACTION')
      break
    case 'approve':
      if (!validFinal(v.final, id)) throw new ApiError('INVALID_ASSESSMENT')
  }
  const body = JSON.stringify(v)
  if (new TextEncoder().encode(body).length > 128 * 1024) throw new ApiError('REQUEST_TOO_LARGE')
  return body
}

import type { Rubric3Assessment, ScorerType, UserRole } from '@/types/contract'
import type { ReviewSession, ReviewRecord, ReviewAction, StudentReviewResult, LecturerIdentity, IndependentDraft } from './review.types'

export const dimensions = ['D1', 'D2', 'D3', 'D4', 'D5'] as const
export const scoreOptions = [1, 2, 3, 4, 'NE-O', 'NE-V'] as const

export function shape(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
}

export function validAssessment<T extends ScorerType>(value: unknown, s: ReviewSession, type: T):
  value is Rubric3Assessment & { scorer_type: T } {
  const keys = ['session_id', 'scorer_type', 'dimensions', 'overall_feedback']
  if (type === 'FINAL_POST_HITL' && shape(value, [...keys, 'override_reason'])) {
    if (typeof value.override_reason !== 'string') return false
    keys.push('override_reason')
  }
  if (!shape(value, keys) || value.session_id !== s.session_id || value.scorer_type !== type ||
      typeof value.overall_feedback !== 'string') return false
  return validDimensions(value.dimensions, s, false)
}

export function validIndependentDraft(value: unknown, s: ReviewSession): value is IndependentDraft {
  return shape(value, ['dimensions', 'overall_feedback']) && typeof value.overall_feedback === 'string' &&
    validDimensions(value.dimensions, s, true)
}

function validDimensions(scores: unknown, s: ReviewSession, allowMissing: boolean) {
  return shape(scores, [...dimensions]) && dimensions.every(key => {
    const d = scores[key]
    return shape(d, ['score', 'evidence_turns', 'rationale']) &&
      ((allowMissing && d.score === null) || scoreOptions.some(score => score === d.score)) &&
      typeof d.rationale === 'string' && Array.isArray(d.evidence_turns) &&
      d.evidence_turns.every(i => s.turns.some(t => t.turn_index === i)) &&
      new Set(d.evidence_turns).size === d.evidence_turns.length
  })
}

export function initialReview(s: ReviewSession, reason: string | null = null): ReviewRecord {
  return {
    session_id: s.session_id, review_status: reason ? 'NEEDS_REVIEW' : 'PENDING',
    draft: { comment: '', override_reason: '' }, independent: null, independent_locked: false,
    review_reason: reason, final_post_hitl: null, lecturer: null, approved_at: null,
    updated_at: null, revision: 0,
  }
}

export function canEdit(r: ReviewRecord) {
  return r.review_status !== 'APPROVED'
}

function match(s: ReviewSession, r: ReviewRecord) {
  if (s.session_id !== r.session_id) throw new Error('Hồ sơ không khớp phiên.')
}

export function canViewAI(s: ReviewSession, r: ReviewRecord, role: UserRole) {
  match(s, r)
  return role === 'STUDENT' ? s.ai_public : r.independent_locked &&
    validAssessment(r.independent, s, 'LECTURER_INDEPENDENT')
}

export function lecturerView(s: ReviewSession, r: ReviewRecord) {
  const visible = canViewAI(s, r, 'LECTURER')
  return structuredClone({ ...s, ai_pre_hitl: visible ? s.ai_pre_hitl : null, review: r })
}

// Explicit allowlist: never spread the private record or final override reason.
export function resultView(s: ReviewSession, r: ReviewRecord, role: UserRole): StudentReviewResult {
  const visible = canViewAI(s, r, role)
  const final = r.final_post_hitl
  return structuredClone({
    session_id: s.session_id, thesis_title: s.thesis_title, ended_at: s.ended_at,
    student_name: s.student?.name ?? '', started_at: s.started_at, turn_count: s.turns.length,
    ai_visible: visible,
    review_status: r.review_status, ai_pre_hitl: visible ? s.ai_pre_hitl : null,
    published: r.review_status === 'APPROVED' && final && r.lecturer && r.approved_at ? {
      assessment: {
        session_id: s.session_id, scorer_type: final.scorer_type,
        dimensions: final.dimensions, overall_feedback: final.overall_feedback,
      },
      lecturer_name: r.lecturer.name, approved_at: r.approved_at,
    } : null,
  })
}

function identity(value: unknown): value is LecturerIdentity {
  return shape(value, ['id', 'name']) && typeof value.id === 'string' && !!value.id.trim() &&
    typeof value.name === 'string' && !!value.name.trim()
}

// §5: an override is a change to AI rubric scores, not a change of wording.
export function approvalIssues(s: ReviewSession, r: ReviewRecord, final: unknown, lecturer: unknown) {
  const issues: string[] = []
  if (s.session_id !== r.session_id) issues.push('Hồ sơ không khớp phiên.')
  if (!canEdit(r)) issues.push('Hồ sơ đã duyệt.')
  if (r.review_status === 'NEEDS_REVIEW') issues.push('Hãy mở lại hồ sơ cần xem lại.')
  if (!r.independent_locked || !validAssessment(r.independent, s, 'LECTURER_INDEPENDENT'))
    return [...issues, 'Chưa khóa đánh giá độc lập hợp lệ.']
  const ai = s.ai_pre_hitl
  if (!validAssessment(ai, s, 'AI_PRE_HITL')) issues.push('Thiếu đánh giá AI hợp lệ để đối chiếu.')
  if (!identity(lecturer)) issues.push('Thiếu thông tin giảng viên.')
  if (!validAssessment(final, s, 'FINAL_POST_HITL')) issues.push('Thiếu hoặc sai dữ liệu đánh giá cuối.')
  else if (validAssessment(ai, s, 'AI_PRE_HITL') &&
    dimensions.some(k => ai.dimensions[k].score !== final.dimensions[k].score) &&
    !final.override_reason?.trim()) issues.push('Cần lý do hiệu chỉnh điểm.')
  return issues
}

export function transition(s: ReviewSession, r: ReviewRecord, action: ReviewAction, now: string): ReviewRecord {
  match(s, r)
  if (!canEdit(r)) throw new Error('Hồ sơ đã duyệt.')
  const next = structuredClone({ ...r, updated_at: now, revision: r.revision + 1 })
  switch (action.type) {
    case 'draft':
      next.draft = structuredClone(action.draft)
      break
    case 'independent-draft':
      if (r.independent_locked || !validIndependentDraft(action.draft, s))
        throw new Error('Không thể lưu nháp đánh giá độc lập.')
      next.independent_draft = structuredClone(action.draft)
      next.independent = null
      break
    case 'independent':
    case 'lock': {
      if (r.independent_locked) throw new Error('Đánh giá độc lập đã khóa.')
      const assessment = action.type === 'lock' ? action.assessment ?? r.independent : action.assessment
      if (!validAssessment(assessment, s, 'LECTURER_INDEPENDENT'))
        throw new Error('Đánh giá độc lập không hợp lệ.')
      next.independent = structuredClone(assessment)
      delete next.independent_draft
      next.independent_locked = action.type === 'lock'
      break
    }
    case 'request':
      next.review_status = 'NEEDS_REVIEW'
      next.review_reason = action.reason.trim() || null
      break
    case 'resume':
      next.review_status = 'PENDING'
      next.review_reason = null
      break
    case 'approve': {
      const errors = approvalIssues(s, r, action.final, action.lecturer)
      if (errors.length) throw new Error(errors.join(' '))
      next.review_status = 'APPROVED'
      next.final_post_hitl = structuredClone(action.final)
      next.lecturer = structuredClone(action.lecturer)
      next.approved_at = now
      break
    }
  }
  return next
}

export function selectSession(sessions: ReviewSession[], params: URLSearchParams) {
  const ids = params.getAll('sessionId')
  if (!ids.length) return sessions.slice().sort((a, b) => b.ended_at.localeCompare(a.ended_at))[0] ?? null
  return ids.length === 1 ? sessions.find(s => s.session_id === ids[0].toLowerCase()) ?? null : null
}

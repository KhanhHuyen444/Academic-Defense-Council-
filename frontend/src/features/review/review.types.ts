import type { Transcript } from '@/types/api'
import type { DefenseTurn, EvidenceChunk, Rubric3Assessment, ScorerType } from '@/types/contract'

export type ReviewStatus = 'PENDING' | 'NEEDS_REVIEW' | 'APPROVED'
export type ReviewCitation = EvidenceChunk
export type ReviewTurn = DefenseTurn
type Assessment<T extends ScorerType> = Omit<Rubric3Assessment, 'scorer_type' | 'override_reason'> & {
  scorer_type: T
}
export type AIAssessment = Assessment<'AI_PRE_HITL'>
export type IndependentAssessment = Assessment<'LECTURER_INDEPENDENT'>
export type DimensionCode = keyof IndependentAssessment['dimensions']
type DraftDimension = Omit<IndependentAssessment['dimensions'][DimensionCode], 'score'> & {
  score: IndependentAssessment['dimensions'][DimensionCode]['score'] | null
}
export interface IndependentDraft {
  dimensions: Record<DimensionCode, DraftDimension>
  overall_feedback: string
}
export type FinalAssessment = Assessment<'FINAL_POST_HITL'> & { override_reason?: string }

export interface ReviewSession extends Transcript {
  status: 'COMPLETED'
  ended_at: string
  current_turn_id: null
  thesis_title: string
  student: { id: string; name: string }
  readonly ai_pre_hitl: AIAssessment | null
  ai_public: boolean
}

export interface LecturerIdentity { id: string; name: string }
export interface LecturerDraft { comment: string; override_reason: string }
export interface ReviewRecord {
  session_id: string
  review_status: ReviewStatus
  draft: LecturerDraft
  independent: IndependentAssessment | null
  independent_draft?: IndependentDraft
  independent_locked: boolean
  review_reason: string | null
  final_post_hitl: FinalAssessment | null
  lecturer: LecturerIdentity | null
  approved_at: string | null
  updated_at: string | null
  revision: number
}

export interface ReviewStorageEnvelope { version: 1; record: ReviewRecord }

export type ReviewAction =
  | { type: 'draft'; draft: LecturerDraft }
  | { type: 'independent'; assessment: IndependentAssessment }
  | { type: 'independent-draft'; draft: IndependentDraft }
  | { type: 'lock'; assessment?: IndependentAssessment }
  | { type: 'request'; reason: string }
  | { type: 'resume' }
  | { type: 'approve'; final: FinalAssessment; lecturer: LecturerIdentity }

export interface StudentReviewResult {
  student_name: string
  started_at: string
  turn_count: number
  ai_visible: boolean
  session_id: string
  thesis_title: string
  ended_at: string
  review_status: ReviewStatus
  ai_pre_hitl: AIAssessment | null
  published: null | {
    assessment: Omit<FinalAssessment, 'override_reason'>
    lecturer_name: string
    approved_at: string
  }
}

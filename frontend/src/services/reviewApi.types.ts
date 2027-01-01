import type { SessionSummary } from '@/types/api'
import type {
  AIAssessment, IndependentAssessment, IndependentDraft, LecturerDraft, FinalAssessment,
  LecturerIdentity, ReviewRecord, ReviewSession, ReviewStatus, StudentReviewResult,
} from '@/features/review/review.types'

export type { ReviewRecord }
export type LecturerSummary = Readonly<SessionSummary & {
  status: 'COMPLETED'
  ended_at: string
  student: LecturerIdentity
  thesis_title: string
  review_status: ReviewStatus
  independent_locked: boolean
  revision: number
}>
export type LecturerDetail = Readonly<ReviewSession & { ai_public: false; review: ReviewRecord }>
export type Comparison = Readonly<{
  session_id: string
  revision: number
  independent: IndependentAssessment
  ai_pre_hitl: AIAssessment
  final_post_hitl: FinalAssessment | null
}>
export type PublishedResult = Readonly<StudentReviewResult & {
  review_status: 'APPROVED'
  ai_visible: false
  ai_pre_hitl: null
  published: NonNullable<StudentReviewResult['published']>
}>

export type SaveDraftRequest = { revision: number } & (
  | { draft: LecturerDraft; independent?: never; independent_draft?: never }
  | { draft?: LecturerDraft; independent: IndependentAssessment; independent_draft?: never }
  | { draft?: LecturerDraft; independent?: never; independent_draft: IndependentDraft }
)
export type LockRequest = { revision: number; assessment?: IndependentAssessment }
export type ReviewRequest = { revision: number } & (
  | { action: 'REQUEST_REVIEW'; reason: string }
  | { action: 'RESUME'; reason?: never }
)
export type ApproveRequest = { revision: number; final: FinalAssessment }
export interface Mutations {
  draft: SaveDraftRequest
  lock: LockRequest
  review: ReviewRequest
  approve: ApproveRequest
}

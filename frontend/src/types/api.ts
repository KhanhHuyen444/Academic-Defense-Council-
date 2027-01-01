import type { DefenseTurn, DomainContext, ExperimentCondition } from './contract'

export type DocumentStatus = 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED'
export type SessionStatus = 'ACTIVE' | 'COMPLETED' | 'FAILED_SYSTEM'
export interface UploadDocument { thesis_id: string; status: DocumentStatus }
export interface DocumentInfo extends UploadDocument {
  total_pages: number | null
  domain_context: DomainContext | null
}
export interface SessionSummary {
  session_id: string
  thesis_id: string
  condition: ExperimentCondition
  status: SessionStatus
  started_at: string
  ended_at: string | null
}
export interface SessionListItem extends SessionSummary {
  thesis_title?: string
  turn_count?: number
}
export interface ListSessionsResponse {
  sessions: Array<SessionSummary & { thesis_title: string; turn_count: number }>
}
export type PendingTurn = DefenseTurn & { student_answer?: never; input_mode?: never }
export type AnsweredTurn = Required<DefenseTurn>
export type Answer = Pick<AnsweredTurn, 'turn_id' | 'student_answer' | 'input_mode'>
export interface Transcript extends SessionSummary {
  current_turn_id: string | null
  turns: DefenseTurn[]
}
export interface TurnResult {
  session_id: string
  status: SessionStatus
  answered_turn: AnsweredTurn
  next_turn: PendingTurn | null
}
export interface Api {
  uploadDocument(body: { file: File; title: string }, progress?: (percent: number) => void, signal?: AbortSignal): Promise<UploadDocument>
  getDocumentStatus(thesisId: string, signal?: AbortSignal): Promise<DocumentInfo>
  createSession(body: { thesis_id: string }, signal?: AbortSignal): Promise<SessionSummary & { current_turn: PendingTurn }>
  submitTurn(sessionId: string, body: Answer, signal?: AbortSignal): Promise<TurnResult>
  getSession(sessionId: string, signal?: AbortSignal): Promise<Transcript>
  endSession(sessionId: string, body?: Record<string, never>, signal?: AbortSignal): Promise<SessionSummary>
  getRecentSessions(): Promise<SessionListItem[]>
}

import type { ExperimentCondition, SessionStatus } from '@prisma/client';
import type { AgentRole, InputMode, QuestionStrategy } from '../types/session.js';

export interface CreateSessionRequest { thesis_id: string }
export interface GetSessionRequest { sessionId: string }
export interface SubmitTurnRequest extends GetSessionRequest {
  body: { turn_id: string; student_answer: string; input_mode: InputMode };
}
export interface EndSessionRequest extends GetSessionRequest { body: Record<string, never> }

export interface SessionSummary {
  session_id: string;
  thesis_id: string;
  condition: ExperimentCondition;
  status: SessionStatus;
  started_at: string;
  ended_at: string | null;
}

export interface EvidenceChunk {
  chunk_id: string;
  page_number: number;
  snippet: string;
  score?: number;
}

interface Question {
  turn_id: string;
  turn_index: number;
  agent_role: AgentRole;
  strategy: QuestionStrategy;
  raw_ai_question: string;
  evidence_chunks: EvidenceChunk[];
  created_at: string;
}
export type PendingTurn = Question & { student_answer?: never; input_mode?: never };
export type AnsweredTurn = Question & { student_answer: string; input_mode: InputMode };
export type DefenseTurn = PendingTurn | AnsweredTurn;

export interface CreateSessionResponse extends SessionSummary { current_turn: PendingTurn }
export interface SubmitTurnResponse {
  session_id: string;
  status: SessionStatus;
  answered_turn: AnsweredTurn;
  next_turn: PendingTurn | null;
}
export interface GetSessionResponse extends SessionSummary {
  current_turn_id: string | null;
  turns: DefenseTurn[];
}
export type EndSessionResponse = SessionSummary;

export interface SessionListItem extends SessionSummary {
  thesis_title: string;
  turn_count: number;
}
export interface ListSessionsResponse {
  sessions: SessionListItem[];
}

import {
  createDefenseApiClient,
  DefenseApiError,
  type DefenseTechLogRecord,
} from '../clients/defenseApiClient.js';
import type { AiProviderProvenance } from '../types/session.js';
import { SessionError, SessionMetadataError } from '../types/sessionError.js';
import type { NextContext, OpeningContext, Question, QuestionProvider } from './questionProvider.js';

export type DefenseClient = ReturnType<typeof createDefenseApiClient>;

export interface AiFailureEvent {
  sessionId: string;
  phase: 'opening' | 'next';
  code: DefenseApiError['code'];
  httpStatus?: number;
  errorCode?: DefenseApiError['errorCode'];
  techLogs: DefenseTechLogRecord[];
}

export interface AiQuestionProviderOptions {
  client?: DefenseClient;
  onFailure?: (event: AiFailureEvent) => void;
}

function mapDefenseError(error: DefenseApiError): SessionError {
  const logs = error.techLogs.length > 0 ? [...error.techLogs] : undefined;
  if (
    error.code === 'TIMEOUT' ||
    error.httpStatus === 504 ||
    error.errorCode === 'LLM_TIMEOUT'
  ) {
    return new SessionError('QUESTION_PROVIDER_TIMEOUT', logs);
  }
  if (
    error.code === 'NETWORK_ERROR' ||
    error.code === 'CONFIGURATION_ERROR' ||
    error.httpStatus === 429 ||
    error.httpStatus === 503 ||
    error.errorCode === 'LLM_RATE_LIMIT' ||
    error.errorCode === 'LLM_UNAVAILABLE' ||
    error.errorCode === 'LLM_PROVIDER_MISCONFIGURED' ||
    error.errorCode === 'RAG_RETRIEVAL_UNAVAILABLE'
  ) {
    return new SessionError('QUESTION_PROVIDER_UNAVAILABLE', logs);
  }
  return new SessionError('QUESTION_PROVIDER_ERROR', logs);
}

export class AiQuestionProvider implements QuestionProvider {
  readonly provenance: Readonly<AiProviderProvenance> = Object.freeze({
    mode: 'AI',
    version: 'ai-defense-v1',
  });

  private readonly client: DefenseClient;
  private readonly onFailure?: (event: AiFailureEvent) => void;

  constructor(options: AiQuestionProviderOptions = {}) {
    this.client = options.client ?? createDefenseApiClient();
    this.onFailure = options.onFailure;
  }

  private reportFailure(sessionId: string, phase: 'opening' | 'next', error: DefenseApiError): void {
    if (!this.onFailure) return;
    try {
      this.onFailure({
        sessionId,
        phase,
        code: error.code,
        httpStatus: error.httpStatus,
        errorCode: error.errorCode,
        techLogs: [...error.techLogs],
      });
    } catch {
      // Telemetry callbacks must never alter the mapped error.
    }
  }

  async opening(context: OpeningContext): Promise<Question> {
    if (!context.domain_context || context.condition !== 'C') {
      throw new SessionMetadataError();
    }
    try {
      const response = await this.client.startDefense({
        session_id: context.session_id,
        thesis_id: context.thesis_id,
        condition: 'C',
        max_followups_per_topic: context.max_followups_per_topic ?? 3,
        domain_context: context.domain_context,
      });
      return {
        turn_id: response.turn_id,
        agent_role: response.agent_role,
        strategy: response.strategy,
        raw_ai_question: response.raw_ai_question,
        evidence_chunks: response.evidence_chunks.map(chunk => ({ ...chunk })),
        state_snapshot: response.state_snapshot,
        tech_log: response.tech_log,
        tech_logs: response.tech_logs,
      };
    } catch (error) {
      if (error instanceof DefenseApiError) {
        this.reportFailure(context.session_id, 'opening', error);
        throw mapDefenseError(error);
      }
      throw new SessionError('INTERNAL_ERROR');
    }
  }

  async next(context: NextContext): Promise<Question> {
    if (!context.student_answer || !context.input_mode || !context.state_snapshot) {
      throw new SessionMetadataError();
    }
    try {
      const response = await this.client.respondDefense({
        session_id: context.session_id,
        thesis_id: context.thesis_id,
        turn_id: context.current_turn_id,
        student_answer: context.student_answer,
        input_mode: context.input_mode,
        state_snapshot: context.state_snapshot,
      });
      return {
        turn_id: response.next_turn_id,
        agent_role: response.agent_role,
        strategy: response.strategy,
        raw_ai_question: response.raw_ai_question,
        evidence_chunks: response.evidence_chunks.map(chunk => ({ ...chunk })),
        state_snapshot: response.state_snapshot,
        answer_assessment: response.answer_assessment,
        tech_log: response.tech_log,
        tech_logs: response.tech_logs,
      };
    } catch (error) {
      if (error instanceof DefenseApiError) {
        this.reportFailure(context.session_id, 'next', error);
        throw mapDefenseError(error);
      }
      throw new SessionError('INTERNAL_ERROR');
    }
  }
}

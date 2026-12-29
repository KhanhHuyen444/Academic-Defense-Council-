import {
  ANSWER_ASSESSMENTS,
  type AnswerAssessment,
  type DefenseStateSnapshot,
  type DefenseTechLog,
  type DefenseTechLogRecord,
} from '../clients/defenseApiClient.js';
import type { DomainContextDto } from '../dto/documentDto.js';
import type { EvidenceChunk } from '../dto/sessionDto.js';
import { agents, strategies, type AgentRole, type InputMode, type ProviderProvenance,
  type QuestionStrategy, type SessionEnvelope } from '../types/session.js';
import { SessionError } from '../types/sessionError.js';
import { isRecord } from '../utils/sessionValidation.js';
import { isValidUuid } from '../utils/validation.js';

type State = SessionEnvelope['state'];
export type OpeningContext = Readonly<Pick<State, 'session_id' | 'thesis_id' | 'condition'> & {
  max_followups_per_topic?: number;
  domain_context?: DomainContextDto;
}>;
// Mock-v1 uses only the validated pending snapshot; AI provider also receives answer, mode & state_snapshot.
export type NextContext = Readonly<State & {
  current_turn_id: string;
  student_answer?: string;
  input_mode?: InputMode;
  state_snapshot?: DefenseStateSnapshot;
}>;

export interface Question {
  agent_role: AgentRole;
  strategy: QuestionStrategy;
  raw_ai_question: string;
  evidence_chunks: EvidenceChunk[];
  turn_id?: string;
  state_snapshot?: DefenseStateSnapshot;
  answer_assessment?: AnswerAssessment;
  tech_log?: DefenseTechLog;
  tech_logs?: DefenseTechLogRecord[];
}

export interface QuestionProvider {
  readonly provenance: Readonly<ProviderProvenance>;
  opening(context: OpeningContext): Promise<Question>;
  next(context: NextContext): Promise<Question>;
}

const keys = ['agent_role', 'strategy', 'raw_ai_question', 'evidence_chunks'];

export function validateMockQuestion(value: unknown, phase: 'opening' | 'next'): Question {
  if (!isRecord(value) || Reflect.ownKeys(value).length !== keys.length ||
      !keys.every(key => Object.hasOwn(value, key))) {
    throw new SessionError('QUESTION_PROVIDER_ERROR');
  }
  const agent_role = agents.find(role => role === value.agent_role);
  const strategy = strategies.find(item => item === value.strategy);
  const { raw_ai_question, evidence_chunks } = value;
  if (!agent_role || !strategy || (phase === 'opening' && strategy !== 'OPENING') ||
      typeof raw_ai_question !== 'string' || !raw_ai_question.startsWith('[DEMO]') ||
      !raw_ai_question.slice('[DEMO]'.length).trim() || /[\0\uD800-\uDFFF]/u.test(raw_ai_question) ||
      !Array.isArray(evidence_chunks) || evidence_chunks.length !== 0) {
    throw new SessionError('QUESTION_PROVIDER_ERROR');
  }
  return { agent_role, strategy, raw_ai_question, evidence_chunks: [...evidence_chunks] };
}

export function validateAiQuestion(value: unknown, phase: 'opening' | 'next'): Question {
  if (!isRecord(value)) throw new SessionError('QUESTION_PROVIDER_ERROR');
  const agent_role = agents.find(role => role === value.agent_role);
  const strategy = strategies.find(item => item === value.strategy);
  const { raw_ai_question, evidence_chunks, turn_id, state_snapshot, answer_assessment, tech_log, tech_logs } = value;
  if (!agent_role || !strategy || (phase === 'opening' && strategy !== 'OPENING') ||
      typeof raw_ai_question !== 'string' || !raw_ai_question.trim() ||
      /[\0\uD800-\uDFFF]/u.test(raw_ai_question) || !isValidUuid(turn_id) ||
      !Array.isArray(evidence_chunks) || !isRecord(state_snapshot) ||
      !isRecord(tech_log) || !Array.isArray(tech_logs)) {
    throw new SessionError('QUESTION_PROVIDER_ERROR');
  }
  if (
    phase === 'next' &&
    (typeof answer_assessment !== 'string' ||
      !(ANSWER_ASSESSMENTS as readonly string[]).includes(answer_assessment))
  ) {
    throw new SessionError('QUESTION_PROVIDER_ERROR');
  }
  const normalizedChunks: EvidenceChunk[] = [];
  for (const item of evidence_chunks) {
    if (!isRecord(item) || !isValidUuid(item.chunk_id) ||
        typeof item.page_number !== 'number' || !Number.isSafeInteger(item.page_number) ||
        item.page_number < 1 || typeof item.snippet !== 'string' || !item.snippet.trim()) {
      throw new SessionError('QUESTION_PROVIDER_ERROR');
    }
    normalizedChunks.push({
      chunk_id: item.chunk_id,
      page_number: item.page_number,
      snippet: item.snippet.trim(),
    });
  }
  return {
    agent_role,
    strategy,
    raw_ai_question,
    evidence_chunks: normalizedChunks,
    turn_id,
    state_snapshot: state_snapshot as unknown as DefenseStateSnapshot,
    ...(phase === 'next' ? { answer_assessment: answer_assessment as AnswerAssessment } : {}),
    tech_log: tech_log as unknown as DefenseTechLog,
    tech_logs: [...(tech_logs as DefenseTechLogRecord[])],
  };
}

// One attempt. Keep only provider-specific classifications, never trust arbitrary codes.
export async function requestQuestion(
  provider: QuestionProvider,
  request: { phase: 'opening'; context: OpeningContext } | { phase: 'next'; context: NextContext },
): Promise<Question> {
  try {
    const output = request.phase === 'opening'
      ? await provider.opening(request.context)
      : await provider.next(request.context);
    return provider.provenance?.mode === 'AI'
      ? validateAiQuestion(output, request.phase)
      : validateMockQuestion(output, request.phase);
  } catch (error) {
    if (error instanceof SessionError && (error.code === 'QUESTION_PROVIDER_ERROR' ||
        error.code === 'QUESTION_PROVIDER_UNAVAILABLE' || error.code === 'QUESTION_PROVIDER_TIMEOUT')) {
      throw new SessionError(error.code, error.techLogs);
    }
    throw new SessionError('INTERNAL_ERROR');
  }
}

import type { EvidenceChunk } from '../dto/sessionDto.js';
import { agents, strategies, type AgentRole, type ProviderProvenance,
  type QuestionStrategy, type SessionEnvelope } from '../types/session.js';
import { SessionError } from '../types/sessionError.js';
import { isRecord } from '../utils/sessionValidation.js';

type State = SessionEnvelope['state'];
export type OpeningContext = Readonly<Pick<State, 'session_id' | 'thesis_id' | 'condition'>>;
// Only the validated pending snapshot is needed by mock-v1. No transcript or answer copy.
export type NextContext = Readonly<State & { current_turn_id: string }>;

export interface Question {
  agent_role: AgentRole;
  strategy: QuestionStrategy;
  raw_ai_question: string;
  evidence_chunks: EvidenceChunk[];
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

// One attempt. Keep only provider-specific classifications, never trust arbitrary codes.
export async function requestQuestion(
  provider: QuestionProvider,
  request: { phase: 'opening'; context: OpeningContext } | { phase: 'next'; context: NextContext },
): Promise<Question> {
  try {
    const output = request.phase === 'opening'
      ? await provider.opening(request.context)
      : await provider.next(request.context);
    return validateMockQuestion(output, request.phase);
  } catch (error) {
    if (error instanceof SessionError && (error.code === 'QUESTION_PROVIDER_ERROR' ||
        error.code === 'QUESTION_PROVIDER_UNAVAILABLE' || error.code === 'QUESTION_PROVIDER_TIMEOUT')) {
      throw new SessionError(error.code);
    }
    throw new SessionError('INTERNAL_ERROR');
  }
}

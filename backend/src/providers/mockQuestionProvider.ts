import type { ProviderProvenance } from '../types/session.js';
import { SessionMetadataError } from '../types/sessionError.js';
import type { NextContext, OpeningContext, Question, QuestionProvider } from './questionProvider.js';

// Versioned technical fixtures only. No retrieval, assessment or adaptive routing.
const followups = [
  { strategy: 'CLARIFY', raw_ai_question: '[DEMO] Bạn có thể làm rõ một thuật ngữ trong đề tài không?' },
  { strategy: 'PROBE', raw_ai_question: '[DEMO] Bạn sẽ kiểm tra một giả định của đề tài bằng cách nào?' },
  { strategy: 'MOVE_ON', raw_ai_question: '[DEMO] Hãy nêu một hướng phát triển tiếp theo.' },
] as const;

export class MockQuestionProvider implements QuestionProvider {
  readonly provenance: Readonly<ProviderProvenance> = Object.freeze({ mode: 'MOCK', version: 'mock-v1' });

  async opening(_context: OpeningContext): Promise<Question> {
    return { agent_role: 'RESEARCH_AGENT', strategy: 'OPENING',
      raw_ai_question: '[DEMO] Mục tiêu chính của đề tài là gì?', evidence_chunks: [] };
  }

  async next(context: NextContext): Promise<Question> {
    const index = context.turn_index;
    if (!Number.isSafeInteger(index) || index < 1) throw new SessionMetadataError();
    const fixture = followups[(index - 1) % followups.length];
    return { agent_role: 'RESEARCH_AGENT', ...fixture, evidence_chunks: [] };
  }
}

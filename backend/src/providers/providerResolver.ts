import { SessionMetadataError } from '../types/sessionError.js';
import { inspectEnvelope } from '../utils/sessionStateValidation.js';
import { MockQuestionProvider } from './mockQuestionProvider.js';
import type { QuestionProvider } from './questionProvider.js';

// New sessions opt in explicitly. Never use this as a fallback for persisted sessions.
export function createMockProvider(): QuestionProvider {
  return new MockQuestionProvider();
}

// Structural resolution only. The service must also validate against the DB snapshot.
export function resolveQuestionProvider(rawEnvelope: unknown): QuestionProvider {
  const result = inspectEnvelope(rawEnvelope);
  if (result.kind !== 'VALID') throw new SessionMetadataError();
  const saved = result.envelope.provider;
  const provider = createMockProvider();
  if (saved.mode !== provider.provenance.mode || saved.version !== provider.provenance.version) {
    throw new SessionMetadataError();
  }
  return provider;
}

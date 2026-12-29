import { SessionError, SessionMetadataError } from '../types/sessionError.js';
import { inspectEnvelope } from '../utils/sessionStateValidation.js';
import { AiQuestionProvider, type AiQuestionProviderOptions } from './aiQuestionProvider.js';
import { MockQuestionProvider } from './mockQuestionProvider.js';
import type { QuestionProvider } from './questionProvider.js';

// New sessions opt in explicitly. Never use this as a fallback for persisted sessions.
export function createMockProvider(): QuestionProvider {
  return new MockQuestionProvider();
}

export function createAiProvider(options?: AiQuestionProviderOptions): QuestionProvider {
  return new AiQuestionProvider(options);
}

// Selects provider for NEW sessions based on DEFENSE_PROVIDER (MOCK default | AI).
// Never falls back silently on invalid values.
export function createOpeningProvider(
  mode = process.env.DEFENSE_PROVIDER,
  aiOptions?: AiQuestionProviderOptions,
): QuestionProvider {
  const normalized = (mode ?? '').trim().toUpperCase();
  if (!normalized || normalized === 'MOCK') return createMockProvider();
  if (normalized === 'AI') return createAiProvider(aiOptions);
  throw new SessionError('INTERNAL_ERROR');
}

// Structural resolution only. The service must also validate against the DB snapshot.
// Never falls back an AI session to MOCK or upgrades a MOCK session to AI.
export function resolveQuestionProvider(
  rawEnvelope: unknown,
  aiFactory: () => QuestionProvider = () => createAiProvider(),
): QuestionProvider {
  const result = inspectEnvelope(rawEnvelope);
  if (result.kind !== 'VALID') throw new SessionMetadataError();
  const saved = result.envelope.provider;
  if (saved.mode === 'MOCK' && saved.version === 'mock-v1') {
    return createMockProvider();
  }
  if (saved.mode === 'AI' && saved.version === 'ai-defense-v1') {
    return aiFactory();
  }
  throw new SessionMetadataError();
}

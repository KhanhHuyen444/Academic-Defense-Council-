import type { DefenseSession, DefenseTurn, ExperimentCondition } from '@prisma/client';
import type { DefenseStateSnapshot } from '../clients/defenseApiClient.js';

export const agents = ['RESEARCH_AGENT', 'METHOD_AGENT', 'CRITICAL_REVIEWER'] as const;
export const strategies = ['OPENING', 'CLARIFY', 'PROBE', 'MOVE_ON'] as const;
export type AgentRole = typeof agents[number];
export type QuestionStrategy = typeof strategies[number];
export type InputMode = 'CHAT' | 'VOICE';

export type SessionRow = Pick<DefenseSession,
  'id' | 'thesisId' | 'condition' | 'status' | 'startedAt' | 'endedAt'>;
export interface SessionSnapshot extends SessionRow {
  turns: readonly DefenseTurn[];
}
export interface SessionListRow extends SessionRow {
  document: { title: string };
  _count: { turns: number };
}

export interface MockProviderProvenance {
  mode: 'MOCK';
  version: 'mock-v1';
}

export interface AiProviderProvenance {
  mode: 'AI';
  version: 'ai-defense-v1';
}

export type ProviderProvenance = MockProviderProvenance | AiProviderProvenance;

export interface SessionEnvelopeState {
  session_id: string;
  thesis_id: string;
  condition: ExperimentCondition;
  turn_index: number;
  current_turn_id: string | null;
}

export interface MockSessionEnvelope {
  schema_version: 1;
  provider: MockProviderProvenance;
  revision: number;
  state: SessionEnvelopeState;
}

export interface SessionCatalogSnapshot {
  version: string;
  thesis_id: string;
  elements: string[];
}

export interface AiSessionEnvelope {
  schema_version: 1;
  provider: AiProviderProvenance;
  revision: number;
  state: SessionEnvelopeState;
  state_snapshot: DefenseStateSnapshot;
  catalog?: SessionCatalogSnapshot;
}

export type SessionEnvelope = MockSessionEnvelope | AiSessionEnvelope;

import type { DefenseSession, DefenseTurn, ExperimentCondition } from '@prisma/client';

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

export interface ProviderProvenance {
  mode: 'MOCK';
  version: 'mock-v1';
}

export interface SessionEnvelope {
  schema_version: 1;
  provider: ProviderProvenance;
  revision: number;
  state: {
    session_id: string;
    thesis_id: string;
    condition: ExperimentCondition;
    turn_index: number;
    current_turn_id: string | null;
  };
}

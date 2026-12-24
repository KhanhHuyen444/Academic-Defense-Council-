export type UserRole = 'STUDENT' | 'LECTURER';
export type ExperimentCondition = 'A' | 'B' | 'C';
export type AgentRole = 'RESEARCH_AGENT' | 'METHOD_AGENT' | 'CRITICAL_REVIEWER';
export type QuestionStrategy = 'OPENING' | 'CLARIFY' | 'PROBE' | 'MOVE_ON';
export type RubricScoreValue = 1 | 2 | 3 | 4 | 'NE-O' | 'NE-V';
export type ScorerType = 'AI_PRE_HITL' | 'LECTURER_INDEPENDENT' | 'FINAL_POST_HITL';

export interface DomainContext {
  thesis_id: string;
  field: string;
  topic: string;
  technologies: string[];
  methodology: string;
  key_objectives: string[];
  summary: string;
}

export interface EvidenceChunk {
  chunk_id: string;
  page_number: number;
  snippet: string;
  score?: number;
}

export interface DefenseTurn {
  turn_id: string;
  turn_index: number;
  agent_role: AgentRole;
  strategy: QuestionStrategy;
  raw_ai_question: string;
  student_answer?: string;
  input_mode?: 'CHAT' | 'VOICE';
  evidence_chunks: EvidenceChunk[];
  created_at: string;
}

export interface DimensionEvaluation {
  score: RubricScoreValue;
  evidence_turns: number[];
  rationale: string;
}

export interface Rubric3Assessment {
  session_id: string;
  scorer_type: ScorerType;
  dimensions: {
    D1: DimensionEvaluation;
    D2: DimensionEvaluation;
    D3: DimensionEvaluation;
    D4: DimensionEvaluation;
    D5: DimensionEvaluation;
  };
  overall_feedback: string;
  override_reason?: string;
}

import type { ScorerType } from '@prisma/client';
import { SessionError, type SessionErrorCode } from '../types/sessionError.js';
import { isRecord } from './sessionValidation.js';
import { isValidUuid } from './validation.js';

export function check(ok: unknown, code: SessionErrorCode = 'INTERNAL_ERROR'): asserts ok {
  if (!ok) throw new SessionError(code);
}
export function text(v: unknown): v is string {
  return typeof v === 'string' && !/[\0\uD800-\uDFFF]/u.test(v);
}
function shape(v: unknown, fields: string[]): v is Record<string, unknown> {
  return isRecord(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k));
}
export const dimensions = ['D1','D2','D3','D4','D5'] as const;
type Dimension = { score: 1 | 2 | 3 | 4 | 'NE-O' | 'NE-V'; evidence_turns: number[]; rationale: string };
type Scores = Record<typeof dimensions[number], Dimension>;
type Score = {
  session_id: string; scorer_type: ScorerType; dimensions: Scores;
  overall_feedback: string; override_reason?: string;
};
type PartialDraft = {
  dimensions: Record<typeof dimensions[number], Omit<Dimension,'score'> & { score: Dimension['score'] | null }>;
  overall_feedback: string;
};

function validDimensions(v: unknown, turns: Set<number>, partial: boolean) {
  return shape(v, [...dimensions]) && dimensions.every(k => {
    const item = v[k];
    return shape(item, ['score','evidence_turns','rationale']) && text(item.rationale) &&
      ((partial && item.score === null) || [1,2,3,4,'NE-O','NE-V'].some(s => item.score === s)) &&
      Array.isArray(item.evidence_turns) && item.evidence_turns.every(i => turns.has(i)) &&
      new Set(item.evidence_turns).size === item.evidence_turns.length;
  });
}

export function draft(v: unknown, stored = false) {
  check(shape(v, ['comment','override_reason']) && text(v.comment) && text(v.override_reason),
    stored ? 'INTERNAL_ERROR' : 'INVALID_DRAFT');
  return { comment: v.comment, override_reason: v.override_reason };
}

export function independentDraft(v: unknown, turns: Set<number>, stored = false): PartialDraft {
  check(shape(v, ['dimensions','overall_feedback']) && text(v.overall_feedback) &&
    validDimensions(v.dimensions, turns, true), stored ? 'INTERNAL_ERROR' : 'INVALID_DRAFT');
  return v as PartialDraft;
}

export function assessment(v: unknown, id: string, type: ScorerType, turns: Set<number>, stored = false): Score {
  const fields = ['session_id','scorer_type','dimensions','overall_feedback'];
  if (type === 'FINAL_POST_HITL' && isRecord(v) && Object.hasOwn(v,'override_reason') &&
      text(v.override_reason)) fields.push('override_reason');
  check(shape(v, fields) && isValidUuid(v.session_id) && v.session_id.toLowerCase() === id &&
    v.scorer_type === type && text(v.overall_feedback) && validDimensions(v.dimensions, turns, false),
    stored ? 'INTERNAL_ERROR' : 'INVALID_ASSESSMENT');
  return { ...(v as Score), session_id: id };
}

const allowed = {
  draft: ['draft','independent_draft','independent'],
  lock: ['assessment'],
  review: ['action','reason'],
  approve: ['final'],
};
export type Mutation = keyof typeof allowed;
export function request(action: Mutation, body: unknown, revision: number) {
  check(isRecord(body), 'INVALID_REQUEST');
  check(Object.keys(body).every(k => k === 'revision' || allowed[action].includes(k)), 'UNEXPECTED_FIELD');
  check(typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0,
    'INVALID_REQUEST');
  check(body.revision === revision, 'REVIEW_CONFLICT');
  if (action === 'draft') {
    check(Object.keys(body).length > 1 && !('independent' in body && 'independent_draft' in body),
      'INVALID_REQUEST');
  }
  if (action === 'review') {
    check(body.action === 'REQUEST_REVIEW' ? text(body.reason) :
      body.action === 'RESUME' && !('reason' in body), 'INVALID_REVIEW_ACTION');
  }
  return body;
}

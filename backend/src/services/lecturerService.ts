import { Prisma, type Assessment, type PrismaClient } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { mapEndSession, mapGetSession } from '../mappers/sessionMapper.js';
import type { AuthUser } from '../middleware/authMiddleware.js';
import { SessionError } from '../types/sessionError.js';
import { isValidUuid } from '../utils/validation.js';
import { assessment, check, dimensions, draft, independentDraft, request, text,
  type Mutation } from '../utils/reviewValidation.js';

type Tx = Prisma.TransactionClient;
type Reader = Pick<Tx,'user'>;
function actorIdentity(actor?: AuthUser) {
  check(actor && isValidUuid(actor.id) && text(actor.email) && actor.email.trim(), 'INVALID_USER');
  check(actor.role === 'LECTURER', 'NOT_AUTHORIZED');
  return { id: actor.id.toLowerCase(), email: actor.email };
}

async function lecturer(db: Reader, actor?: AuthUser) {
  const verified = actorIdentity(actor);
  const user = await db.user.findUnique({ where: { id: verified.id },
    select: { id: true, role: true, email: true, fullName: true } });
  check(user && user.email === verified.email && user.id.toLowerCase() === verified.id, 'INVALID_USER');
  check(user.role === 'LECTURER', 'NOT_AUTHORIZED');
  check(text(user.fullName) && user.fullName.trim());
  return { id: user.id.toLowerCase(), name: user.fullName };
}
type Identity = Awaited<ReturnType<typeof lecturer>>;
const summaryFields = {
  id: true, thesisId: true, userId: true, condition: true, status: true, startedAt: true,
  endedAt: true, independentLocked: true, hitlApproved: true,
  user: { select: { fullName: true } }, document: { select: { title: true, userId: true } },
  hitlReview: { select: { lecturerId: true, reviewStatus: true, revision: true, approvedAt: true } },
} satisfies Prisma.DefenseSessionSelect;
type Summary = Prisma.DefenseSessionGetPayload<{ select: typeof summaryFields }>;
function accessible(s: Summary, owner: string) {
  return s.status === 'COMPLETED' && s.userId === s.document.userId &&
    (!s.hitlReview || s.hitlReview.lecturerId === owner);
}
function summary(s: Summary) {
  const r = s.hitlReview;
  check(isValidUuid(s.userId) && text(s.user.fullName) && s.user.fullName.trim() && text(s.document.title));
  check(s.hitlApproved === (r?.reviewStatus === 'APPROVED') && s.hitlApproved === !!r?.approvedAt &&
    (!s.hitlApproved || s.independentLocked) && (!s.independentLocked || r) &&
    (!r || (Number.isSafeInteger(r.revision) && r.revision > 0)));
  return { ...mapEndSession(s), thesis_title: s.document.title,
    student: { id: s.userId, name: s.user.fullName }, review_status: r?.reviewStatus ?? 'PENDING',
    revision: r?.revision ?? 0, independent_locked: s.independentLocked };
}

function storedScore(a: Assessment, id: string, turns: Set<number>) {
  return assessment({ session_id: a.sessionId, scorer_type: a.scorerType, dimensions: a.dimensionsJson,
    overall_feedback: a.overallFeedback, ...(a.overrideReason !== null && { override_reason: a.overrideReason }) },
    id, a.scorerType, turns, true);
}

async function load(tx: Tx, id: string, owner: Identity) {
  const s = await tx.defenseSession.findUnique({ where: { id }, select: {
    ...summaryFields, hitlReview: true, turns: { orderBy: { turnIndex: 'asc' } },
    assessments: { where: { scorerType: { in: ['LECTURER_INDEPENDENT','FINAL_POST_HITL'] } } },
  } });
  check(s && accessible(s, owner.id), 'SESSION_NOT_FOUND');
  const base = summary(s);
  const transcript = mapGetSession(s);
  const turns = new Set(
    s.turns
      .filter(t => t.studentAnswer !== null && t.studentAnswer.trim().length > 0)
      .map(t => t.turnIndex),
  );
  const r = s.hitlReview;
  const i = s.assessments.find(a => a.scorerType === 'LECTURER_INDEPENDENT');
  const f = s.assessments.find(a => a.scorerType === 'FINAL_POST_HITL');
  check(!i || (r && i.raterId === owner.id));
  check(s.independentLocked === !!i?.isLocked && s.hitlApproved === !!f &&
    (!f || (f.isLocked && f.raterId === owner.id)) && (!i || r?.independentDraft == null));
  check(!r || (r.sessionId === id && (r.reviewReason === null ||
    (r.reviewStatus === 'NEEDS_REVIEW' && text(r.reviewReason)))));
  const record = {
    session_id: id, review_status: base.review_status, revision: base.revision,
    updated_at: r ? r.updatedAt.toISOString() : null,
    draft: r ? draft(r.draft, true) : { comment: '', override_reason: '' },
    ...(r?.independentDraft != null && { independent_draft: independentDraft(r.independentDraft, turns, true) }),
    independent: i ? storedScore(i,id,turns) : null, independent_locked: s.independentLocked,
    review_reason: r?.reviewReason ?? null, final_post_hitl: f ? storedScore(f,id,turns) : null,
    lecturer: s.hitlApproved ? owner : null, approved_at: r?.approvedAt?.toISOString() ?? null,
  };
  return { base, transcript, record, turns, independentRow: i };
}
type Context = Awaited<ReturnType<typeof load>>;

async function readAI(tx: Tx, ctx: Context, required: boolean) {
  const { record, transcript } = ctx;
  if (!record.independent_locked || !record.independent) {
    check(!required, 'INDEPENDENT_NOT_LOCKED');
    return null;
  }
  const sessionId = record.session_id;
  const ai = await tx.assessment.findUnique({
    where: { sessionId_scorerType: { sessionId, scorerType: 'AI_PRE_HITL' } },
  });
  if (!ai) {
    check(!record.final_post_hitl);
    check(!required, 'AI_ASSESSMENT_UNAVAILABLE');
    return null;
  }
  check(ai.isLocked && ai.scorerType === 'AI_PRE_HITL' && ai.raterId === null);
  check(ctx.turns.size);
  return storedScore(ai, sessionId, ctx.turns);
}

async function mutate(tx: Tx, ctx: Context, owner: Identity, action: Mutation, input: unknown) {
  const { record: r, turns, independentRow } = ctx;
  const sessionId = r.session_id;
  const lecturerId = owner.id;
  check(r.review_status !== 'APPROVED', 'REVIEW_ALREADY_APPROVED');
  const body = request(action, input, r.revision);
  const patch: Pick<Prisma.HitlReviewUncheckedCreateInput,
    'draft' | 'independentDraft' | 'reviewStatus' | 'reviewReason' | 'approvedAt'> = {};
  const unlocked = { sessionId, raterId: lecturerId, scorerType: 'LECTURER_INDEPENDENT', isLocked: false } as const;
  if (action === 'draft' && 'draft' in body) patch.draft = draft(body.draft);
  if (action === 'lock' || (action === 'draft' && ('independent' in body || 'independent_draft' in body))) {
    check(!r.independent_locked, 'INDEPENDENT_ALREADY_LOCKED');
    if ('independent_draft' in body) {
      patch.independentDraft = independentDraft(body.independent_draft, turns);
      if (independentRow) check((await tx.assessment.deleteMany({ where: unlocked })).count === 1, 'REVIEW_CONFLICT');
    } else {
      const lock = action === 'lock';
      const saved = lock && !('assessment' in body);
      const score = saved ? r.independent : assessment(lock ? body.assessment : body.independent,
        sessionId, 'LECTURER_INDEPENDENT', turns);
      check(score, 'INDEPENDENT_REQUIRED');
      const data = { dimensionsJson: score.dimensions, overallFeedback: score.overall_feedback, isLocked: lock };
      if (independentRow) {
        check((await tx.assessment.updateMany({ where: unlocked, data })).count === 1, 'REVIEW_CONFLICT');
      } else {
        await tx.assessment.create({ data: { ...unlocked, ...data } });
      }
      patch.independentDraft = Prisma.DbNull;
      if (lock) await tx.defenseSession.update({ where: { id: sessionId }, data: { independentLocked: true } });
    }
  }
  if (action === 'review') {
    const resume = body.action === 'RESUME';
    check(r.review_status === (resume ? 'NEEDS_REVIEW' : 'PENDING'), 'INVALID_REVIEW_TRANSITION');
    patch.reviewStatus = resume ? 'PENDING' : 'NEEDS_REVIEW';
    patch.reviewReason = text(body.reason) ? body.reason.trim() || null : null;
  }
  if (action === 'approve') {
    check(r.review_status === 'PENDING', 'REVIEW_RESUME_REQUIRED');
    const ai = await readAI(tx, ctx, true);
    check(ai);
    const final = assessment(body.final, sessionId, 'FINAL_POST_HITL', turns);
    if (dimensions.some(k => ai.dimensions[k].score !== final.dimensions[k].score))
      check(final.override_reason?.trim(), 'OVERRIDE_REASON_REQUIRED');
    await tx.assessment.create({ data: { sessionId, raterId: lecturerId, scorerType: 'FINAL_POST_HITL',
      dimensionsJson: final.dimensions, overallFeedback: final.overall_feedback,
      overrideReason: final.override_reason, isLocked: true } });
    await tx.defenseSession.update({ where: { id: sessionId }, data: { hitlApproved: true } });
    patch.reviewStatus = 'APPROVED';
    patch.approvedAt = new Date();
  }

  if (r.revision === 0) {
    await tx.hitlReview.create({ data: { sessionId, lecturerId, revision: 1, ...patch } });
  } else {
    const saved = await tx.hitlReview.updateMany({
      where: { sessionId, lecturerId, revision: r.revision, reviewStatus: r.review_status },
      data: { ...patch, revision: { increment: 1 } },
    });
    check(saved.count === 1, 'REVIEW_CONFLICT');
  }
  return (await load(tx, sessionId, owner)).record;
}

export function createLecturerService(db: Pick<PrismaClient,'user'|'$transaction'> = prisma) {
  const authorize = (actor?: AuthUser) => lecturer(db, actor);
  async function list(actor?: AuthUser) {
    return db.$transaction(async tx => {
      const owner = await lecturer(tx, actor);
      const rows = await tx.defenseSession.findMany({
        where: { status: 'COMPLETED', OR: [{ hitlReview: null }, { hitlReview: { lecturerId: owner.id } }] },
        select: summaryFields, orderBy: [{ endedAt: 'desc' }, { id: 'asc' }],
      });
      return { sessions: rows.filter(s => accessible(s,owner.id)).map(summary) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async function execute(action: Mutation | 'detail' | 'comparison', raw: string, actor?: AuthUser, body?: unknown) {
    const verified = actorIdentity(actor);
    check(isValidUuid(raw), 'INVALID_SESSION_ID');
    const id = raw.toLowerCase();
    const write = action !== 'detail' && action !== 'comparison';
    let committing = false;
    try {
      return await db.$transaction(async tx => {
        let owner: Identity;
        if (write) {
          const rows = await tx.$queryRaw<{id:string}[]>`SELECT id FROM defense_sessions WHERE id = ${id}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM users WHERE id = ${verified.id}::uuid FOR SHARE`;
          owner = await lecturer(tx, actor);
          check(rows.length, 'SESSION_NOT_FOUND');
          await tx.$queryRaw`SELECT d.id FROM documents d JOIN defense_sessions s ON s.thesis_id = d.id
            WHERE s.id = ${id}::uuid FOR SHARE OF d`;
        } else {
          owner = await lecturer(tx, actor);
        }
        const ctx = await load(tx, id, owner);
        const { base, transcript, record } = ctx;
        if (action === 'detail') {
          return { ...transcript, thesis_title: base.thesis_title, student: base.student, ai_public: false,
            ai_pre_hitl: await readAI(tx, ctx, false), review: record };
        }
        if (action === 'comparison') {
          return { session_id: id, revision: record.revision, independent: record.independent,
            ai_pre_hitl: await readAI(tx, ctx, true), final_post_hitl: record.final_post_hitl };
        }
        const result = await mutate(tx, ctx, owner, action, body);
        committing = true;
        return result;
      }, { isolationLevel: write ? 'ReadCommitted' : 'RepeatableRead' });
    } catch (error) {
      if (committing && !(error instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2002','P2003','P2004','P2011','P2034'].includes(error.code)))
        throw new SessionError('SESSION_COMMIT_UNKNOWN');
      throw error;
    }
  }
  return { authorize, list, execute };
}

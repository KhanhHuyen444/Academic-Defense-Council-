import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { Prisma } from '@prisma/client';
import { createDocumentController } from '../dist/controllers/documentController.js';
import { createSessionController } from '../dist/controllers/sessionController.js';
import { errorMiddleware } from '../dist/middleware/errorMiddleware.js';
import { sessionErrorMiddleware } from '../dist/middleware/sessionErrorMiddleware.js';
import { createMockProvider } from '../dist/providers/providerResolver.js';
import { createDocumentService } from '../dist/services/documentService.js';
import { createAssessmentService } from '../dist/services/assessmentService.js';
import { createLecturerService } from '../dist/services/lecturerService.js';
import { createSessionService } from '../dist/services/sessionService.js';

// Independent 4-account fixture (boundary-injected identities, independent of D11.1 auth API)
const STUDENT_A = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'student.a@test.invalid',
  role: 'STUDENT',
  fullName: 'Sinh viên A',
  passwordHash: 'SECRET_HASH_STUDENT_A',
};
const STUDENT_B = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'student.b@test.invalid',
  role: 'STUDENT',
  fullName: 'Sinh viên B',
  passwordHash: 'SECRET_HASH_STUDENT_B',
};
const LECTURER_A = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'lecturer.a@test.invalid',
  role: 'LECTURER',
  fullName: 'Giảng viên A',
  passwordHash: 'SECRET_HASH_LECTURER_A',
};
const LECTURER_B = {
  id: '44444444-4444-4444-8444-444444444444',
  email: 'lecturer.b@test.invalid',
  role: 'LECTURER',
  fullName: 'Giảng viên B',
  passwordHash: 'SECRET_HASH_LECTURER_B',
};

const SECRETS = [
  'SECRET_HASH_STUDENT_A',
  'SECRET_HASH_STUDENT_B',
  'SECRET_HASH_LECTURER_A',
  'SECRET_HASH_LECTURER_B',
  'SECRET_AI_RATIONALE',
  'SECRET_AI_FEEDBACK',
  'SECRET_OVERRIDE_REASON',
  'SECRET_DRAFT_COMMENT',
  'SECRET_REVIEW_REASON',
  'SECRET_TECH_LOG',
];

function authOf(u) {
  return { id: u.id, email: u.email, role: u.role };
}

function makeDimensions(score, rationale = 'Bằng chứng hợp lệ', turns = [1]) {
  return Object.fromEntries(
    ['D1', 'D2', 'D3', 'D4', 'D5'].map(k => [k, { score, rationale, evidence_turns: turns }]),
  );
}

function makeScore(sessionId, score, scorerType, extra = {}) {
  return {
    session_id: sessionId,
    scorer_type: scorerType,
    dimensions: makeDimensions(score),
    overall_feedback: `Nhận xét ${scorerType}`,
    ...extra,
  };
}

function createMultiAccountStore() {
  const users = new Map([STUDENT_A, STUDENT_B, LECTURER_A, LECTURER_B].map(u => [u.id, { ...u }]));
  const documents = new Map();
  const sessions = new Map();
  const turns = new Map(); // sessionId -> Turn[]
  const assessments = new Map(); // sessionId -> Assessment[]
  const hitlReviews = new Map(); // sessionId -> HitlReview
  const jobs = [];
  const metrics = { providerCalls: 0, ingestCalls: 0, writeLocks: 0, aiReads: 0 };

  const clean = data =>
    Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v === Prisma.DbNull ? null : v]));

  const matches = (obj, where) =>
    Object.entries(where).every(([k, v]) => obj[k] === v);

  // Serialize transactions to model PostgreSQL row-level FOR UPDATE atomicity cleanly
  let queue = Promise.resolve();

  function buildTx(snap) {
    return {
      async $queryRaw(strings, ...values) {
        const sql = strings.join('?');
        if (sql.includes('FOR UPDATE')) metrics.writeLocks++;
        if (sql.includes('FROM defense_sessions')) {
          const id = String(values[0] ?? '').toLowerCase();
          const row = snap.sessions.get(id);
          if (!row) return [];
          if (sql.includes('user_id') && row.userId !== String(values[1] ?? '').toLowerCase()) return [];
          return [{ id: row.id }];
        }
        if (sql.includes('FROM users')) {
          const id = String(values[0] ?? '').toLowerCase();
          return snap.users.has(id) ? [{ id }] : [];
        }
        if (sql.includes('FROM documents')) {
          if (sql.includes('JOIN defense_sessions')) {
            const sid = String(values[0] ?? '').toLowerCase();
            const s = snap.sessions.get(sid);
            if (!s) return [];
            const d = snap.documents.get(s.thesisId);
            if (!d) return [];
            if (sql.includes('d.user_id') && d.userId !== String(values[1] ?? '').toLowerCase()) return [];
            return [{ id: d.id }];
          }
          const did = String(values[0] ?? '').toLowerCase();
          const uid = String(values[1] ?? '').toLowerCase();
          const d = snap.documents.get(did);
          return d && d.userId === uid ? [{ id: d.id }] : [];
        }
        return [];
      },
      user: {
        async findUnique({ where }) {
          const u = snap.users.get(String(where.id).toLowerCase());
          return u ? { ...u } : null;
        },
      },
      document: {
        async create({ data }) {
          const row = { ...data, totalPages: null, domainContext: null, createdAt: new Date() };
          snap.documents.set(data.id.toLowerCase(), row);
          return { id: row.id, status: row.status };
        },
        async findUnique({ where }) {
          const d = snap.documents.get(String(where.id).toLowerCase());
          return d ? { ...d } : null;
        },
        async findFirst({ where }) {
          const d = snap.documents.get(String(where.id).toLowerCase());
          if (!d || d.userId !== where.userId) return null;
          return { ...d };
        },
      },
      defenseSession: {
        async create({ data }) {
          const row = {
            ...data,
            independentLocked: false,
            hitlApproved: false,
            startedAt: new Date(),
            endedAt: null,
          };
          snap.sessions.set(row.id.toLowerCase(), row);
          snap.turns.set(row.id.toLowerCase(), []);
          snap.assessments.set(row.id.toLowerCase(), []);
          return { ...row };
        },
        async findFirst({ where, include }) {
          const s = snap.sessions.get(String(where.id).toLowerCase());
          if (!s) return null;
          const doc = snap.documents.get(s.thesisId);
          if (!doc) return null;
          if (where.userId && s.userId !== where.userId) return null;
          if (where.document?.userId && doc.userId !== where.document.userId) return null;
          if (where.status && s.status !== where.status) return null;
          const user = snap.users.get(s.userId);
          const review = snap.hitlReviews.get(s.id) ?? null;
          const lecturerUser = review ? snap.users.get(review.lecturerId) : null;
          return {
            ...s,
            document: { ...doc },
            user: user ? { ...user } : null,
            hitlReview: review ? { ...review, lecturer: lecturerUser ? { ...lecturerUser } : null } : null,
            ...(include?.turns ? { turns: (snap.turns.get(s.id) ?? []).map(t => ({ ...t })) } : {}),
          };
        },
        async findUnique({ where, select }) {
          const s = snap.sessions.get(String(where.id).toLowerCase());
          if (!s) return null;
          const doc = snap.documents.get(s.thesisId);
          const user = snap.users.get(s.userId);
          const review = snap.hitlReviews.get(s.id) ?? null;
          const types = select?.assessments?.where?.scorerType?.in;
          if (types) assert.ok(!types.includes('AI_PRE_HITL'), 'load() must never select AI_PRE_HITL');
          const list = (snap.assessments.get(s.id) ?? [])
            .filter(a => !types || types.includes(a.scorerType))
            .map(a => ({ ...a }));
          return {
            ...s,
            document: doc ? { ...doc } : null,
            user: user ? { ...user } : null,
            hitlReview: review ? { ...review } : null,
            turns: (snap.turns.get(s.id) ?? []).map(t => ({ ...t })),
            assessments: list,
          };
        },
        async findMany({ where }) {
          const out = [];
          for (const s of snap.sessions.values()) {
            const doc = snap.documents.get(s.thesisId);
            if (!doc) continue;
            if (where?.userId && s.userId !== where.userId) continue;
            if (where?.document?.userId && doc.userId !== where.document.userId) continue;
            if (where?.status && s.status !== where.status) continue;
            const review = snap.hitlReviews.get(s.id) ?? null;
            if (where?.OR) {
              const ok = where.OR.some(cond => {
                if (cond.hitlReview === null) return review === null;
                if (cond.hitlReview?.lecturerId) return review?.lecturerId === cond.hitlReview.lecturerId;
                return false;
              });
              if (!ok) continue;
            }
            const user = snap.users.get(s.userId);
            out.push({
              ...s,
              document: { ...doc },
              user: user ? { ...user } : null,
              hitlReview: review ? { ...review } : null,
              _count: { turns: (snap.turns.get(s.id) ?? []).length },
            });
          }
          return out;
        },
        async update({ where, data, include }) {
          const s = snap.sessions.get(String(where.id).toLowerCase());
          Object.assign(s, data);
          return {
            ...s,
            ...(include?.turns ? { turns: (snap.turns.get(s.id) ?? []).map(t => ({ ...t })) } : {}),
          };
        },
      },
      defenseTurn: {
        async create({ data }) {
          const row = {
            ...data,
            studentAnswer: data.studentAnswer ?? null,
            inputMode: data.inputMode ?? 'CHAT',
            answerAssessment: data.answerAssessment ?? null,
            createdAt: new Date(),
          };
          const list = snap.turns.get(row.sessionId) ?? [];
          list.push(row);
          snap.turns.set(row.sessionId, list);
          return { ...row };
        },
        async updateMany({ where, data }) {
          const list = snap.turns.get(where.sessionId) ?? [];
          let count = 0;
          for (const t of list) {
            if (matches(t, where)) {
              Object.assign(t, data);
              count++;
            }
          }
          return { count };
        },
        async findMany({ where }) {
          return (snap.turns.get(where.sessionId) ?? []).map(t => ({ ...t }));
        },
      },
      assessment: {
        async findUnique({ where }) {
          const { sessionId, scorerType } = where.sessionId_scorerType;
          if (scorerType === 'AI_PRE_HITL') metrics.aiReads++;
          const list = snap.assessments.get(sessionId) ?? [];
          const found = list.find(a => a.scorerType === scorerType);
          return found ? { ...found } : null;
        },
        async create({ data }) {
          const list = snap.assessments.get(data.sessionId) ?? [];
          if (list.some(a => a.scorerType === data.scorerType)) {
            throw new Prisma.PrismaClientKnownRequestError('duplicate', {
              code: 'P2002',
              clientVersion: Prisma.prismaVersion.client,
            });
          }
          const row = { ...data, overrideReason: data.overrideReason ?? null };
          list.push(row);
          snap.assessments.set(data.sessionId, list);
          return { ...row };
        },
        async updateMany({ where, data }) {
          const list = snap.assessments.get(where.sessionId) ?? [];
          let count = 0;
          for (const a of list) {
            if (matches(a, where)) {
              Object.assign(a, data);
              count++;
            }
          }
          return { count };
        },
        async deleteMany({ where }) {
          const list = snap.assessments.get(where.sessionId) ?? [];
          const next = list.filter(a => !matches(a, where));
          snap.assessments.set(where.sessionId, next);
          return { count: list.length - next.length };
        },
      },
      hitlReview: {
        async create({ data }) {
          if (snap.hitlReviews.has(data.sessionId)) {
            throw new Prisma.PrismaClientKnownRequestError('duplicate', {
              code: 'P2002',
              clientVersion: Prisma.prismaVersion.client,
            });
          }
          const row = {
            reviewStatus: 'PENDING',
            draft: { comment: '', override_reason: '' },
            independentDraft: null,
            reviewReason: null,
            approvedAt: null,
            updatedAt: new Date(),
            ...clean(data),
          };
          snap.hitlReviews.set(data.sessionId, row);
          return { ...row };
        },
        async updateMany({ where, data }) {
          const row = snap.hitlReviews.get(where.sessionId);
          if (!row || !matches(row, where)) return { count: 0 };
          const { revision, ...rest } = data;
          Object.assign(row, clean(rest), {
            revision: where.revision + (revision?.increment ?? 0),
            updatedAt: new Date(),
          });
          return { count: 1 };
        },
      },
      aiAssessmentJob: {
        async createMany({ data }) {
          jobs.push(...data);
          return { count: data.length };
        },
      },
      technicalLog: {
        async createMany({ data }) {
          return { count: data.length };
        },
        async findMany() {
          return [];
        },
      },
    };
  }

  const db = {
    user: {
      async findUnique({ where }) {
        const u = users.get(String(where.id).toLowerCase());
        return u ? { ...u } : null;
      },
    },
    document: {
      async create(args) { return buildTx({ users, documents, sessions, turns, assessments, hitlReviews }).document.create(args); },
      async findUnique(args) { return buildTx({ users, documents, sessions, turns, assessments, hitlReviews }).document.findUnique(args); },
      async findFirst(args) { return buildTx({ users, documents, sessions, turns, assessments, hitlReviews }).document.findFirst(args); },
    },
    $transaction(fn) {
      const run = async () => {
        const snap = {
          users: structuredClone(users),
          documents: structuredClone(documents),
          sessions: structuredClone(sessions),
          turns: structuredClone(turns),
          assessments: structuredClone(assessments),
          hitlReviews: structuredClone(hitlReviews),
        };
        const result = await fn(buildTx(snap));
        // Commit snapshot atomically
        for (const [target, src] of [
          [users, snap.users],
          [documents, snap.documents],
          [sessions, snap.sessions],
          [turns, snap.turns],
          [assessments, snap.assessments],
          [hitlReviews, snap.hitlReviews],
        ]) {
          target.clear();
          for (const [k, v] of src.entries()) target.set(k, v);
        }
        return result;
      };
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    },
  };

  const storage = {
    async initialize() {},
    async store(_tmpPath, id) {
      return { thesisId: id, relativePath: `documents/${id}.pdf` };
    },
    async remove() { return true; },
  };

  const baseProvider = createMockProvider();
  const trackedProvider = {
    provenance: baseProvider.provenance,
    async opening(ctx) {
      metrics.providerCalls++;
      return baseProvider.opening(ctx);
    },
    async next(ctx) {
      metrics.providerCalls++;
      return baseProvider.next(ctx);
    },
  };

  const documentService = createDocumentService({
    db,
    storage,
    startIngestion: async () => { metrics.ingestCalls++; },
  });
  const sessionService = createSessionService({
    db,
    openingProvider: () => trackedProvider,
    resolve: () => trackedProvider,
  });
  const lecturerService = createLecturerService(db);

  function seedAiPreHitl(sessionId) {
    const list = assessments.get(sessionId) ?? [];
    list.push({
      sessionId,
      scorerType: 'AI_PRE_HITL',
      isLocked: true,
      raterId: null,
      dimensionsJson: makeDimensions(3, 'SECRET_AI_RATIONALE', [1]),
      overallFeedback: 'SECRET_AI_FEEDBACK',
      overrideReason: null,
    });
    assessments.set(sessionId, list);
  }

  return {
    db,
    users,
    documents,
    sessions,
    turns,
    assessments,
    hitlReviews,
    jobs,
    metrics,
    documentService,
    sessionService,
    lecturerService,
    seedAiPreHitl,
  };
}

function assertNoSecretLeaks(payload) {
  const serialized = JSON.stringify(payload);
  for (const secret of SECRETS) {
    assert.ok(!serialized.includes(secret), `Leaked secret marker: ${secret}`);
  }
  assert.ok(!serialized.includes('passwordHash'), 'Leaked passwordHash key');
  assert.ok(!serialized.includes('sharedState'), 'Leaked sharedState key');
  assert.ok(!serialized.includes('technical_logs'), 'Leaked technical_logs key');
  assert.ok(!serialized.includes('techLogs'), 'Leaked techLogs key');
}

test('Item 1, 4, 10, 11: Document upload/status owner isolation and authorization before work', async () => {
  const store = createMultiAccountStore();
  const upload = { temporaryPath: '/tmp/fake.part', title: 'Luận văn A', file_name: 'thesis-a.pdf' };

  // Unauthenticated & Lecturer rejected before storage/ingestion
  await assert.rejects(store.documentService.create(upload, undefined), { code: 'INVALID_USER' });
  await assert.rejects(store.documentService.create(upload, authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  await assert.rejects(store.documentService.getStatus('not-a-uuid', undefined), { code: 'INVALID_USER' });
  await assert.rejects(store.documentService.getStatus('not-a-uuid', authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  assert.equal(store.documents.size, 0);
  assert.equal(store.metrics.ingestCalls, 0);

  // Forged user_id/role in upload object cannot spoof owner
  const created = await store.documentService.create(
    { ...upload, user_id: STUDENT_B.id, userId: STUDENT_B.id, role: 'LECTURER' },
    authOf(STUDENT_A),
  );
  assert.equal(store.documents.get(created.id).userId, STUDENT_A.id);

  // STUDENT_A reads own document (including case-insensitive UUID)
  const statusA = await store.documentService.getStatus(created.id.toUpperCase(), authOf(STUDENT_A));
  assert.equal(statusA.id, created.id);
  assertNoSecretLeaks(statusA);

  // STUDENT_B gets 404 DOCUMENT_NOT_FOUND (indistinguishable from missing UUID)
  await assert.rejects(store.documentService.getStatus(created.id, authOf(STUDENT_B)), {
    code: 'DOCUMENT_NOT_FOUND',
  });
  await assert.rejects(store.documentService.getStatus(randomUUID(), authOf(STUDENT_B)), {
    code: 'DOCUMENT_NOT_FOUND',
  });

  // LECTURER_A & LECTURER_B get 403 NOT_AUTHORIZED on student document status
  await assert.rejects(store.documentService.getStatus(created.id, authOf(LECTURER_A)), {
    code: 'NOT_AUTHORIZED',
  });
  await assert.rejects(store.documentService.getStatus(created.id, authOf(LECTURER_B)), {
    code: 'NOT_AUTHORIZED',
  });
});

test('Item 2, 3, 4, 10, 11: Session create/list/get/submit/end isolation, cross-ID defense & auth-before-provider', async () => {
  const store = createMultiAccountStore();
  const docA = await store.documentService.create(
    { temporaryPath: '/tmp/a.part', title: 'Đề tài SV A', file_name: 'a.pdf' },
    authOf(STUDENT_A),
  );
  const docB = await store.documentService.create(
    { temporaryPath: '/tmp/b.part', title: 'Đề tài SV B', file_name: 'b.pdf' },
    authOf(STUDENT_B),
  );

  // STUDENT_B cannot create session with STUDENT_A's thesis_id (and provider is NOT called)
  await assert.rejects(
    store.sessionService.create({ thesis_id: docA.id }, authOf(STUDENT_B)),
    { code: 'DOCUMENT_NOT_FOUND' },
  );
  // LECTURER & unauthenticated cannot create session (provider NOT called)
  await assert.rejects(
    store.sessionService.create({ thesis_id: docA.id }, authOf(LECTURER_A)),
    { code: 'NOT_AUTHORIZED' },
  );
  await assert.rejects(
    store.sessionService.create({ thesis_id: docA.id }, undefined),
    { code: 'INVALID_USER' },
  );
  // Payload cannot smuggle userId / role
  await assert.rejects(
    store.sessionService.create({ thesis_id: docA.id, userId: STUDENT_B.id }, authOf(STUDENT_A)),
    { code: 'UNEXPECTED_FIELD' },
  );
  await assert.rejects(
    store.sessionService.create({ thesis_id: docA.id, role: 'LECTURER' }, authOf(STUDENT_A)),
    { code: 'UNEXPECTED_FIELD' },
  );
  assert.equal(store.metrics.providerCalls, 0);

  // Each student creates own session
  const sessA = await store.sessionService.create({ thesis_id: docA.id }, authOf(STUDENT_A));
  const sessB = await store.sessionService.create({ thesis_id: docB.id }, authOf(STUDENT_B));
  assert.equal(store.metrics.providerCalls, 2);

  // History list is strictly isolated per student
  const listA = await store.sessionService.list(authOf(STUDENT_A));
  const listB = await store.sessionService.list(authOf(STUDENT_B));
  assert.deepEqual(listA.sessions.map(s => s.session_id), [sessA.session_id]);
  assert.deepEqual(listB.sessions.map(s => s.session_id), [sessB.session_id]);
  assertNoSecretLeaks([listA, listB]);

  // STUDENT_B cannot get, submit, or end STUDENT_A's session (provider NOT called)
  const callsBefore = store.metrics.providerCalls;
  await assert.rejects(store.sessionService.get(sessA.session_id, authOf(STUDENT_B)), {
    code: 'SESSION_NOT_FOUND',
  });
  await assert.rejects(
    store.sessionService.submit(
      sessA.session_id,
      { turn_id: sessA.current_turn.turn_id, student_answer: 'Trả lời trộm', input_mode: 'CHAT' },
      authOf(STUDENT_B),
    ),
    { code: 'SESSION_NOT_FOUND' },
  );
  await assert.rejects(store.sessionService.end(sessA.session_id, {}, authOf(STUDENT_B)), {
    code: 'SESSION_NOT_FOUND',
  });

  // STUDENT_B cannot use STUDENT_A's turn_id inside STUDENT_B's own session (provider NOT called)
  await assert.rejects(
    store.sessionService.submit(
      sessB.session_id,
      { turn_id: sessA.current_turn.turn_id, student_answer: 'Cross-turn injection', input_mode: 'CHAT' },
      authOf(STUDENT_B),
    ),
    { code: 'TURN_NOT_FOUND' },
  );

  // LECTURER cannot call student session APIs
  await assert.rejects(store.sessionService.list(authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  await assert.rejects(store.sessionService.get(sessA.session_id, authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  await assert.rejects(
    store.sessionService.submit(
      sessA.session_id,
      { turn_id: sessA.current_turn.turn_id, student_answer: 'GV trả lời', input_mode: 'CHAT' },
      authOf(LECTURER_A),
    ),
    { code: 'NOT_AUTHORIZED' },
  );
  await assert.rejects(store.sessionService.end(sessA.session_id, {}, authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  assert.equal(store.metrics.providerCalls, callsBefore);

  // STUDENT_A legitimately submits turn & ends own session (including uppercase sessionId)
  const submitted = await store.sessionService.submit(
    sessA.session_id.toUpperCase(),
    { turn_id: sessA.current_turn.turn_id, student_answer: 'Câu trả lời của SV A', input_mode: 'CHAT' },
    authOf(STUDENT_A),
  );
  assert.equal(submitted.answered_turn.student_answer, 'Câu trả lời của SV A');
  const ended = await store.sessionService.end(sessA.session_id.toUpperCase(), {}, authOf(STUDENT_A));
  assert.equal(ended.status, 'COMPLETED');
  // STUDENT_B's session remains ACTIVE and untouched
  const gotB = await store.sessionService.get(sessB.session_id, authOf(STUDENT_B));
  assert.equal(gotB.status, 'ACTIVE');
});

test('Item 5, 6, 8, 10, 11: Lecturer D7 workflow, review ownership, pre-lock embargo & auth before DB lock', async () => {
  const store = createMultiAccountStore();
  const docA = await store.documentService.create(
    { temporaryPath: '/tmp/a.part', title: 'Đề tài SV A', file_name: 'a.pdf' },
    authOf(STUDENT_A),
  );
  const sessA = await store.sessionService.create({ thesis_id: docA.id }, authOf(STUDENT_A));

  // Unauthenticated & STUDENT rejected BEFORE DB lock or UUID validation
  const locksBefore = store.metrics.writeLocks;
  await assert.rejects(store.lecturerService.list(undefined), { code: 'INVALID_USER' });
  await assert.rejects(store.lecturerService.list(authOf(STUDENT_A)), { code: 'NOT_AUTHORIZED' });
  await assert.rejects(
    store.lecturerService.execute('draft', 'not-a-uuid', undefined, {}),
    { code: 'INVALID_USER' },
  );
  await assert.rejects(
    store.lecturerService.execute('draft', 'not-a-uuid', authOf(STUDENT_A), {}),
    { code: 'NOT_AUTHORIZED' },
  );
  await assert.rejects(
    store.lecturerService.execute('lock', sessA.session_id, authOf(STUDENT_A), { revision: 0 }),
    { code: 'NOT_AUTHORIZED' },
  );
  assert.equal(store.metrics.writeLocks, locksBefore);

  // Demoted lecturer in DB cannot probe missing session existence
  store.users.get(LECTURER_B.id).role = 'STUDENT';
  await assert.rejects(
    store.lecturerService.execute('draft', randomUUID(), authOf(LECTURER_B), { revision: 0 }),
    { code: 'NOT_AUTHORIZED' },
  );
  store.users.get(LECTURER_B.id).role = 'LECTURER';

  // ACTIVE session is NOT accessible to any lecturer
  assert.deepEqual(await store.lecturerService.list(authOf(LECTURER_A)), { sessions: [] });
  await assert.rejects(
    store.lecturerService.execute('detail', sessA.session_id, authOf(LECTURER_A)),
    { code: 'SESSION_NOT_FOUND' },
  );

  // Complete session and seed AI_PRE_HITL
  await store.sessionService.submit(
    sessA.session_id,
    { turn_id: sessA.current_turn.turn_id, student_answer: 'Trả lời A', input_mode: 'CHAT' },
    authOf(STUDENT_A),
  );
  await store.sessionService.end(sessA.session_id, {}, authOf(STUDENT_A));
  store.seedAiPreHitl(sessA.session_id);

  // Before independent lock: AI_PRE_HITL is strictly embargoed
  const detailBeforeLock = await store.lecturerService.execute('detail', sessA.session_id, authOf(LECTURER_A));
  assert.equal(detailBeforeLock.ai_pre_hitl, null);
  assert.equal(store.metrics.aiReads, 0);
  assertNoSecretLeaks(detailBeforeLock);

  await assert.rejects(
    store.lecturerService.execute('comparison', sessA.session_id, authOf(LECTURER_A)),
    { code: 'INDEPENDENT_NOT_LOCKED' },
  );
  await assert.rejects(
    store.lecturerService.execute('approve', sessA.session_id, authOf(LECTURER_A), {
      revision: 0,
      final: makeScore(sessA.session_id, 4, 'FINAL_POST_HITL', { override_reason: 'SECRET_OVERRIDE_REASON' }),
    }),
    { code: 'INDEPENDENT_NOT_LOCKED' },
  );
  assert.equal(store.metrics.aiReads, 0);

  // LECTURER_A claims session via draft
  const claimed = await store.lecturerService.execute('draft', sessA.session_id, authOf(LECTURER_A), {
    revision: 0,
    draft: { comment: 'SECRET_DRAFT_COMMENT', override_reason: 'SECRET_OVERRIDE_REASON' },
    independent: makeScore(sessA.session_id, 2, 'LECTURER_INDEPENDENT'),
  });
  assert.equal(claimed.revision, 1);

  // LECTURER_B is completely isolated from LECTURER_A's claimed review
  assert.deepEqual(await store.lecturerService.list(authOf(LECTURER_B)), { sessions: [] });
  for (const [action, body] of [
    ['detail', undefined],
    ['comparison', undefined],
    ['draft', { revision: 1, draft: { comment: 'overwrite', override_reason: '' } }],
    ['lock', { revision: 1 }],
    ['review', { revision: 1, action: 'REQUEST_REVIEW', reason: 'hijack' }],
    ['approve', { revision: 1, final: makeScore(sessA.session_id, 4, 'FINAL_POST_HITL', { override_reason: 'x' }) }],
  ]) {
    await assert.rejects(
      store.lecturerService.execute(action, sessA.session_id, authOf(LECTURER_B), body),
      { code: 'SESSION_NOT_FOUND' },
    );
  }
  assert.equal(store.hitlReviews.get(sessA.session_id).lecturerId, LECTURER_A.id);
  assert.equal(store.hitlReviews.get(sessA.session_id).revision, 1);
});

test('Item 7: Two lecturers concurrently racing claim / lock / approve preserve atomicity', async () => {
  // Scenario A: Concurrent claim (draft) on unclaimed COMPLETED session
  {
    const store = createMultiAccountStore();
    const doc = await store.documentService.create(
      { temporaryPath: '/tmp/a.part', title: 'Race Claim', file_name: 'r1.pdf' },
      authOf(STUDENT_A),
    );
    const sess = await store.sessionService.create({ thesis_id: doc.id }, authOf(STUDENT_A));
    await store.sessionService.submit(
      sess.session_id,
      { turn_id: sess.current_turn.turn_id, student_answer: 'Ans', input_mode: 'CHAT' },
      authOf(STUDENT_A),
    );
    await store.sessionService.end(sess.session_id, {}, authOf(STUDENT_A));

    const results = await Promise.allSettled([
      store.lecturerService.execute('draft', sess.session_id, authOf(LECTURER_A), {
        revision: 0,
        draft: { comment: 'A', override_reason: '' },
      }),
      store.lecturerService.execute('draft', sess.session_id, authOf(LECTURER_B), {
        revision: 0,
        draft: { comment: 'B', override_reason: '' },
      }),
    ]);

    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'SESSION_NOT_FOUND');
    assert.equal(store.hitlReviews.get(sess.session_id).revision, 1);
  }

  // Scenario B: Concurrent lock on unclaimed COMPLETED session
  {
    const store = createMultiAccountStore();
    const doc = await store.documentService.create(
      { temporaryPath: '/tmp/a.part', title: 'Race Lock', file_name: 'r2.pdf' },
      authOf(STUDENT_A),
    );
    const sess = await store.sessionService.create({ thesis_id: doc.id }, authOf(STUDENT_A));
    await store.sessionService.submit(
      sess.session_id,
      { turn_id: sess.current_turn.turn_id, student_answer: 'Ans', input_mode: 'CHAT' },
      authOf(STUDENT_A),
    );
    await store.sessionService.end(sess.session_id, {}, authOf(STUDENT_A));
    store.seedAiPreHitl(sess.session_id);

    const results = await Promise.allSettled([
      store.lecturerService.execute('lock', sess.session_id, authOf(LECTURER_A), {
        revision: 0,
        assessment: makeScore(sess.session_id, 3, 'LECTURER_INDEPENDENT'),
      }),
      store.lecturerService.execute('lock', sess.session_id, authOf(LECTURER_B), {
        revision: 0,
        assessment: makeScore(sess.session_id, 2, 'LECTURER_INDEPENDENT'),
      }),
    ]);

    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'SESSION_NOT_FOUND');
    const independentRows = store.assessments.get(sess.session_id).filter(a => a.scorerType === 'LECTURER_INDEPENDENT');
    assert.equal(independentRows.length, 1);
    assert.equal(independentRows[0].raterId, store.hitlReviews.get(sess.session_id).lecturerId);

    // Scenario C: Concurrent approve by owner + non-owner
    const owner = independentRows[0].raterId === LECTURER_A.id ? LECTURER_A : LECTURER_B;
    const other = owner === LECTURER_A ? LECTURER_B : LECTURER_A;
    const approveFinal = makeScore(sess.session_id, 4, 'FINAL_POST_HITL', {
      override_reason: 'SECRET_OVERRIDE_REASON',
    });
    const approveRace = await Promise.allSettled([
      store.lecturerService.execute('approve', sess.session_id, authOf(owner), { revision: 1, final: approveFinal }),
      store.lecturerService.execute('approve', sess.session_id, authOf(owner), { revision: 1, final: approveFinal }),
      store.lecturerService.execute('approve', sess.session_id, authOf(other), { revision: 1, final: approveFinal }),
    ]);

    assert.equal(approveRace.filter(r => r.status === 'fulfilled').length, 1);
    const codes = approveRace.filter(r => r.status === 'rejected').map(r => r.reason.code).sort();
    assert.deepEqual(codes, ['REVIEW_ALREADY_APPROVED', 'SESSION_NOT_FOUND']);
    const finalRows = store.assessments.get(sess.session_id).filter(a => a.scorerType === 'FINAL_POST_HITL');
    assert.equal(finalRows.length, 1);
    assert.equal(finalRows[0].raterId, owner.id);
  }
});

test('Item 9, 10: Student result only when approved, owner-scoped, zero internal/PII/AI leakage', async () => {
  const store = createMultiAccountStore();
  const docA = await store.documentService.create(
    { temporaryPath: '/tmp/a.part', title: 'Khóa luận SV A', file_name: 'a.pdf' },
    authOf(STUDENT_A),
  );
  const sessA = await store.sessionService.create({ thesis_id: docA.id }, authOf(STUDENT_A));
  await store.sessionService.submit(
    sessA.session_id,
    { turn_id: sessA.current_turn.turn_id, student_answer: 'Trả lời chi tiết', input_mode: 'CHAT' },
    authOf(STUDENT_A),
  );
  await store.sessionService.end(sessA.session_id, {}, authOf(STUDENT_A));
  store.seedAiPreHitl(sessA.session_id);

  // Before approval: STUDENT_A -> 404 RESULT_NOT_PUBLISHED, STUDENT_B -> 404 SESSION_NOT_FOUND
  await assert.rejects(store.sessionService.result(sessA.session_id, authOf(STUDENT_A)), {
    code: 'RESULT_NOT_PUBLISHED',
  });
  await assert.rejects(store.sessionService.result(sessA.session_id, authOf(STUDENT_B)), {
    code: 'SESSION_NOT_FOUND',
  });
  await assert.rejects(store.sessionService.result(sessA.session_id, authOf(LECTURER_A)), {
    code: 'NOT_AUTHORIZED',
  });

  // LECTURER_A saves draft, locks, flags NEEDS_REVIEW, resumes, then approves with override_reason
  await store.lecturerService.execute('draft', sessA.session_id, authOf(LECTURER_A), {
    revision: 0,
    draft: { comment: 'SECRET_DRAFT_COMMENT', override_reason: 'SECRET_OVERRIDE_REASON' },
    independent: makeScore(sessA.session_id, 2, 'LECTURER_INDEPENDENT'),
  });
  await store.lecturerService.execute('lock', sessA.session_id, authOf(LECTURER_A), { revision: 1 });
  await store.lecturerService.execute('review', sessA.session_id, authOf(LECTURER_A), {
    revision: 2,
    action: 'REQUEST_REVIEW',
    reason: 'SECRET_REVIEW_REASON',
  });
  // Still unpublished while NEEDS_REVIEW
  await assert.rejects(store.sessionService.result(sessA.session_id, authOf(STUDENT_A)), {
    code: 'RESULT_NOT_PUBLISHED',
  });
  await store.lecturerService.execute('review', sessA.session_id, authOf(LECTURER_A), {
    revision: 3,
    action: 'RESUME',
  });
  await store.lecturerService.execute('approve', sessA.session_id, authOf(LECTURER_A), {
    revision: 4,
    final: makeScore(sessA.session_id, 4, 'FINAL_POST_HITL', {
      override_reason: 'SECRET_OVERRIDE_REASON',
    }),
  });

  // STUDENT_A retrieves approved result (case-insensitive uppercase UUID works!)
  const resultA = await store.sessionService.result(sessA.session_id.toUpperCase(), authOf(STUDENT_A));
  assert.equal(resultA.session_id, sessA.session_id);
  assert.equal(resultA.review_status, 'APPROVED');
  assert.equal(resultA.ai_visible, false);
  assert.equal(resultA.ai_pre_hitl, null);
  assert.equal(resultA.published.lecturer_name, LECTURER_A.fullName);
  assert.equal(Object.hasOwn(resultA.published.assessment, 'override_reason'), false);
  assertNoSecretLeaks(resultA);
  assert.ok(!JSON.stringify(resultA).includes(STUDENT_B.fullName));
  assert.ok(!JSON.stringify(resultA).includes(LECTURER_B.fullName));

  // STUDENT_B still gets 404 SESSION_NOT_FOUND even after approval
  await assert.rejects(store.sessionService.result(sessA.session_id, authOf(STUDENT_B)), {
    code: 'SESSION_NOT_FOUND',
  });
});

test('Symmetric 4-account workflow: STUDENT_A/B and LECTURER_A/B each succeed on own resources while isolated from each other', async () => {
  const store = createMultiAccountStore();

  // Both students upload and read their own documents
  const docA = await store.documentService.create(
    { temporaryPath: '/tmp/sym-a.part', title: 'Luận văn A', file_name: 'a.pdf' },
    authOf(STUDENT_A),
  );
  const docB = await store.documentService.create(
    { temporaryPath: '/tmp/sym-b.part', title: 'Luận văn B', file_name: 'b.pdf' },
    authOf(STUDENT_B),
  );
  assert.equal((await store.documentService.getStatus(docA.id, authOf(STUDENT_A))).id, docA.id);
  assert.equal((await store.documentService.getStatus(docB.id, authOf(STUDENT_B))).id, docB.id);
  await assert.rejects(store.documentService.getStatus(docB.id, authOf(STUDENT_A)), { code: 'DOCUMENT_NOT_FOUND' });

  // Both students run full sessions independently
  const sessA = await store.sessionService.create({ thesis_id: docA.id }, authOf(STUDENT_A));
  const sessB = await store.sessionService.create({ thesis_id: docB.id }, authOf(STUDENT_B));
  await store.sessionService.submit(
    sessA.session_id,
    { turn_id: sessA.current_turn.turn_id, student_answer: 'Trả lời SV A', input_mode: 'CHAT' },
    authOf(STUDENT_A),
  );
  await store.sessionService.submit(
    sessB.session_id,
    { turn_id: sessB.current_turn.turn_id, student_answer: 'Trả lời SV B', input_mode: 'CHAT' },
    authOf(STUDENT_B),
  );
  await store.sessionService.end(sessA.session_id, {}, authOf(STUDENT_A));
  await store.sessionService.end(sessB.session_id, {}, authOf(STUDENT_B));
  store.seedAiPreHitl(sessA.session_id);
  store.seedAiPreHitl(sessB.session_id);

  // Before claim: both lecturers see both unclaimed COMPLETED sessions
  assert.equal((await store.lecturerService.list(authOf(LECTURER_A))).sessions.length, 2);
  assert.equal((await store.lecturerService.list(authOf(LECTURER_B))).sessions.length, 2);

  // LECTURER_A claims & completes session A; LECTURER_B claims & completes session B
  await store.lecturerService.execute('draft', sessA.session_id, authOf(LECTURER_A), {
    revision: 0,
    draft: { comment: 'SECRET_DRAFT_COMMENT', override_reason: '' },
    independent: makeScore(sessA.session_id, 3, 'LECTURER_INDEPENDENT'),
  });
  await store.lecturerService.execute('draft', sessB.session_id, authOf(LECTURER_B), {
    revision: 0,
    draft: { comment: 'SECRET_DRAFT_COMMENT', override_reason: '' },
    independent: makeScore(sessB.session_id, 3, 'LECTURER_INDEPENDENT'),
  });

  // Each lecturer list now shows ONLY their own claimed session
  assert.deepEqual((await store.lecturerService.list(authOf(LECTURER_A))).sessions.map(s => s.session_id), [sessA.session_id]);
  assert.deepEqual((await store.lecturerService.list(authOf(LECTURER_B))).sessions.map(s => s.session_id), [sessB.session_id]);

  // Cross-lecturer isolation in both directions
  await assert.rejects(store.lecturerService.execute('detail', sessB.session_id, authOf(LECTURER_A)), { code: 'SESSION_NOT_FOUND' });
  await assert.rejects(store.lecturerService.execute('detail', sessA.session_id, authOf(LECTURER_B)), { code: 'SESSION_NOT_FOUND' });

  // Both lecturers lock, compare AI, and approve their respective sessions
  await store.lecturerService.execute('lock', sessA.session_id, authOf(LECTURER_A), { revision: 1 });
  await store.lecturerService.execute('lock', sessB.session_id, authOf(LECTURER_B), { revision: 1 });
  const compA = await store.lecturerService.execute('comparison', sessA.session_id, authOf(LECTURER_A));
  const compB = await store.lecturerService.execute('comparison', sessB.session_id, authOf(LECTURER_B));
  assert.equal(compA.ai_pre_hitl.scorer_type, 'AI_PRE_HITL');
  assert.equal(compB.ai_pre_hitl.scorer_type, 'AI_PRE_HITL');

  await store.lecturerService.execute('approve', sessA.session_id, authOf(LECTURER_A), {
    revision: 2,
    final: makeScore(sessA.session_id, 3, 'FINAL_POST_HITL'),
  });
  await store.lecturerService.execute('approve', sessB.session_id, authOf(LECTURER_B), {
    revision: 2,
    final: makeScore(sessB.session_id, 3, 'FINAL_POST_HITL'),
  });

  // Each student reads own approved result and cannot read the other's
  const resA = await store.sessionService.result(sessA.session_id, authOf(STUDENT_A));
  const resB = await store.sessionService.result(sessB.session_id, authOf(STUDENT_B));
  assert.equal(resA.published.lecturer_name, LECTURER_A.fullName);
  assert.equal(resB.published.lecturer_name, LECTURER_B.fullName);
  assertNoSecretLeaks([resA, resB]);
  await assert.rejects(store.sessionService.result(sessB.session_id, authOf(STUDENT_A)), { code: 'SESSION_NOT_FOUND' });
  await assert.rejects(store.sessionService.result(sessA.session_id, authOf(STUDENT_B)), { code: 'SESSION_NOT_FOUND' });
});

test('HTTP boundary: Express controllers enforce exact status codes 401/403/404/409 with simulated identities', async t => {
  const store = createMultiAccountStore();
  const docController = createDocumentController(store.documentService);
  const sessionController = createSessionController(store.sessionService);

  const identityMap = new Map([
    ['student-a', authOf(STUDENT_A)],
    ['student-b', authOf(STUDENT_B)],
    ['lecturer-a', authOf(LECTURER_A)],
    ['lecturer-b', authOf(LECTURER_B)],
  ]);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const key = req.header('x-test-actor');
    if (key && identityMap.has(key)) req.user = identityMap.get(key);
    next();
  });
  app.get('/api/documents/:thesisId/status', docController.getDocumentStatus, errorMiddleware);
  app.get('/api/sessions', sessionController.listSessions);
  app.post('/api/sessions', sessionController.createSession);
  app.get('/api/sessions/:sessionId', sessionController.getSession);
  app.post('/api/sessions/:sessionId/turns', sessionController.submitTurn);
  app.post('/api/sessions/:sessionId/end', sessionController.endSession);
  app.get('/api/sessions/:sessionId/result', sessionController.getResult);
  app.use('/api/sessions', sessionErrorMiddleware);

  // Lecturer HTTP boundary using simulated identity + real lecturerService + sessionErrorMiddleware
  const lecturerHandle = action => (req, res, next) => {
    store.lecturerService
      .execute(action, req.params.id, req.user, req.body)
      .then(dto => res.set('Cache-Control', 'no-store').status(200).json(dto))
      .catch(next);
  };
  app.put('/api/lecturer/sessions/:id/draft', lecturerHandle('draft'));
  app.get('/api/lecturer/sessions/:id/comparison', lecturerHandle('comparison'));
  app.use('/api/lecturer/sessions', sessionErrorMiddleware);

  const server = app.listen(0, '127.0.0.1');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const docA = await store.documentService.create(
    { temporaryPath: '/tmp/a.part', title: 'HTTP Test A', file_name: 'a.pdf' },
    authOf(STUDENT_A),
  );
  const sessA = await store.sessionService.create({ thesis_id: docA.id }, authOf(STUDENT_A));

  async function req(path, { method = 'GET', actor, body } = {}) {
    const headers = { Accept: 'application/json' };
    if (actor) headers['x-test-actor'] = actor;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    assertNoSecretLeaks(json);
    return { status: res.status, json };
  }

  // 401 unauthenticated
  assert.equal((await req(`/api/documents/${docA.id}/status`)).status, 401);
  assert.equal((await req('/api/sessions')).status, 401);
  assert.equal((await req(`/api/sessions/${sessA.session_id}/result`)).status, 401);

  // 403 wrong role
  assert.equal((await req(`/api/documents/${docA.id}/status`, { actor: 'lecturer-a' })).status, 403);
  assert.equal((await req(`/api/sessions/${sessA.session_id}`, { actor: 'lecturer-a' })).status, 403);

  // 404 cross-student
  assert.equal((await req(`/api/documents/${docA.id}/status`, { actor: 'student-b' })).status, 404);
  assert.equal((await req(`/api/sessions/${sessA.session_id}`, { actor: 'student-b' })).status, 404);
  assert.equal(
    (await req(`/api/sessions/${sessA.session_id}/turns`, {
      method: 'POST',
      actor: 'student-b',
      body: { turn_id: sessA.current_turn.turn_id, student_answer: 'hack', input_mode: 'CHAT' },
    })).status,
    404,
  );
  assert.equal((await req(`/api/sessions/${sessA.session_id}/end`, { method: 'POST', actor: 'student-b', body: {} })).status, 404);

  // 200 owner
  const ownStatus = await req(`/api/documents/${docA.id}/status`, { actor: 'student-a' });
  assert.equal(ownStatus.status, 200);
  assert.equal(ownStatus.json.thesis_id, docA.id);

  // 409 conflict: re-submitting already answered turn does not mutate turns
  const answered = await req(`/api/sessions/${sessA.session_id}/turns`, {
    method: 'POST',
    actor: 'student-a',
    body: { turn_id: sessA.current_turn.turn_id, student_answer: 'Trả lời lượt 1', input_mode: 'CHAT' },
  });
  assert.equal(answered.status, 200);
  const turnCountBeforeConflict = store.turns.get(sessA.session_id).length;

  const dupSubmit = await req(`/api/sessions/${sessA.session_id}/turns`, {
    method: 'POST',
    actor: 'student-a',
    body: { turn_id: sessA.current_turn.turn_id, student_answer: 'Trả lời lại', input_mode: 'CHAT' },
  });
  assert.equal(dupSubmit.status, 409);
  assert.equal(dupSubmit.json.error.code, 'TURN_ALREADY_ANSWERED');
  assert.equal(store.turns.get(sessA.session_id).length, turnCountBeforeConflict);

  // 409 conflict: submitting turn on COMPLETED session leaves turns unchanged
  const endedHttp = await req(`/api/sessions/${sessA.session_id}/end`, {
    method: 'POST',
    actor: 'student-a',
    body: {},
  });
  assert.equal(endedHttp.status, 200);
  const submitAfterEnd = await req(`/api/sessions/${sessA.session_id}/turns`, {
    method: 'POST',
    actor: 'student-a',
    body: { turn_id: answered.json.next_turn.turn_id, student_answer: 'Quá hạn', input_mode: 'CHAT' },
  });
  assert.equal(submitAfterEnd.status, 409);
  assert.equal(submitAfterEnd.json.error.code, 'SESSION_COMPLETED');
  assert.equal(store.turns.get(sessA.session_id).length, turnCountBeforeConflict);

  // 409 conflict (D7 Lecturer workflow): comparison before independent lock & stale draft revision
  store.seedAiPreHitl(sessA.session_id);
  const preLockCompare = await req(`/api/lecturer/sessions/${sessA.session_id}/comparison`, {
    actor: 'lecturer-a',
  });
  assert.equal(preLockCompare.status, 409);
  assert.equal(preLockCompare.json.error.code, 'INDEPENDENT_NOT_LOCKED');
  assert.equal(store.metrics.aiReads, 0);
  assert.equal(store.hitlReviews.has(sessA.session_id), false);

  const firstDraft = await req(`/api/lecturer/sessions/${sessA.session_id}/draft`, {
    method: 'PUT',
    actor: 'lecturer-a',
    body: { revision: 0, draft: { comment: 'Nháp 1', override_reason: '' } },
  });
  assert.equal(firstDraft.status, 200);
  assert.equal(firstDraft.json.revision, 1);

  const staleDraft = await req(`/api/lecturer/sessions/${sessA.session_id}/draft`, {
    method: 'PUT',
    actor: 'lecturer-a',
    body: { revision: 0, draft: { comment: 'Nháp cũ', override_reason: '' } },
  });
  assert.equal(staleDraft.status, 409);
  assert.equal(staleDraft.json.error.code, 'REVIEW_CONFLICT');
  assert.equal(store.hitlReviews.get(sessA.session_id).revision, 1);
  assert.equal(store.hitlReviews.get(sessA.session_id).draft.comment, 'Nháp 1');
});

function makeValidDomainContext(thesisId) {
  return {
    thesis_id: thesisId,
    field: 'Hệ thống thông tin',
    topic: 'Kiểm thử cô lập dữ liệu',
    technologies: ['Node.js', 'PostgreSQL'],
    methodology: 'Thực nghiệm đối chứng',
    key_objectives: ['Cô lập dữ liệu nhiều tài khoản'],
    summary: 'Tóm tắt kiểm thử tổng hợp.',
  };
}

function makeMockAiProvider(onCall) {
  const provenance = Object.freeze({ mode: 'AI', version: 'ai-defense-v1' });
  const chunkId = randomUUID();
  return {
    provenance,
    async opening(ctx) {
      onCall();
      const turnId = randomUUID();
      const evidence = [{ chunk_id: chunkId, page_number: 1, snippet: 'Trích dẫn kiểm thử.' }];
      const techLog = {
        call_id: randomUUID(),
        model_name: 'mock-ai-test',
        input_tokens: 100,
        output_tokens: 20,
        latency_ms: 10,
      };
      return {
        turn_id: turnId,
        agent_role: 'RESEARCH_AGENT',
        strategy: 'OPENING',
        raw_ai_question: 'Mục tiêu nghiên cứu cốt lõi là gì?',
        evidence_chunks: evidence,
        tech_log: techLog,
        tech_logs: [],
        state_snapshot: {
          schema_version: 1,
          current_turn_id: turnId,
          state: {
            session_id: ctx.session_id,
            thesis_id: ctx.thesis_id,
            condition: 'C',
            turn_index: 1,
            current_topic: 'research_problem',
            current_agent: 'RESEARCH_AGENT',
            followups_on_current_topic: 0,
            max_followups_per_topic: 3,
            covered_topics: [],
            asked_topics: ['research_problem'],
            resolved_topics: [],
            unresolved_issues: [],
            history: [{
              turn_id: turnId,
              turn_index: 1,
              agent_role: 'RESEARCH_AGENT',
              strategy: 'OPENING',
              raw_ai_question: 'Mục tiêu nghiên cứu cốt lõi là gì?',
              student_answer: null,
              evidence_chunks: evidence,
            }],
            domain_context: ctx.domain_context,
            last_retrieved_chunks: [{ chunk_id: chunkId, page_number: 1, content: 'Trích dẫn kiểm thử.', score: 0.9 }],
            last_retrieval_query: 'mục tiêu nghiên cứu',
          },
        },
      };
    },
    async next(ctx) {
      onCall();
      const nextTurnId = randomUUID();
      const prevSnap = ctx.state_snapshot.state;
      const evidence = [{ chunk_id: chunkId, page_number: 2, snippet: 'Trích dẫn tiếp theo.' }];
      const updatedHistory = prevSnap.history.map(h =>
        h.turn_id === ctx.current_turn_id ? { ...h, student_answer: ctx.student_answer } : h,
      );
      updatedHistory.push({
        turn_id: nextTurnId,
        turn_index: prevSnap.turn_index + 1,
        agent_role: 'METHOD_AGENT',
        strategy: 'CLARIFY',
        raw_ai_question: 'Hãy làm rõ phương pháp thực nghiệm.',
        student_answer: null,
        evidence_chunks: evidence,
      });
      const techLog = {
        call_id: randomUUID(),
        model_name: 'mock-ai-test',
        input_tokens: 120,
        output_tokens: 25,
        latency_ms: 12,
      };
      return {
        turn_id: nextTurnId,
        agent_role: 'METHOD_AGENT',
        strategy: 'CLARIFY',
        raw_ai_question: 'Hãy làm rõ phương pháp thực nghiệm.',
        evidence_chunks: evidence,
        answer_assessment: 'M2_PARTIAL',
        tech_log: techLog,
        tech_logs: [],
        state_snapshot: {
          schema_version: 1,
          current_turn_id: nextTurnId,
          state: {
            ...prevSnap,
            turn_index: prevSnap.turn_index + 1,
            current_agent: 'METHOD_AGENT',
            history: updatedHistory,
          },
        },
      };
    },
  };
}

test('Item 4 & 11: Payload userId/role spoofing rejected across submit/end/lecturer and quota tasks isolated by ownership (positive + negative controls)', async () => {
  // Part A: AI-mode sessionService positive & negative controls for quota (provider calls + aiAssessmentJob)
  const store = createMultiAccountStore();
  let aiProviderCalls = 0;
  const mockAiProvider = makeMockAiProvider(() => { aiProviderCalls++; });

  const docA = await store.documentService.create(
    { temporaryPath: '/tmp/a.part', title: 'Spoof Check', file_name: 's.pdf' },
    authOf(STUDENT_A),
  );
  // Mark docA READY with valid 7-field DomainContext so AI-mode session creation is eligible
  const domainContextA = makeValidDomainContext(docA.id);
  Object.assign(store.documents.get(docA.id), {
    status: 'READY',
    totalPages: 12,
    domainContext: domainContextA,
  });

  // Create AI-mode sessionService sharing the exact same store DB
  const aiSvc = createSessionService({
    db: store.db,
    openingProvider: () => mockAiProvider,
    resolve: () => mockAiProvider,
  });

  // Negative control: STUDENT_B / LECTURER_A cannot start AI-mode session -> 0 AI calls, 0 sessions
  await assert.rejects(aiSvc.create({ thesis_id: docA.id }, authOf(STUDENT_B)), { code: 'DOCUMENT_NOT_FOUND' });
  await assert.rejects(aiSvc.create({ thesis_id: docA.id }, authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  assert.equal(aiProviderCalls, 0);
  assert.equal(store.sessions.size, 0);

  // Positive control: STUDENT_A starts AI-mode session and answers turn 1
  const sessA = await aiSvc.create({ thesis_id: docA.id }, authOf(STUDENT_A));
  assert.equal(aiProviderCalls, 1);

  // Payload spoofing on submit & end rejected BEFORE calling AI provider or mutating session/jobs
  await assert.rejects(
    aiSvc.submit(
      sessA.session_id,
      { turn_id: sessA.current_turn.turn_id, student_answer: 'Ans', input_mode: 'CHAT', userId: STUDENT_B.id },
      authOf(STUDENT_A),
    ),
    { code: 'UNEXPECTED_FIELD' },
  );
  await assert.rejects(
    aiSvc.end(sessA.session_id, { role: 'LECTURER' }, authOf(STUDENT_A)),
    { code: 'UNEXPECTED_FIELD' },
  );
  assert.equal(aiProviderCalls, 1);

  // STUDENT_A submits turn 1 so the session is eligible to enqueue aiAssessmentJob on end()
  await aiSvc.submit(
    sessA.session_id,
    { turn_id: sessA.current_turn.turn_id, student_answer: 'Câu trả lời hợp lệ', input_mode: 'CHAT' },
    authOf(STUDENT_A),
  );
  assert.equal(aiProviderCalls, 2);

  // Negative control: unauthorized end by STUDENT_B / LECTURER_A must NOT enqueue aiAssessmentJob
  await assert.rejects(aiSvc.end(sessA.session_id, {}, authOf(STUDENT_B)), { code: 'SESSION_NOT_FOUND' });
  await assert.rejects(aiSvc.end(sessA.session_id, {}, authOf(LECTURER_A)), { code: 'NOT_AUTHORIZED' });
  assert.equal(store.jobs.length, 0);
  assert.equal(store.sessions.get(sessA.session_id).status, 'ACTIVE');

  // Positive control: authorized end by STUDENT_A on the EXACT same AI-mode session enqueues 1 aiAssessmentJob
  const endedA = await aiSvc.end(sessA.session_id, {}, authOf(STUDENT_A));
  assert.equal(endedA.status, 'COMPLETED');
  assert.equal(store.jobs.length, 1);
  assert.equal(store.jobs[0].sessionId, sessA.session_id);

  // Payload spoofing on lecturer draft/lock rejected without creating review
  store.seedAiPreHitl(sessA.session_id);
  await assert.rejects(
    store.lecturerService.execute('draft', sessA.session_id, authOf(LECTURER_A), {
      revision: 0,
      draft: { comment: 'x', override_reason: '' },
      userId: LECTURER_B.id,
    }),
    { code: 'UNEXPECTED_FIELD' },
  );
  await assert.rejects(
    store.lecturerService.execute('lock', sessA.session_id, authOf(LECTURER_A), {
      revision: 0,
      role: 'LECTURER',
      assessment: makeScore(sessA.session_id, 3, 'LECTURER_INDEPENDENT'),
    }),
    { code: 'UNEXPECTED_FIELD' },
  );
  assert.equal(store.hitlReviews.size, 0);

  // Part B: assessmentService ownership isolation with IDENTICAL schema-valid AI sharedState
  const savedSession = store.sessions.get(sessA.session_id);
  const savedTurns = store.turns.get(sessA.session_id);
  assert.ok(savedSession.sharedState && savedSession.sharedState.provider.mode === 'AI');

  async function runAssessmentWithDocOwner(docOwnerId) {
    let evaluateCalls = 0;
    let jobStatus = 'PENDING';
    let lastErrorCode = null;
    const createdAssessments = [];
    const sessionRow = {
      ...structuredClone(savedSession),
      document: { userId: docOwnerId },
      turns: structuredClone(savedTurns),
      assessments: [],
    };
    const assessmentDb = {
      aiAssessmentJob: {
        async updateManyAndReturn() { return [{ attempt: 1 }]; },
        async findFirst() { return { sessionId: sessA.session_id }; },
        async updateMany({ data }) {
          if (data.status) jobStatus = data.status;
          if (data.lastErrorCode) lastErrorCode = data.lastErrorCode;
          return { count: 1 };
        },
      },
      async $transaction(fn) {
        return fn({
          defenseSession: { async findUnique() { return sessionRow; } },
          aiAssessmentJob: {
            async updateMany({ data }) {
              if (data.status) jobStatus = data.status;
              return { count: 1 };
            },
          },
          assessment: {
            async create({ data }) {
              createdAssessments.push(data);
              return data;
            },
          },
          technicalLog: {
            async createMany() { return { count: 0 }; },
            async findMany() { return []; },
          },
        });
      },
    };
    const svc = createAssessmentService({
      db: assessmentDb,
      client: {
        async evaluate(payload) {
          evaluateCalls++;
          assert.equal(payload.session_id, sessA.session_id);
          return {
            dimensions: makeDimensions(3, 'Đánh giá mock', [1]),
            overall_feedback: 'Nhận xét mock',
            logs: [],
          };
        },
      },
    });
    await svc.run(sessA.session_id);
    return { evaluateCalls, jobStatus, lastErrorCode, createdAssessments };
  }

  // Negative control: cross-owner mismatch (session.userId=STUDENT_A, document.userId=STUDENT_B) -> 0 AI calls, INELIGIBLE_SESSION
  const crossOwner = await runAssessmentWithDocOwner(STUDENT_B.id);
  assert.equal(crossOwner.evaluateCalls, 0);
  assert.equal(crossOwner.jobStatus, 'FAILED');
  assert.equal(crossOwner.lastErrorCode, 'INELIGIBLE_SESSION');
  assert.equal(crossOwner.createdAssessments.length, 0);

  // Positive control: same owner (session.userId=STUDENT_A, document.userId=STUDENT_A) with IDENTICAL sharedState -> 1 AI call, SUCCEEDED
  const sameOwner = await runAssessmentWithDocOwner(STUDENT_A.id);
  assert.equal(sameOwner.evaluateCalls, 1);
  assert.equal(sameOwner.jobStatus, 'SUCCEEDED');
  assert.equal(sameOwner.lastErrorCode, null);
  assert.equal(sameOwner.createdAssessments.length, 1);
  assert.equal(sameOwner.createdAssessments[0].scorerType, 'AI_PRE_HITL');
});

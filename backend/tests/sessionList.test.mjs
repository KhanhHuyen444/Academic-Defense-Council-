import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createApp } from '../dist/app.js';
import { mapListSessions } from '../dist/mappers/sessionMapper.js';
import { createSessionService } from '../dist/services/sessionService.js';
import { SessionMetadataError } from '../dist/types/sessionError.js';

const STUDENT_A = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'student@demo.edu',
  role: 'STUDENT',
};
const STUDENT_B = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'other@demo.edu',
  role: 'STUDENT',
};

const SESSION_OLDER = {
  id: '10000000-0000-4000-8000-000000000001',
  thesisId: '20000000-0000-4000-8000-000000000001',
  userId: STUDENT_A.id,
  condition: 'C',
  status: 'COMPLETED',
  startedAt: new Date('2026-12-26T08:00:00.000Z'),
  endedAt: new Date('2026-12-26T08:15:00.000Z'),
  document: { title: 'Luận văn cũ hơn' },
  _count: { turns: 3 },
  // Extra private/internal fields to verify DTO leak prevention
  sharedState: { secret: true, state_snapshot: { history: [] } },
  turns: [{ id: '30000000-0000-4000-8000-000000000001', rawAiQuestion: 'hidden' }],
  techLogs: [{ callId: '40000000-0000-4000-8000-000000000001' }],
  assessments: [{ id: '50000000-0000-4000-8000-000000000001' }],
  independentLocked: true,
  hitlApproved: true,
};

const SESSION_NEWER = {
  id: '10000000-0000-4000-8000-000000000002',
  thesisId: '20000000-0000-4000-8000-000000000002',
  userId: STUDENT_A.id,
  condition: 'C',
  status: 'ACTIVE',
  startedAt: new Date('2026-12-27T09:00:00.000Z'),
  endedAt: null,
  document: { title: 'Luận văn mới nhất' },
  _count: { turns: 1 },
  sharedState: { schema_version: 1 },
  independentLocked: false,
  hitlApproved: false,
};

const SESSION_OTHER_USER = {
  id: '10000000-0000-4000-8000-000000000003',
  thesisId: '20000000-0000-4000-8000-000000000003',
  userId: STUDENT_B.id,
  condition: 'C',
  status: 'ACTIVE',
  startedAt: new Date('2026-12-28T10:00:00.000Z'),
  endedAt: null,
  document: { title: 'Luận văn của sinh viên khác' },
  _count: { turns: 5 },
};

async function startHarness(t, service) {
  const app = createApp(undefined, { service });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return (path, headers = {}) => new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: server.address().port, path, headers, method: 'GET' },
      res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function makeMockDb(allRows, usersById) {
  const queries = [];
  const db = {
    $transaction: async (fn, opts) => {
      assert.equal(opts.isolationLevel, 'RepeatableRead');
      const tx = {
        user: {
          findUnique: async ({ where }) => usersById.get(where.id) ?? null,
        },
        defenseSession: {
          findMany: async args => {
            queries.push(args);
            const filtered = allRows.filter(
              r => r.userId === args.where.userId && r.userId === args.where.document.userId,
            );
            return [...filtered].sort((a, b) => {
              const diff = b.startedAt.getTime() - a.startedAt.getTime();
              return diff !== 0 ? diff : b.id.localeCompare(a.id);
            });
          },
        },
      };
      return fn(tx);
    },
  };
  return { db, queries };
}

test('GET /api/sessions returns ordered list with thesis_title, turn_count, Prisma select/_count, and zero DTO leaks', async t => {
  const users = new Map([
    [STUDENT_A.id, { role: 'STUDENT', email: STUDENT_A.email }],
    [STUDENT_B.id, { role: 'STUDENT', email: STUDENT_B.email }],
  ]);
  const { db, queries } = makeMockDb([SESSION_OLDER, SESSION_OTHER_USER, SESSION_NEWER], users);
  const service = createSessionService({ db });

  const result = await service.list(STUDENT_A);
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].where, { userId: STUDENT_A.id, document: { userId: STUDENT_A.id } });
  assert.deepEqual(queries[0].orderBy, [{ startedAt: 'desc' }, { id: 'desc' }]);
  assert.deepEqual(queries[0].select, {
    id: true,
    thesisId: true,
    condition: true,
    status: true,
    startedAt: true,
    endedAt: true,
    document: { select: { title: true } },
    _count: { select: { turns: true } },
  });
  assert.equal(queries[0].include, undefined);

  assert.equal(result.sessions.length, 2);
  // Ordered by startedAt DESC
  assert.deepEqual(result.sessions, [
    {
      session_id: SESSION_NEWER.id,
      thesis_id: SESSION_NEWER.thesisId,
      condition: 'C',
      status: 'ACTIVE',
      started_at: '2026-12-27T09:00:00.000Z',
      ended_at: null,
      thesis_title: 'Luận văn mới nhất',
      turn_count: 1,
    },
    {
      session_id: SESSION_OLDER.id,
      thesis_id: SESSION_OLDER.thesisId,
      condition: 'C',
      status: 'COMPLETED',
      started_at: '2026-12-26T08:00:00.000Z',
      ended_at: '2026-12-26T08:15:00.000Z',
      thesis_title: 'Luận văn cũ hơn',
      turn_count: 3,
    },
  ]);

  // Verify no internal fields leaked on any item
  const allowedKeys = [
    'condition',
    'ended_at',
    'session_id',
    'started_at',
    'status',
    'thesis_id',
    'thesis_title',
    'turn_count',
  ];
  for (const item of result.sessions) {
    assert.deepEqual(Object.keys(item).sort(), allowedKeys);
  }

  // Verify via HTTP layer as well (200, Cache-Control: no-store, strips conditional headers)
  const get = await startHarness(t, { list: user => service.list({ ...STUDENT_A, role: user.role }) });
  const res = await get('/api/sessions', {
    'x-demo-role': 'STUDENT',
    'if-none-match': '"etag"',
    'if-modified-since': 'Wed, 21 Oct 2015 07:28:00 GMT',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(res.text), result);
});

test('GET /api/sessions returns empty array when student has no sessions and isolates ownership', async () => {
  const users = new Map([
    [STUDENT_A.id, { role: 'STUDENT', email: STUDENT_A.email }],
    [STUDENT_B.id, { role: 'STUDENT', email: STUDENT_B.email }],
  ]);
  const { db } = makeMockDb([SESSION_OTHER_USER], users);
  const service = createSessionService({ db });

  const resultA = await service.list(STUDENT_A);
  assert.deepEqual(resultA, { sessions: [] });

  const resultB = await service.list(STUDENT_B);
  assert.equal(resultB.sessions.length, 1);
  assert.equal(resultB.sessions[0].session_id, SESSION_OTHER_USER.id);
  assert.equal(resultB.sessions[0].turn_count, 5);
});

test('GET /api/sessions enforces 401 INVALID_USER and 403 NOT_AUTHORIZED', async t => {
  const service = createSessionService({
    db: { $transaction: async () => assert.fail('unexpected DB access') },
  });
  const get = await startHarness(t, service);

  for (const role of ['LECTURER', 'ADMIN']) {
    const res = await get('/api/sessions', { 'x-demo-role': role });
    assert.equal(res.status, 403);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(res.text), {
      error: { code: 'NOT_AUTHORIZED', message: 'Access denied.' },
    });
  }

  const savedBypass = process.env.AUTH_DEMO_BYPASS;
  try {
    process.env.AUTH_DEMO_BYPASS = 'false';
    const res = await get('/api/sessions');
    assert.equal(res.status, 401);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(res.text), {
      error: { code: 'INVALID_USER', message: 'Authentication required.' },
    });
  } finally {
    if (savedBypass === undefined) delete process.env.AUTH_DEMO_BYPASS;
    else process.env.AUTH_DEMO_BYPASS = savedBypass;
  }
});

test('mapListSessions rejects corrupted thesis_title or invalid turn_count', () => {
  assert.throws(
    () => mapListSessions([{ ...SESSION_NEWER, document: { title: null } }]),
    SessionMetadataError,
  );
  assert.throws(
    () => mapListSessions([{ ...SESSION_NEWER, _count: { turns: -1 } }]),
    SessionMetadataError,
  );
  assert.throws(
    () => mapListSessions([{ ...SESSION_NEWER, _count: { turns: 1.5 } }]),
    SessionMetadataError,
  );
  // Zero turns is valid at mapper level
  const zero = mapListSessions([{ ...SESSION_NEWER, _count: { turns: 0 } }]);
  assert.equal(zero.sessions[0].turn_count, 0);
});

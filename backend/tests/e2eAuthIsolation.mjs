/**
 * D11.3 Post-D11.1 HTTP Auth Multi-Account E2E Verification Script.
 *
 * Preconditions (NEVER run against production DB or real Gemini):
 * - D11.1 real authentication (/api/auth/login) is integrated and AUTH_DEMO_BYPASS=false.
 * - Backend runs against a dedicated isolated test database with MOCK question provider.
 * - Four synthetic test accounts exist (STUDENT_A, STUDENT_B, LECTURER_A, LECTURER_B).
 *
 * Usage:
 *   E2E_AUTH_READY=true \
 *   BASE_URL=http://127.0.0.1:4000 \
 *   E2E_STUDENT_A_EMAIL=... E2E_STUDENT_A_PASSWORD=... \
 *   E2E_STUDENT_B_EMAIL=... E2E_STUDENT_B_PASSWORD=... \
 *   E2E_LECTURER_A_EMAIL=... E2E_LECTURER_A_PASSWORD=... \
 *   E2E_LECTURER_B_EMAIL=... E2E_LECTURER_B_PASSWORD=... \
 *   node tests/e2eAuthIsolation.mjs
 *
 * Output statuses:
 * - PASS:    All multi-account auth & data isolation checks passed (exit 0).
 * - NOT RUN: Preconditions / env vars not provided (exit 0; safe dry check).
 * - FAIL:    An assertion or HTTP check failed (exit 1).
 */

import assert from 'node:assert/strict';
import { blankPdf } from './blankPdf.mjs';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const LOGIN_PATH = process.env.E2E_LOGIN_PATH || '/api/auth/login';
const REQUIRED_ENV = [
  'E2E_STUDENT_A_EMAIL',
  'E2E_STUDENT_A_PASSWORD',
  'E2E_STUDENT_B_EMAIL',
  'E2E_STUDENT_B_PASSWORD',
  'E2E_LECTURER_A_EMAIL',
  'E2E_LECTURER_A_PASSWORD',
  'E2E_LECTURER_B_EMAIL',
  'E2E_LECTURER_B_PASSWORD',
];

function checkPreconditions() {
  if (process.env.NODE_ENV === 'production') {
    return 'Refusing to run against NODE_ENV=production.';
  }
  if (process.env.E2E_AUTH_READY !== 'true') {
    return 'Set E2E_AUTH_READY=true after D11.1 authentication is integrated on a dedicated test DB.';
  }
  const missing = REQUIRED_ENV.filter(name => !process.env[name]?.trim());
  if (missing.length > 0) {
    return `Missing required test account env vars: ${missing.join(', ')}`;
  }
  return null;
}

async function login(label, email, password) {
  const res = await fetch(`${BASE_URL}${LOGIN_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json().catch(() => ({}));
  assert.equal(res.status, 200, `Login failed for ${label}: HTTP ${res.status}`);

  const token = body.token || body.accessToken || body.access_token;
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  assert.ok(token || cookie, `Login response for ${label} returned neither Bearer token nor Set-Cookie`);
  return headers;
}

async function callJson(path, { method = 'GET', headers = {}, body } = {}) {
  const reqHeaders = { Accept: 'application/json', ...headers };
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE_URL}${path}`, { method, headers: reqHeaders, body: payload });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, cacheControl: res.headers.get('cache-control') };
}

function assertNoInternalLeak(json) {
  const text = JSON.stringify(json);
  for (const forbidden of ['passwordHash', 'sharedState', 'technical_logs', 'techLogs', 'override_reason']) {
    assert.ok(!text.includes(forbidden), `Forbidden internal field leaked in student payload: ${forbidden}`);
  }
}

async function main() {
  const skipReason = checkPreconditions();
  if (skipReason) {
    console.log(`[D11.3 E2E] STATUS: NOT RUN — ${skipReason}`);
    return;
  }

  console.log(`[D11.3 E2E] Running against ${BASE_URL} (isolated test environment)`);

  // 1. Verify backend is NOT in demo bypass mode and rejects unauthenticated requests with 401
  const health = await callJson('/api/health');
  assert.equal(health.status, 200, 'GET /api/health must return 200');
  assert.equal(health.json?.demoBypass, false, 'Backend must run with AUTH_DEMO_BYPASS=false for E2E Auth test');

  assert.equal((await callJson('/api/sessions')).status, 401, 'Unauthenticated GET /api/sessions must return 401');
  assert.equal((await callJson('/api/lecturer/sessions')).status, 401, 'Unauthenticated GET /api/lecturer/sessions must return 401');

  // 2. Authenticate 4 distinct synthetic test accounts (never print tokens or passwords)
  const studentA = await login('STUDENT_A', process.env.E2E_STUDENT_A_EMAIL, process.env.E2E_STUDENT_A_PASSWORD);
  const studentB = await login('STUDENT_B', process.env.E2E_STUDENT_B_EMAIL, process.env.E2E_STUDENT_B_PASSWORD);
  const lecturerA = await login('LECTURER_A', process.env.E2E_LECTURER_A_EMAIL, process.env.E2E_LECTURER_A_PASSWORD);
  const lecturerB = await login('LECTURER_B', process.env.E2E_LECTURER_B_EMAIL, process.env.E2E_LECTURER_B_PASSWORD);

  // 3. STUDENT_A uploads a blank test PDF; STUDENT_B -> 404, LECTURER_A -> 403
  const form = new FormData();
  form.append('title', 'D11.3 E2E Isolation Fixture');
  form.append('file', new Blob([blankPdf()], { type: 'application/pdf' }), 'e2e-isolation.pdf');
  const uploaded = await callJson('/api/documents/upload', { method: 'POST', headers: studentA, body: form });
  assert.equal(uploaded.status, 201, `Expected 201 upload, got ${uploaded.status}`);
  const thesisId = uploaded.json.thesis_id;

  assert.equal((await callJson(`/api/documents/${thesisId}/status`, { headers: studentA })).status, 200);
  assert.equal((await callJson(`/api/documents/${thesisId}/status`, { headers: studentB })).status, 404);
  assert.equal((await callJson(`/api/documents/${thesisId}/status`, { headers: lecturerA })).status, 403);

  // 4. STUDENT_B and LECTURER_A cannot create a session on STUDENT_A's thesis
  assert.equal(
    (await callJson('/api/sessions', { method: 'POST', headers: studentB, body: { thesis_id: thesisId } })).status,
    404,
  );
  assert.equal(
    (await callJson('/api/sessions', { method: 'POST', headers: lecturerA, body: { thesis_id: thesisId } })).status,
    403,
  );

  // 5. STUDENT_A creates session, submits turn 1, ends session; STUDENT_B cannot read/submit/end
  const created = await callJson('/api/sessions', {
    method: 'POST',
    headers: studentA,
    body: { thesis_id: thesisId },
  });
  assert.equal(created.status, 201, `Expected 201 session create, got ${created.status}`);
  const sessionId = created.json.session_id;
  const turnId = created.json.current_turn.turn_id;

  assert.equal((await callJson(`/api/sessions/${sessionId}`, { headers: studentB })).status, 404);
  assert.equal(
    (await callJson(`/api/sessions/${sessionId}/turns`, {
      method: 'POST',
      headers: studentB,
      body: { turn_id: turnId, student_answer: 'Unauthorized answer', input_mode: 'CHAT' },
    })).status,
    404,
  );
  assert.equal(
    (await callJson(`/api/sessions/${sessionId}/end`, { method: 'POST', headers: studentB, body: {} })).status,
    404,
  );

  const listB = await callJson('/api/sessions', { headers: studentB });
  assert.equal(listB.status, 200);
  assert.ok(!listB.json.sessions.some(s => s.session_id === sessionId), 'STUDENT_B must not see STUDENT_A session');

  assert.equal(
    (await callJson(`/api/sessions/${sessionId}/turns`, {
      method: 'POST',
      headers: studentA,
      body: { turn_id: turnId, student_answer: 'Câu trả lời hợp lệ cho E2E.', input_mode: 'CHAT' },
    })).status,
    200,
  );
  assert.equal(
    (await callJson(`/api/sessions/${sessionId}/end`, { method: 'POST', headers: studentA, body: {} })).status,
    200,
  );

  // 6. Pre-lock embargo & concurrent lecturer claim race
  assert.equal((await callJson(`/api/lecturer/sessions/${sessionId}/comparison`, { headers: lecturerA })).status, 409);
  assert.equal((await callJson(`/api/lecturer/sessions/${sessionId}`, { headers: studentA })).status, 403);

  const [claimA, claimB] = await Promise.all([
    callJson(`/api/lecturer/sessions/${sessionId}/draft`, {
      method: 'PUT',
      headers: lecturerA,
      body: { revision: 0, draft: { comment: 'Claim A', override_reason: '' } },
    }),
    callJson(`/api/lecturer/sessions/${sessionId}/draft`, {
      method: 'PUT',
      headers: lecturerB,
      body: { revision: 0, draft: { comment: 'Claim B', override_reason: '' } },
    }),
  ]);
  const statuses = [claimA.status, claimB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 404], `Expected [200, 404] for concurrent lecturer claim, got ${statuses}`);

  // 7. Unpublished result protection & zero internal leak
  const resA = await callJson(`/api/sessions/${sessionId}/result`, { headers: studentA });
  assert.equal(resA.status, 404);
  assert.equal(resA.json.error.code, 'RESULT_NOT_PUBLISHED');
  assertNoInternalLeak(resA.json);

  const resB = await callJson(`/api/sessions/${sessionId}/result`, { headers: studentB });
  assert.equal(resB.status, 404);
  assert.equal(resB.json.error.code, 'SESSION_NOT_FOUND');

  console.log('[D11.3 E2E] STATUS: PASS — All multi-account auth & data isolation checks passed.');
}

main().catch(error => {
  console.error('[D11.3 E2E] STATUS: FAIL —', error instanceof Error ? error.message : 'Unexpected failure');
  process.exit(1);
});

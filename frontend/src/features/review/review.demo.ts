import { question } from '@/services/mockData'
import { reviewFixtures } from './review.fixtures'
import type { AIAssessment, ReviewSession } from './review.types'

// Dedicated, stable identifiers for the development-only interactive HITL practice session.
export const interactiveDemoSessionId = 'd0000004-0000-4000-8000-000000000001'
export const interactiveDemoNotice =
  'Phiên thực hành — Dữ liệu mẫu phục vụ trình diễn quy trình đánh giá.'

// Copied verbatim from docs/API_CONTRACT.md §4.5 (AI_PRE_HITL response example).
// Do not invent scores, rationales, citations or qualitative topic mappings.
const contractSampleAI: AIAssessment = {
  session_id: interactiveDemoSessionId,
  scorer_type: 'AI_PRE_HITL',
  dimensions: {
    D1: { score: 3, evidence_turns: [1, 2], rationale: '...' },
    D2: { score: 3, evidence_turns: [2, 3], rationale: '...' },
    D3: { score: 2, evidence_turns: [3], rationale: '...' },
    D4: { score: 4, evidence_turns: [2, 3], rationale: '...' },
    D5: {
      score: 'NE-O',
      evidence_turns: [],
      rationale: 'Chưa có lượt hỏi về giới hạn nghiên cứu.',
    },
  },
  overall_feedback: 'Nhận xét tổng quan cho sinh viên...',
}

// Reuses the 3 opening/probe/clarify mock questions (turns 1–3 match §4.5 evidence_turns).
// Reuses existing [DEMO] student answers for turns 1–2; turn 3 remains unanswered.
const practiceSession: ReviewSession = {
  session_id: interactiveDemoSessionId,
  thesis_id: 'd0000004-0000-4000-8000-000000000002',
  condition: 'C',
  status: 'COMPLETED',
  started_at: '2026-11-30T02:00:00.000Z',
  ended_at: '2026-11-30T02:09:00.000Z',
  current_turn_id: null,
  student: {
    id: 'd0000004-0000-4000-8000-000000000003',
    name: '[DEMO] Sinh viên thực hành',
  },
  thesis_title: '[DEMO] Phiên thực hành chấm và duyệt',
  turns: [
    {
      ...question('d0000004-0000-4000-8000-000000000010', '2026-11-30T02:00:00.000Z', 0),
      student_answer: '[DEMO] Em tìm cách giúp người đọc tra cứu sách theo chủ đề.',
      input_mode: 'CHAT',
    },
    {
      ...question('d0000004-0000-4000-8000-000000000011', '2026-11-30T02:03:00.000Z', 1),
      student_answer: '[DEMO] Em so sánh thời gian tìm sách và số thao tác cần thực hiện.',
      input_mode: 'CHAT',
    },
    question('d0000004-0000-4000-8000-000000000012', '2026-11-30T02:06:00.000Z', 2),
  ],
  ai_pre_hitl: contractSampleAI,
  ai_public: true,
}

export function interactiveDemoSession() {
  return structuredClone(practiceSession)
}

export function isInteractiveDemo(sessionId: string) {
  return import.meta.env.DEV && sessionId.toLowerCase() === interactiveDemoSessionId
}

export function reviewCatalogue(includeDemo = import.meta.env.DEV) {
  return includeDemo ? [interactiveDemoSession(), ...reviewFixtures()] : reviewFixtures()
}

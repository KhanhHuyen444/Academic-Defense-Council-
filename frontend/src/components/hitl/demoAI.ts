import type { Rubric3Assessment } from '@/types/contract'

// Loaded only by the development fixture after independent submission.
export function sample(session_id: string): Rubric3Assessment {
  return {
    session_id, scorer_type: 'AI_PRE_HITL', overall_feedback: 'Cần mở rộng giai đoạn kiểm thử.',
    dimensions: {
      D1: {score: 3, rationale: 'Giải thích mục tiêu và phạm vi dữ liệu.', evidence_turns: [1,2]},
      D2: {score: 3, rationale: 'Liên kết cách chia dữ liệu với rủi ro dùng thông tin tương lai.', evidence_turns: [2]},
      D3: {score: 2, rationale: 'Có số liệu nhưng chưa giải thích cách đo sai số.', evidence_turns: [2]},
      D4: {score: 4, rationale: 'Trả lời trực tiếp câu hỏi về khả năng áp dụng.', evidence_turns: [3]},
      D5: {score: 3, rationale: 'Nêu giới hạn thời gian và cách kiểm tra thêm.', evidence_turns: [3]},
    },
  }
}

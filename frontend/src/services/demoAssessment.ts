import type { DefenseTurn, Rubric3Assessment } from '@/types/contract'

// Rubric 3 labels and independent example from feat/voice-hitl (79b4a97).
// Never attach these scores or evidence references to a student's transcript.
export const dimensionNames = {
  D1: 'Research Understanding',
  D2: 'Academic Argumentation',
  D3: 'Evidence-based Justification',
  D4: 'Responsiveness',
  D5: 'Critical Reflection',
} satisfies Record<keyof Rubric3Assessment['dimensions'], string>

export const demoAssessment: Rubric3Assessment = {
  session_id: 'rubric-example', scorer_type: 'AI_PRE_HITL', overall_feedback: 'Cần mở rộng giai đoạn kiểm thử.',
  dimensions: {
    D1: {score: 3, rationale: 'Giải thích mục tiêu và phạm vi dữ liệu.', evidence_turns: [1,2]},
    D2: {score: 3, rationale: 'Liên kết cách chia dữ liệu với rủi ro dùng thông tin tương lai.', evidence_turns: [2]},
    D3: {score: 2, rationale: 'Có số liệu nhưng chưa giải thích cách đo sai số.', evidence_turns: [2]},
    D4: {score: 4, rationale: 'Trả lời trực tiếp câu hỏi về khả năng áp dụng.', evidence_turns: [3]},
    D5: {score: 3, rationale: 'Nêu giới hạn thời gian và cách kiểm tra thêm.', evidence_turns: [3]},
  },
}

// Display-only example. Rubric3Assessment has no aggregate score.
export const demoOverview = '3/4'

// Inventory forecasting example from the team's HITL demo.
export const demoTurns: Pick<DefenseTurn, 'turn_id' | 'turn_index' | 'agent_role' | 'raw_ai_question' | 'student_answer' | 'input_mode'>[] = [
  {
    turn_id: 'sample-1', turn_index: 1, agent_role: 'RESEARCH_AGENT',
    raw_ai_question: 'Em muốn giải quyết vấn đề nào?',
    student_answer: 'Em dự báo nhu cầu tồn kho theo tuần cho từng sản phẩm để hỗ trợ phân bổ nguồn lực.',
  },
  {
    turn_id: 'sample-2', turn_index: 2, agent_role: 'METHOD_AGENT',
    raw_ai_question: 'Vì sao em chia tập dữ liệu theo thời gian?',
    student_answer: 'Em dùng 8 tuần cuối để kiểm thử nhằm tránh dùng dữ liệu tương lai khi huấn luyện. Sai số giảm từ 18% xuống 14%.',
  },
  {
    turn_id: 'sample-3', turn_index: 3, agent_role: 'CRITICAL_REVIEWER',
    raw_ai_question: 'Kết quả có áp dụng được cho các giai đoạn khác không?',
    student_answer: 'Dữ liệu chỉ có một năm nên chưa thể khẳng định mô hình dự báo tốt nhu cầu mùa lễ. Em sẽ kiểm thử thêm trên nhiều năm.',
  },
]

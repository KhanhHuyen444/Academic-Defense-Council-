import type { AgentRole, DomainContext, EvidenceChunk, QuestionStrategy } from '@/types/contract'
import type { PendingTurn } from '@/types/api'

// UI fixtures only. No PDF processing, retrieval or agent orchestration.
export function demoContext(thesis_id: string): DomainContext {
  return {
    thesis_id,
    field: '[DEMO] Hệ thống thông tin',
    topic: '[DEMO] Tra cứu tài liệu thư viện',
    technologies: ['React', 'PostgreSQL'],
    methodology: '[DEMO] Thiết kế và thử nghiệm nguyên mẫu',
    key_objectives: ['Minh họa quy trình tra cứu tài liệu'],
    summary: '[DEMO] Dữ liệu giao diện mẫu, không trích xuất từ tệp PDF.',
  }
}

const questions: [AgentRole, QuestionStrategy, string][] = [
  ['RESEARCH_AGENT', 'OPENING', 'Vấn đề nghiên cứu chính của đề tài là gì?'],
  ['METHOD_AGENT', 'PROBE', 'Bạn lựa chọn phương pháp đánh giá dựa trên tiêu chí nào?'],
  ['CRITICAL_REVIEWER', 'CLARIFY', 'Giới hạn nào có thể ảnh hưởng đến kết luận của bạn?'],
  ['RESEARCH_AGENT', 'MOVE_ON', 'Bạn đề xuất hướng nghiên cứu tiếp theo như thế nào?'],
]

export function question(turn_id: string, created_at: string, index: number): PendingTurn {
  const [agent_role, strategy, text] = questions[index === 0 ? 0 : 1 + (index - 1) % (questions.length - 1)]
  return { turn_id, created_at, turn_index: index + 1, agent_role, strategy,
    raw_ai_question: '[DEMO] ' + text, evidence_chunks: [] }
}

// Separate UI preview. Never attach this to §7 MOCK responses.
export function demoCitations(): EvidenceChunk[] {
  return [{
    chunk_id: 'f2840592-fdf0-48c9-b3c5-3e7bc93c5c24',
    page_number: 1,
    snippet: '[DEMO] Ví dụ minh họa trích dẫn về quy trình tra cứu. Không lấy từ PDF đã chọn.',
  }]
}

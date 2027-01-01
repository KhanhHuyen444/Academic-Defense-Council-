export const id = n => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0')
const started_at = '2026-12-20T18:15:00Z'
const ended_at = '2026-12-20T19:00:00Z'
export function fixture(n = 0, approved = false) {
  const session_id = id(n)
  const turns = ['RESEARCH_AGENT','METHOD_AGENT','CRITICAL_REVIEWER'].map((agent_role, i) => ({
    turn_id: id(100 + n * 10 + i), turn_index: i + 1, agent_role, created_at: started_at,
    strategy: ['OPENING','PROBE','CLARIFY'][i],
    raw_ai_question: ['Phạm vi nghiên cứu là gì?', 'Vì sao chọn ' + 'phươngpháp'.repeat(22) + '?', 'Giới hạn là gì?'][i],
    ...(i === 0 ? { student_answer: 'Dòng đầu tiên.\n\n  Đoạn thứ hai: tiếng Việt.', input_mode: 'CHAT' } :
      i === 1 ? { student_answer: 'Giọng nói đã lưu. ' + 'Kiểmchứng'.repeat(20), input_mode: 'VOICE' } : {}),
    evidence_chunks: i === 2 ? [] : [{ chunk_id: id(90), page_number: 3,
      snippet: 'Trích dẫn: ' + 'Nghiêncứu'.repeat(20) }],
  }))
  const score = scorer_type => ({
    session_id, scorer_type, overall_feedback: scorer_type === 'LECTURER_INDEPENDENT' ? 'Nhận xét độc lập' : 'PRIVATE_ASSESSMENT',
    dimensions: Object.fromEntries([1,2,3,4,5].map(k => ['D' + k, { score: 3, evidence_turns: [1],
      rationale: scorer_type === 'LECTURER_INDEPENDENT' ? 'Minh chứng độc lập' : 'PRIVATE_REASON' }])),
  })
  return {
    session_id, thesis_id: id(10 + n), condition: 'C', status: 'COMPLETED', started_at, ended_at,
    student: { id: id(n + 20), name: approved ? 'Minh An' : 'Đặng Ánh' },
    thesis_title: approved ? 'Thư viện số' : 'Biên bản nghiên cứu ' + n,
    current_turn_id: null, turns, ai_public: false, ai_pre_hitl: approved ? score('AI_PRE_HITL') : null,
    review: { session_id, review_status: approved ? 'APPROVED' : 'PENDING', revision: approved ? 2 : 0,
      updated_at: approved ? ended_at : null, draft: { comment: '', override_reason: '' },
      independent: approved ? score('LECTURER_INDEPENDENT') : null, independent_locked: approved,
      review_reason: null, final_post_hitl: approved ? {
        ...score('FINAL_POST_HITL'), overall_feedback: 'Nhận xét chính thức',
        dimensions: Object.fromEntries([1,2,3,4,5].map(i => ['D' + i,
          { score: 3, evidence_turns: [1], rationale: 'Diễn giải chính thức' }])),
      } : null,
      lecturer: approved ? { id: id(50), name: 'Reviewer' } : null, approved_at: approved ? ended_at : null },
  }
}

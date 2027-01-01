export function sessionDto(detail) {
  const { session_id, thesis_id, condition, status, started_at, ended_at, current_turn_id, turns } = detail
  return { session_id, thesis_id, condition, status, started_at, ended_at, current_turn_id, turns }
}

export function publication(detail) {
  const { review, session_id, student, thesis_title, started_at, ended_at, turns } = detail
  if (review.review_status !== 'APPROVED') return { status: 404,
    json: { error: { code: 'RESULT_NOT_PUBLISHED', message: 'Result not published.' } } }
  const { dimensions, scorer_type, overall_feedback } = review.final_post_hitl
  return { json: { session_id, thesis_title, student_name: student.name, started_at, ended_at,
    turn_count: turns.length, review_status: review.review_status, ai_visible: false, ai_pre_hitl: null,
    published: { lecturer_name: review.lecturer.name, approved_at: review.approved_at,
      assessment: { session_id, scorer_type, dimensions, overall_feedback } } } }
}

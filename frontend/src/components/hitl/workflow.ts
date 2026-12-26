import type { DefenseTurn, Rubric3Assessment as Result, RubricScoreValue } from '@/types/contract'

// Rubric 3, pp. 89–92. Internal view models only.
export const rubric = {
  D1: ['Research Understanding',
    'Giải thích nội dung nghiên cứu khớp với khóa luận.',
    'Nhất quán giữa các lượt về cùng nội dung khóa luận.',
    'Các yếu tố cốt lõi sinh viên tự nêu so với danh mục.',
  ],
  D2: ['Academic Argumentation',
    'Nêu tuyên bố, quan điểm hoặc quyết định học thuật xác định được.',
    'Có lý lẽ nối căn cứ với tuyên bố.',
    'Các bước lập luận hợp lý, không tự mâu thuẫn.',
  ],
  D3: ['Evidence-based Justification',
    'Nêu căn cứ cụ thể hỗ trợ tuyên bố.',
    'Căn cứ liên quan trực tiếp tới tuyên bố.',
    'Phạm vi tuyên bố tương xứng với căn cứ.',
    'Căn cứ truy được về khóa luận hoặc nguồn truy xuất.',
  ],
  D4: ['Responsiveness',
    'Giải quyết đúng trọng tâm và đủ các phần của câu hỏi.',
    'Làm rõ đúng điểm hoặc nêu rõ điều chưa biết.',
    'Phản hồi trực tiếp điểm chất vấn.',
  ],
  D5: ['Critical Reflection',
    'Nêu giới hạn, giả định hoặc điểm yếu cụ thể của công trình.',
    'Giải thích ảnh hưởng của giới hạn tới kết quả, kết luận hoặc diễn giải.',
    'Nêu phương án thay thế hoặc hướng cải thiện liên quan đến giới hạn.',
    'Định vị công trình trong bối cảnh tài liệu hoặc lĩnh vực.',
  ],
}
export type Dimension = keyof typeof rubric
export const keys = Object.keys(rubric) as Dimension[]
export const scores: RubricScoreValue[] = [1,2,3,4,'NE-O','NE-V']
export type Session = {
  session_id: string
  student?: string
  title?: string
  date?: string
  status: 'ACTIVE' | 'COMPLETED' | 'FAILED_SYSTEM'
  independent_locked: boolean
  approved: boolean
}
export type Detail = Session & { turns: DefenseTurn[], independent?: Result, final?: Result }
export interface HitlSource {
  mode: 'demo' | 'production'
  list(): Promise<Session[]>
  read(id: string): Promise<Detail>
  submit(result: Result): Promise<void>
  // Source must enforce lecturer access and return locked official records only.
  official(id: string): Promise<{ kind: 'official', record: Result } | null>
}
export function difference(ai: RubricScoreValue, lecturer: RubricScoreValue) {
  return typeof ai === 'number' && typeof lecturer === 'number' ? ai - lecturer : null
}
export type Draft = Record<Dimension, { score?: RubricScoreValue, rationale: string, evidence_turns: number[] }>
export function blank(): Draft {
  return Object.fromEntries(keys.map(k => [k, { rationale: '', evidence_turns: [] }])) as unknown as Draft
}
export function validate(draft: Draft, turns: DefenseTurn[], reason?: string) {
  const errors: string[] = []
  for (const k of keys) {
    const d = draft[k]
    if (!d?.score || !scores.includes(d.score)) errors.push(k + ' cần chọn điểm hoặc mã NE.')
    if (!d?.rationale?.trim()) errors.push(k + ' cần lý do đánh giá.')
    if (!Array.isArray(d?.evidence_turns) || d.evidence_turns.some(i => !turns.some(t => t.turn_index === i)))
      errors.push(k + ' có lượt không tồn tại.')
    else if (typeof d.score === 'number' && !d.evidence_turns.length)
      errors.push(k + ' cần lượt bằng chứng cho điểm số.')
  }
  if (reason !== undefined && !reason.trim()) errors.push('Cần lý do giữ nguyên hoặc hiệu chỉnh.')
  return errors
}
export function check(record: Result, detail: Detail, type: Result['scorer_type']) {
  if (record.session_id !== detail.session_id || record.scorer_type !== type ||
      validate(record.dimensions, detail.turns, type === 'FINAL_POST_HITL' ? record.override_reason ?? '' : undefined).length)
    throw Error('Invalid assessment')
}
export type View = { detail: Detail, ai?: Result }
export async function load(source: HitlSource, id: string, current: () => boolean): Promise<View | undefined> {
  const detail = await source.read(id)
  if (!current()) return
  if (detail.session_id !== id || detail.status !== 'COMPLETED' ||
      new Set(detail.turns.map(t => t.turn_index)).size !== detail.turns.length ||
      detail.independent_locked !== Boolean(detail.independent) || detail.approved !== Boolean(detail.final) ||
      (detail.approved && !detail.independent_locked)) throw Error('Invalid session')
  if (!detail.independent_locked || !detail.independent) return { detail }
  check(detail.independent, detail, 'LECTURER_INDEPENDENT')
  if (detail.final) check(detail.final, detail, 'FINAL_POST_HITL')
  const reply = await source.official(id)
  if (!current()) return
  if (!reply) return { detail }
  if (reply.kind !== 'official') throw Error('Unofficial result')
  check(reply.record, detail, 'AI_PRE_HITL')
  return { detail, ai: reply.record }
}

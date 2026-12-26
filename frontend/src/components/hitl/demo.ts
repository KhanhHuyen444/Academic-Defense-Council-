import { check, type Detail, type HitlSource } from './workflow.ts'

const examples = [
  ['Nguyễn Minh Anh', 'Dự báo nhu cầu tồn kho theo tuần', 'sản phẩm', 'nhu cầu mùa lễ'],
  ['Trần Quốc Bảo', 'Dự báo lưu lượng tại các nút giao', 'nút giao', 'lưu lượng giờ cao điểm'],
]
export function createDemo(): HitlSource {
  const rows: Detail[] = examples.map(([student, title, unit, peak], i) => ({
    session_id: '10000000-0000-4000-8000-00000000000' + i,
    student, title, date: i ? '18/12/2026 · 10:30' : '18/12/2026 · 08:00',
    status: 'COMPLETED', independent_locked: false, approved: false,
    turns: [
      ['Em muốn giải quyết vấn đề nào?', 'Em dự báo theo từng ' + unit + ' để hỗ trợ phân bổ nguồn lực.'],
      ['Vì sao em chia tập dữ liệu theo thời gian?', 'Em dùng 8 tuần cuối để kiểm thử nhằm tránh dùng dữ liệu tương lai khi huấn luyện. Sai số giảm từ 18% xuống 14%.'],
      ['Kết quả có áp dụng được cho các giai đoạn khác không?', 'Dữ liệu chỉ có một năm nên chưa thể khẳng định mô hình dự báo tốt ' + peak + '. Em sẽ kiểm thử thêm trên nhiều năm.'],
    ].map(([raw_ai_question, student_answer], j) => ({
      turn_index: j + 1, turn_id: '20000000-0000-4000-8000-0000000000' + i + j,
      raw_ai_question, student_answer, strategy: j ? 'PROBE' : 'OPENING',
      agent_role: j === 0 ? 'RESEARCH_AGENT' : j === 1 ? 'METHOD_AGENT' : 'CRITICAL_REVIEWER',
      created_at: '2026-12-18T0' + (i ? 3 : 1) + ':' + (i ? 30+j : 10+j) + ':00Z',
      evidence_chunks: j === 1 ? [{ chunk_id: '30000000-0000-4000-8000-00000000000' + i,
        page_number: 32, snippet: 'Tập kiểm thử gồm tám tuần cuối. Sai số dự báo giảm từ 18% xuống 14%.' }] : [],
    })),
  }))
  const find = (id: string) => {
    const row = rows.find(r => r.session_id === id)
    if (!row) throw Error('Unknown session')
    return row
  }
  return {
    mode: 'demo',
    async list() {
      return rows.map(({session_id, title, student, date, status, independent_locked, approved}) =>
        ({session_id, title, student, date, status, independent_locked, approved}))
    },
    async read(id) { return structuredClone(find(id)) },
    async official(id) {
      if (!find(id).independent_locked) throw Error('Locked')
      if (find(id) === rows[1]) return null
      const { sample } = await import('./demoAI.ts')
      return { kind: 'official', record: sample(id) }
    },
    async submit(result) {
      const row = find(result.session_id)
      const final = row.independent_locked
      if (row.approved || (final && row === rows[1])) throw Error('Unavailable')
      check(result, row, final ? 'FINAL_POST_HITL' : 'LECTURER_INDEPENDENT')
      if (final) {
        row.final = structuredClone(result)
        row.approved = true
      } else {
        row.independent = structuredClone(result)
        row.independent_locked = true
      }
    },
  }
}

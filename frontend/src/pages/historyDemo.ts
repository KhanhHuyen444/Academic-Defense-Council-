import { createApi, isHttpApiMode } from '@/services/api'
import { mockStorage, type Turn } from '@/services/mockStorage'
import { rememberTitle, thesisTitle } from './upload/thesisTitle'

// Stable document IDs prevent a second visit from resetting a resumed session.
const examples = [
  {
    doc: '3cb74d30-7ff9-4547-91a3-a6bc3442dc61',
    title: 'Gợi ý tài liệu học tập theo nhu cầu của sinh viên',
    minutesAgo: 7,
    answers: [
      'Em nghiên cứu cách giúp sinh viên tìm tài liệu sát với học phần và kiến thức hiện có.',
      'Em dùng độ chính xác của năm gợi ý đầu tiên và thời gian sinh viên cần để chọn tài liệu.',
    ],
  },
  {
    doc: '1bfabde2-616d-487f-b44a-3b7bccde21fc',
    title: 'Dự báo nhu cầu sử dụng điện trong khuôn viên đại học',
    minutesAgo: 19,
    answers: [
      'Em muốn dự báo công suất theo giờ để điều chỉnh lịch vận hành điều hòa ở các giảng đường.',
    ],
  },
  {
    doc: 'ec0c52b5-4359-4905-a510-89ae0b673414',
    title: 'Ảnh hưởng của không gian xanh đến sức khỏe tinh thần',
    minutesAgo: 1450,
    duration: 12,
    answers: [
      'Em khảo sát mối liên hệ giữa thời gian ở không gian xanh và mức căng thẳng của sinh viên.',
      'Em chọn thang đo căng thẳng cảm nhận để so sánh các nhóm trong cùng kỳ học.',
      'Khảo sát tự báo cáo và thời điểm gần kỳ thi có thể làm sai lệch kết quả.',
    ],
  },
  {
    doc: '6bcb7065-e91c-4250-977d-28add7dc67d7',
    title: 'Trải nghiệm thanh toán không tiền mặt tại chợ truyền thống',
    minutesAgo: 3180,
    duration: 8,
    answers: [
      'Em tìm hiểu những trở ngại khi tiểu thương xác nhận giao dịch qua mã QR vào giờ cao điểm.',
      'Em quan sát thời gian xác nhận và phỏng vấn người bán để hiểu nguyên nhân chậm trễ.',
    ],
  },
  {
    doc: '767665e4-b300-4293-9a54-abb2f43cd8d7',
    title: 'Bảo tồn kiến trúc nhà cổ Hội An bằng mô hình số',
    minutesAgo: 6040,
    duration: 16,
    answers: [
      'Em nghiên cứu cách ghi lại hiện trạng các cấu kiện gỗ để hỗ trợ phục dựng.',
      'Em đối chiếu kích thước trên mô hình với các điểm đo trực tiếp tại công trình.',
      'Các chi tiết bị che khuất có ít ảnh tham chiếu nên độ chính xác thấp hơn.',
      'Em sẽ bổ sung ảnh từ nhiều góc và kiểm tra lại các vị trí có sai số lớn.',
    ],
  },
]

export function isHistoryExample(doc: string) {
  if (isHttpApiMode()) return false
  return examples.some(example => example.doc === doc)
}

function seedHistory() {
  const storage = mockStorage()
  const data = storage.read()
  const missing = examples.filter(({ doc }) => !data.docs.some(d => d.id === doc))
  if (!missing.length) return

  const now = Date.now()
  for (const { doc, minutesAgo, answers, duration } of missing) {
    const start = now - minutesAgo * 60_000
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString()
    const turns: Turn[] = answers.map((student_answer, index) => ({
      id: crypto.randomUUID(), created: at(index * 2), answer: { student_answer, input_mode: 'CHAT' },
    }))
    // The mock contract always retains a last, unanswered question, even after End.
    turns.push({ id: crypto.randomUUID(), created: at(answers.length * 2) })
    data.docs.push({ id: doc, processing: start, finish: start, failed: false })
    data.sessions.push({ id: crypto.randomUUID(), doc, turns, ended: duration ? at(duration) : null })
  }
  storage.save(data)
  for (const { doc, title } of missing) {
    if (!thesisTitle(doc)) rememberTitle(doc, title)
  }
}

export function createHistoryClient() {
  if (isHttpApiMode()) {
    return createApi('STUDENT')
  }
  const api = createApi('STUDENT', { mode: 'mock' })
  return {
    ...api,
    async getRecentSessions() {
      seedHistory()
      return api.getRecentSessions()
    },
  }
}

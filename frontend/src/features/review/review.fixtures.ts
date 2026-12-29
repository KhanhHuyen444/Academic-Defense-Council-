import { demoContext, question } from '@/services/mockData'
import type { ReviewSession } from './review.types'

// Stable demo identifiers only. No PDF, retrieval, AI output or prefilled scores.
function session(index: number, title: string, answers: (string | null)[]): ReviewSession {
  const id = (suffix: number) =>
    `d000000${index}-0000-4000-8000-${String(suffix).padStart(12, '0')}`
  const time = (minute: number) => new Date(Date.UTC(2026, 11, index, 2, minute)).toISOString()
  return {
    session_id: id(1), thesis_id: id(2), condition: 'C', status: 'COMPLETED',
    started_at: time(0), ended_at: time(answers.length * 3), current_turn_id: null,
    student: { id: id(3), name: `[DEMO] Sinh viên 0${index}` },
    thesis_title: title || demoContext(id(2)).topic,
    turns: answers.map((answer, i) => {
      const turn = question(id(10 + i), time(i * 3), i)
      return answer === null ? turn : { ...turn, student_answer: '[DEMO] ' + answer, input_mode: 'CHAT' }
    }),
    ai_pre_hitl: null, ai_public: false,
  }
}

const sessions = [
  session(1, '', [
    'Em tìm cách giúp người đọc tra cứu sách theo chủ đề.',
    'Em so sánh thời gian tìm sách và số thao tác cần thực hiện.',
    'Nhóm thử nghiệm chỉ gồm sinh viên trong một khoa.',
    null,
  ]),
  session(2, '[DEMO] Thiết kế hệ thống hỗ trợ lập kế hoạch học tập theo học kỳ cho sinh viên đăng ký các học phần có điều kiện tiên quyết', [
    'Em tập trung vào việc phát hiện xung đột lịch học.',
    'Em đối chiếu lịch đề xuất với các ràng buộc đăng ký.',
    null,
  ]),
  session(3, '[DEMO] Bản đồ khuôn viên', [null]),
]

export function reviewFixtures() {
  return structuredClone(sessions)
}

export const needsReviewDemoId = sessions[2].session_id

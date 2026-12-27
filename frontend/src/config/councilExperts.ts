import type { AgentRole } from '@/types/contract'

export interface CouncilExpertConfig {
  id: AgentRole
  name: string
  description: string
  sampleQuestion: string
}

/**
 * Single Source of Truth cho tên hiển thị, mô tả vai trò và câu hỏi minh họa của ba chuyên gia hội đồng.
 */
export const COUNCIL_EXPERTS: readonly CouncilExpertConfig[] = [
  {
    id: 'RESEARCH_AGENT',
    name: 'Chuyên gia nội dung nghiên cứu',
    description: 'Đánh giá vấn đề nghiên cứu, tính mới và đóng góp học thuật của đề tài.',
    sampleQuestion:
      'Đóng góp khoa học cốt lõi của khóa luận là gì và kết quả này bổ sung điều gì mới so với các công trình hiện có?',
  },
  {
    id: 'METHOD_AGENT',
    name: 'Chuyên gia phương pháp nghiên cứu',
    description:
      'Đánh giá tính phù hợp của phương pháp, dữ liệu, thiết kế thực nghiệm và kết quả nghiên cứu.',
    sampleQuestion:
      'Vì sao bạn lựa chọn phương pháp nghiên cứu hiện tại và quy trình kiểm chứng dữ liệu đã đảm bảo độ tin cậy chưa?',
  },
  {
    id: 'CRITICAL_REVIEWER',
    name: 'Chuyên gia đánh giá lập luận',
    description:
      'Kiểm tra tính logic, các giả định, hạn chế nghiên cứu và khả năng bảo vệ luận điểm.',
    sampleQuestion:
      'Giả định nào trong lập luận của bạn dễ bị phản bác nhất và bạn bảo vệ kết luận trước các trường hợp ngoại lệ ra sao?',
  },
] as const

export const COUNCIL_EXPERT_BY_ROLE: Record<AgentRole, CouncilExpertConfig> = {
  RESEARCH_AGENT: COUNCIL_EXPERTS[0],
  METHOD_AGENT: COUNCIL_EXPERTS[1],
  CRITICAL_REVIEWER: COUNCIL_EXPERTS[2],
}

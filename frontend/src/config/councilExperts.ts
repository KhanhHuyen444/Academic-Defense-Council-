import type { AgentRole } from '@/types/contract'

export type ExpertIconKey = 'research' | 'method' | 'critical'

export interface CouncilExpertConfig {
  id: AgentRole
  name: string
  roleLabel: string
  description: string
  sampleQuestion: string
  accentVar: '--adc-expert-research' | '--adc-expert-method' | '--adc-expert-critical'
  softVar: '--adc-expert-research-soft' | '--adc-expert-method-soft' | '--adc-expert-critical-soft'
  iconKey: ExpertIconKey
}

/**
 * Single Source of Truth cho tên hiển thị, siêu dữ liệu nhận diện, mô tả vai trò và câu hỏi minh họa của ba chuyên gia hội đồng.
 */
export const COUNCIL_EXPERTS: readonly CouncilExpertConfig[] = [
  {
    id: 'RESEARCH_AGENT',
    name: 'Chuyên gia nội dung nghiên cứu',
    roleLabel: 'Nội dung nghiên cứu',
    description: 'Đánh giá vấn đề nghiên cứu, tính mới và đóng góp học thuật của đề tài.',
    sampleQuestion:
      'Đóng góp khoa học cốt lõi của khóa luận là gì và kết quả này bổ sung điều gì mới so với các công trình hiện có?',
    accentVar: '--adc-expert-research',
    softVar: '--adc-expert-research-soft',
    iconKey: 'research',
  },
  {
    id: 'METHOD_AGENT',
    name: 'Chuyên gia phương pháp nghiên cứu',
    roleLabel: 'Phương pháp nghiên cứu',
    description:
      'Đánh giá tính phù hợp của phương pháp, dữ liệu, thiết kế thực nghiệm và kết quả nghiên cứu.',
    sampleQuestion:
      'Vì sao bạn lựa chọn phương pháp nghiên cứu hiện tại và quy trình kiểm chứng dữ liệu đã đảm bảo độ tin cậy chưa?',
    accentVar: '--adc-expert-method',
    softVar: '--adc-expert-method-soft',
    iconKey: 'method',
  },
  {
    id: 'CRITICAL_REVIEWER',
    name: 'Chuyên gia đánh giá lập luận',
    roleLabel: 'Đánh giá lập luận',
    description:
      'Kiểm tra tính logic, các giả định, hạn chế nghiên cứu và khả năng bảo vệ luận điểm.',
    sampleQuestion:
      'Giả định nào trong lập luận của bạn dễ bị phản bác nhất và bạn bảo vệ kết luận trước các trường hợp ngoại lệ ra sao?',
    accentVar: '--adc-expert-critical',
    softVar: '--adc-expert-critical-soft',
    iconKey: 'critical',
  },
] as const

export const COUNCIL_EXPERT_BY_ROLE: Record<AgentRole, CouncilExpertConfig> = {
  RESEARCH_AGENT: COUNCIL_EXPERTS[0],
  METHOD_AGENT: COUNCIL_EXPERTS[1],
  CRITICAL_REVIEWER: COUNCIL_EXPERTS[2],
}

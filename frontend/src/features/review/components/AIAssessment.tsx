import type { AIAssessment as AI, IndependentAssessment, FinalAssessment } from '../review.types'
import { dimensions } from '../review.workflow'
import styles from '../review.module.css'

const topics = ['Chất lượng câu trả lời', 'Lập luận và dẫn chứng', 'Khả năng phản biện']
const contractFeedbackPlaceholder = 'Nhận xét tổng quan cho sinh viên...'
const placeholderRationale = /^(?:\.{2,}|…+)$/

function displayRationale(value: string | null | undefined, isAI: boolean) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return isAI ? 'Chưa có diễn giải' : ''
  if (isAI && placeholderRationale.test(text)) return 'Chưa có diễn giải'
  return value as string
}

function displayOverallFeedback(value: string | null | undefined) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text === contractFeedbackPlaceholder) return 'Chưa có dữ liệu'
  return value as string
}

export function RubricSummary({ assessment, inspect }: { inspect?: (index: number) => void; assessment: AI | IndependentAssessment | FinalAssessment }) {
  const isAI = assessment.scorer_type === 'AI_PRE_HITL'
  return (
    <dl className={styles.rubricSummary}>
      {dimensions.map(code => {
        const { score, rationale, evidence_turns } = assessment.dimensions[code]
        const text = inspect ? rationale : displayRationale(rationale, isAI)
        return <div key={code}>
          <dt>{code}</dt>
          <dd>
            <strong className="editorial-numeric">{score == null ? 'Chưa có dữ liệu' : `Mức ${score}`}</strong>
            {Array.isArray(evidence_turns) && evidence_turns.length > 0 && (
              inspect ? evidence_turns.map(index => <button key={index} type="button"
                className="editorial-link ml-2" onClick={() => inspect(index)}>Xem lượt {index}</button>) :
              <span className="editorial-numeric"> · Lượt dẫn chứng {evidence_turns.join(', ')}</span>
            )}
            {text && <p>{text}</p>}
          </dd>
        </div>
      })}
    </dl>
  )
}

// The caller supplies a role-filtered, validated assessment only after disclosure.
export function AIAssessment({ visible, assessment, inspect, isDemo = false }: {
  inspect?: (index: number) => void
  visible: boolean
  assessment: AI | null
  isDemo?: boolean
}) {
  return (
    <section className={styles.ai} aria-label="Đánh giá sơ bộ của AI">
      <h2>Đánh giá sơ bộ của AI</h2>
      {!visible ? <p>Đánh giá của AI sẽ được hiển thị sau khi bạn hoàn thành đánh giá độc lập.</p> : <>
        <p>Chỉ đọc{!assessment && ' · Phiên phản biện này chưa có kết quả đánh giá sơ bộ từ AI.'}</p>
        {isDemo && assessment && (
          <p className={styles.demoCaption}>Đánh giá AI mẫu chỉ phục vụ minh họa quy trình.</p>
        )}
        {!inspect && <dl className={styles.topics}>
          {topics.map(topic => <div key={topic}><dt>{topic}</dt><dd>Chưa có dữ liệu</dd></div>)}
        </dl>}
        {assessment && <>
          <h3>Chi tiết Rubric 3</h3>
          <RubricSummary inspect={inspect} assessment={assessment} />
        </>}
        <div className={styles.aiFeedback}>
          <h3>Nhận xét tổng quan của AI</h3>
          <p>{inspect ? assessment?.overall_feedback : displayOverallFeedback(assessment?.overall_feedback)}</p>
        </div>
      </>}
    </section>
  )
}

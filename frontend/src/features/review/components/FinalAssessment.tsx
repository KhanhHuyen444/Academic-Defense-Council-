import type { StudentReviewResult } from '../review.types'
import { RubricSummary } from './AIAssessment'
import { formatDate } from './ReviewFolderList'
import styles from '../review.module.css'

export function ApprovalStamp({ animate = false }: { animate?: boolean }) {
  return <span className={animate ? `${styles.stamp} ${styles.stampAnimate}` : styles.stamp}>ĐÃ DUYỆT</span>
}

export function FinalAssessment({ published, showComment = true, animateStamp = false, isDemo = false, inspect }: {
  inspect?: (index: number) => void
  published: NonNullable<StudentReviewResult['published']>
  showComment?: boolean
  animateStamp?: boolean
  isDemo?: boolean
}) {
  return (
    <section className={styles.finalResult} aria-label="Kết quả sau xác nhận">
      <div className={styles.signature}>
        <div>
          <h2 tabIndex={-1}>Kết quả sau xác nhận</h2>
          <p>Giảng viên xác nhận · <strong>{published.lecturer_name}</strong></p>
          <time className="editorial-numeric" dateTime={published.approved_at}>{formatDate(published.approved_at)}</time>
          {isDemo && <p className={styles.demoCaption}>Kết quả trình diễn · Dữ liệu mẫu Thực hành duyệt</p>}
        </div>
        <ApprovalStamp animate={animateStamp} />
      </div>
      <RubricSummary assessment={published.assessment} inspect={inspect} />
      {showComment && <>
        <h3>Nhận xét của giảng viên</h3>
        <p className={styles.official}>{published.assessment.overall_feedback.trim() || 'Chưa có dữ liệu'}</p>
      </>}
    </section>
  )
}

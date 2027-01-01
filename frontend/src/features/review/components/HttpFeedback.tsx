import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Comparison, LecturerDetail } from '@/services/reviewApi'
import type { useReviewDecision } from '../useReviewDecision'
import { dimensions, resultView, validAssessment } from '../review.workflow'
import { blank, FeedbackEditor } from './LecturerFeedback'
import { FinalAssessment } from './FinalAssessment'
import { FinalComparison } from './FinalComparison'
import { RubricSummary } from './AIAssessment'
import styles from '../review.module.css'

export function HttpFeedback({ detail, snapshot, inspect, decision, busy }: {
  detail: LecturerDetail
  snapshot: Comparison | null
  inspect: (index: number) => void
  decision: ReturnType<typeof useReviewDecision>
  busy: boolean
}) {
  const [scores, setScores] = useState(() => ({
    D1: blank(), D2: blank(), D3: blank(), D4: blank(), D5: blank(),
  }))
  const request = useRef<HTMLDialogElement>(null)
  const approval = useRef<HTMLDialogElement>(null)
  const revision = useRef(-1)
  const { review, session_id } = detail
  const { phase, draft, message, write, update, reason, setReason } = decision
  const disabled = busy || phase !== 'ready'
  const needsReview = review.review_status === 'NEEDS_REVIEW'
  const override = snapshot && dimensions.some(k => scores[k].score !== null &&
    scores[k].score !== snapshot.ai_pre_hitl.dimensions[k].score)
  const proposed = { session_id, scorer_type: 'FINAL_POST_HITL', dimensions: scores,
    overall_feedback: draft.comment, ...(override ? { override_reason: draft.override_reason.trim() } : {}) }
  const final = snapshot && !needsReview && (!override || draft.override_reason.trim()) &&
    validAssessment(proposed, detail, 'FINAL_POST_HITL') ? proposed : null

  function open(dialog: HTMLDialogElement | null) {
    revision.current = review.revision
    dialog?.showModal()
  }
  function confirm(dialog: HTMLDialogElement | null) {
    if (!dialog?.open) return false
    dialog.close()
    return !disabled && revision.current === review.revision
  }

  if (review.review_status === 'APPROVED') {
    const { published } = resultView(detail, review, 'LECTURER')
    return <>
      {message && <p role="status" className={styles.closed}>{message}</p>}
      {published && <FinalAssessment published={published} inspect={inspect} animateStamp={!!message} />}
    </>
  }

  return <div className={styles.feedback}>
    <p className={styles.stepLabel}>Bước 3 · Đối chiếu AI &amp; Công bố nhận xét</p>
    <fieldset className="min-w-0" disabled={disabled}>
      {snapshot && <section aria-label="Đối chiếu điểm">
        <FinalComparison scores={scores} onChange={setScores} independent={snapshot.independent}
          ai={snapshot.ai_pre_hitl} inspect={inspect}
          indices={detail.turns
            .filter(t => typeof t.student_answer === 'string' && t.student_answer.trim().length > 0)
            .map(t => t.turn_index)
            .sort((a, b) => a - b)} />
      </section>}
      <section aria-labelledby="feedback-title">
        <h2 id="feedback-title">Nhận xét của giảng viên</h2>
        <FeedbackEditor comment={draft.comment} change={comment => update({ ...draft, comment })} />
        <label className={styles.editor}>Lý do hiệu chỉnh
          <textarea rows={2} required={!!override} value={draft.override_reason}
            onChange={e => update({ ...draft, override_reason: e.target.value })} />
        </label>
        {override && !draft.override_reason.trim() && <p className={styles.issue}>
          Cần nhập lý do hiệu chỉnh vì mức cuối khác với đánh giá AI.
        </p>}
        <p className={styles.fieldHint}>Bản nháp lưu nhận xét và lý do hiệu chỉnh. Điểm cuối, diễn giải và minh chứng chỉ được lưu khi phê duyệt.</p>
        {needsReview && <div className={styles.reviewReason}>
          <strong>Cần xem lại · Lý do nội bộ</strong>
          <p>{review.review_reason || 'Không ghi lý do'}</p>
        </div>}
        <div className={styles.actions}>
          <Button className={styles.secondary} onClick={() => void write({ type: 'draft', draft })}>Lưu nhận xét</Button>
          {needsReview
            ? <Button className={styles.secondary} onClick={() => void write({ type: 'RESUME' })}>Mở lại xử lý</Button>
            : <Button className={styles.secondary} onClick={() => open(request.current)}>Yêu cầu xem lại</Button>}
          <Button disabled={!final} onClick={() => open(approval.current)}>Xác nhận kết quả</Button>
        </div>
      </section>
    </fieldset>
    <p role="status">{phase === 'writing' ? 'Đang ghi thay đổi…' : phase === 'checking' ? 'Đang đối soát…'
      : phase === 'blocked' ? 'Chưa xác minh được kết quả. Hãy giữ trang này mở.' : message}</p>
    {phase === 'blocked' && <Button onClick={() => void decision.reconcile()}>Đối soát lại</Button>}
    {phase === 'conflict' && <div className={styles.reviewReason}>
      <p>Nhận xét trên máy chủ · {review.draft.comment}</p>
      <p>Lý do hiệu chỉnh trên máy chủ · {review.draft.override_reason}</p>
      <div className={styles.actions}>
        <Button onClick={() => decision.resolve(true)}>Dùng nhận xét máy chủ</Button>
        <Button onClick={() => decision.resolve(false)}>Giữ nhận xét đang nhập</Button>
      </div>
    </div>}
    <dialog ref={request} className={styles.lockDialog} aria-labelledby="request-title">
      <h3 id="request-title">Yêu cầu xem lại hồ sơ</h3>
      <label className={styles.editor}>Lý do yêu cầu xem lại
        <textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} />
      </label>
      <div className={styles.actions}>
        <Button className={styles.secondary} onClick={() => request.current?.close()}>Hủy</Button>
        <Button onClick={() => {
          if (confirm(request.current) && !needsReview) void write({ type: 'REQUEST_REVIEW', reason })
        }}>Xác nhận yêu cầu</Button>
      </div>
    </dialog>
    {final && <dialog ref={approval} className={styles.lockDialog} aria-labelledby="approval-title">
      <h3 id="approval-title">Xác nhận kết quả phản biện?</h3>
      <p>Sau khi phê duyệt, kết quả được công bố cho sinh viên và không thể chỉnh sửa.</p>
      <strong>{detail.thesis_title}</strong>
      <p>Sinh viên · {detail.student.name}</p>
      <RubricSummary assessment={final} />
      <p className={styles.official}>{final.overall_feedback}</p>
      <div className={styles.actions}>
        <Button className={styles.secondary} onClick={() => approval.current?.close()}>Hủy</Button>
        <Button onClick={() => {
          if (confirm(approval.current) && snapshot) void write({ type: 'approve', final, comparison: snapshot })
        }}>Xác nhận phê duyệt</Button>
      </div>
    </dialog>}
  </div>
}

import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { reviewStorage } from '../review.storage'
import type { IndependentDraft, LecturerDraft, ReviewAction } from '../review.types'
import { approvalIssues, canEdit, canViewAI, dimensions, resultView, validAssessment } from '../review.workflow'
import { RubricSummary } from './AIAssessment'
import { FinalAssessment } from './FinalAssessment'
import { FinalComparison } from './FinalComparison'
import { displayText } from './ReviewFolderList'
import styles from '../review.module.css'

type Store = ReturnType<typeof reviewStorage>
type Session = NonNullable<ReturnType<Store['lecturer']>>
type Scores = IndependentDraft['dimensions']
export function blank(): Scores['D1'] {
  return { score: null, evidence_turns: [], rationale: '' }
}

export function LecturerFeedback({ session, store, isDemo = false, postApproveAction }: {
  session: Session
  store: Store
  isDemo?: boolean
  postApproveAction?: ReactNode
}) {
  const { review, session_id, ai_pre_hitl: ai } = session
  const [edit, setEdit] = useState<{ draft: LecturerDraft; base: LecturerDraft } | null>(null)
  const [identity, identify] = useState({ id: '', name: '' })
  const [scores, setScores] = useState<Scores>(() => ({
    D1: blank(), D2: blank(), D3: blank(), D4: blank(), D5: blank(),
  }))
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [justApproved, setJustApproved] = useState(false)
  const request = useRef<HTMLDialogElement>(null)
  const approval = useRef<HTMLDialogElement>(null)
  const revision = useRef(-1)
  const root = useRef<HTMLDivElement>(null)
  const draft = edit?.draft ?? review.draft
  const needsReview = review.review_status === 'NEEDS_REVIEW'
  const compare = canViewAI(session, review, 'LECTURER') && validAssessment(ai, session, 'AI_PRE_HITL')
  const override = compare && dimensions.some(k => scores[k].score !== null && scores[k].score !== ai.dimensions[k].score)
  const lecturer = { id: identity.id.trim(), name: identity.name.trim() }
  const proposed = {
    session_id, scorer_type: 'FINAL_POST_HITL', dimensions: scores, overall_feedback: draft.comment,
    ...(override ? { override_reason: draft.override_reason.trim() } : {}),
  }
  const final = validAssessment(proposed, session, 'FINAL_POST_HITL') ? proposed : null
  const issues = approvalIssues(session, review, final, lecturer)
  const conflict = edit && (edit.base.comment !== review.draft.comment ||
    edit.base.override_reason !== review.draft.override_reason)
  const state = error ? 'Không thể lưu' : edit ? 'Có thay đổi chưa lưu'
    : saved || draft.comment || draft.override_reason ? 'Đã lưu' : 'Chưa lưu'

  function update(changes: Partial<LecturerDraft>) {
    setError('')
    setEdit({ draft: { ...draft, ...changes }, base: edit?.base ?? review.draft })
  }

  function write(action: ReviewAction, dialog?: HTMLDialogElement) {
    if (dialog && !dialog.open) return
    dialog?.close()
    try {
      if (conflict && (action.type === 'draft' || action.type === 'approve'))
        throw new Error('Nhận xét đã thay đổi ở tab khác. Vui lòng tải lại hồ sơ.')
      // save() re-reads storage and checks the revision captured when the dialog opened.
      store.save(session_id, dialog ? revision.current : review.revision, action)
      setError('')
      if (action.type === 'draft') {
        setEdit(null)
        setSaved(true)
      } else {
        setReason('')
        if (action.type === 'approve') setJustApproved(true)
        requestAnimationFrame(() => {
          const target = root.current?.querySelector<HTMLElement>('h2')
          if (!target) return
          target.focus({ preventScroll: true })
          if (action.type === 'approve') {
            const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
            target.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' })
          }
        })
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Vui lòng kiểm tra bộ nhớ trình duyệt.')
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[role=alert]')?.focus())
    }
  }

  function open(dialog: HTMLDialogElement | null) {
    revision.current = review.revision
    dialog?.showModal()
    if (dialog && dialog === approval.current) {
      dialog.querySelector('h3')?.focus({ preventScroll: true })
      dialog.scrollTop = 0
    }
  }

  if (!canEdit(review)) {
    const { published } = resultView(session, review, 'LECTURER')
    return <div ref={root}>
      {justApproved && <p role="status" className={styles.successBanner}>Đã xác nhận kết quả thành công.</p>}
      <p role="status" className={styles.closed}>Đã khóa sau phê duyệt</p>
      {published && <FinalAssessment published={published} animateStamp={justApproved} isDemo={isDemo} />}
      {postApproveAction && <div className={styles.postApproveRow}>{postApproveAction}</div>}
    </div>
  }

  const visibleIssues = compare ? issues : issues.slice(0, 1)

  return <div ref={root} className={styles.feedback}>
    <section aria-labelledby="feedback-title">
      <p className={styles.stepLabel}>Bước 3 · Đối chiếu AI &amp; Công bố nhận xét</p>
      <h2 id="feedback-title" tabIndex={-1}>Nhận xét của giảng viên</h2>
      <p>Nội dung ô <strong>Nhận xét dành cho sinh viên</strong> là nhận xét chính thức sẽ được công bố tới sinh viên sau khi bạn bấm <strong>Xác nhận kết quả</strong> (trước đó chỉ lưu bản nháp nội bộ).</p>
      <FeedbackEditor comment={draft.comment} change={comment => update({ comment })} />
      <div className={styles.actions}>
        <span role="status">{state}</span>
        <Button className={styles.secondary} onClick={() => write({ type: 'draft', draft })}>Lưu nhận xét</Button>
      </div>
      {error && <p role="alert" tabIndex={-1} className={styles.issue}>{error}</p>}
      {compare && review.independent && <>
        <FinalComparison independent={review.independent} ai={ai} scores={scores} onChange={setScores}
          indices={session.turns.map(t => t.turn_index).sort((a, b) => a - b)} lecturer={identity} identify={identify} />
        {override && <label className={styles.editor}>Lý do hiệu chỉnh
          <textarea required rows={2} placeholder="Nêu rõ lý do điều chỉnh điểm so với đánh giá sơ bộ của AI..."
            value={draft.override_reason} aria-invalid={!draft.override_reason.trim()}
            onChange={e => update({ override_reason: e.target.value })} />
          {!draft.override_reason.trim() && (
            <span className={styles.issue}>Cần nhập lý do hiệu chỉnh vì mức cuối khác với đánh giá AI.</span>
          )}
        </label>}
      </>}
      {needsReview && <div className={styles.reviewReason}>
        <strong>Cần xem lại · Lý do nội bộ</strong>
        <p>{review.review_reason || 'Chưa có dữ liệu'}</p>
      </div>}
      <div className={styles.decision}>
        {(conflict || visibleIssues.length > 0) && (
          <div id="approval-issues" className={styles.checklist}>
            <p>Để xác nhận kết quả, vui lòng hoàn thành:</p>
            <ul>
              {conflict && <li>Nhận xét đã thay đổi ở tab khác. Vui lòng tải lại hồ sơ.</li>}
              {visibleIssues.map(issue => <li key={issue}>{issue}</li>)}
            </ul>
          </div>
        )}
        <div className={styles.actions}>
          {needsReview ?
            <Button className={styles.secondary} onClick={() => write({ type: 'resume' })}>Mở lại xử lý</Button> :
            <Button className={styles.secondary} onClick={() => open(request.current)}>Yêu cầu xem lại</Button>}
          <Button disabled={!!issues.length || !!conflict}
            aria-describedby={conflict || visibleIssues.length > 0 ? 'approval-issues' : undefined}
            onClick={() => open(approval.current)}>Xác nhận kết quả</Button>
        </div>
      </div>
    </section>
    <dialog ref={request} className={styles.lockDialog} aria-labelledby="request-title" onClose={() => setReason('')}>
      <h3 id="request-title">Yêu cầu xem lại hồ sơ</h3>
      <p>Chỉ giảng viên xem được lý do này.</p>
      <label className={styles.editor}>Lý do yêu cầu xem lại
        <textarea required rows={3} value={reason} onChange={e => setReason(e.target.value)} />
      </label>
      <div className={styles.actions}>
        <Button className={styles.secondary} onClick={() => request.current?.close()}>Hủy</Button>
        <Button disabled={!reason.trim()} onClick={() => request.current && write({ type: 'request', reason }, request.current)}>
          Xác nhận yêu cầu
        </Button>
      </div>
    </dialog>
    <dialog ref={approval} className={styles.lockDialog} aria-labelledby="approval-title" aria-describedby="approval-warning">
      <h3 id="approval-title" tabIndex={-1}>Xác nhận kết quả phản biện?</h3>
      <p id="approval-warning">Sau khi xác nhận, kết quả đánh giá sẽ được khóa và hiển thị cho sinh viên. Bạn sẽ không thể chỉnh sửa kết quả này.</p>
      <div className={styles.check}>
        <strong>{displayText(session.thesis_title)}</strong>
        <p>Sinh viên · {displayText(session.student.name)}</p>
        <p>Giảng viên · {lecturer.name} ({lecturer.id})</p>
      </div>
      {final && <>
        <strong>Kết quả dự kiến</strong>
        <RubricSummary assessment={final} />
        <p className={styles.official}>{final.overall_feedback}</p>
      </>}
      <div className={styles.actions}>
        <Button className={styles.secondary} onClick={() => approval.current?.close()}>Quay lại kiểm tra</Button>
        <Button disabled={!!issues.length || !!conflict}
          onClick={() => final && approval.current && write({ type: 'approve', final, lecturer }, approval.current)}>
          Xác nhận kết quả
        </Button>
      </div>
    </dialog>
  </div>
}

export function FeedbackEditor({ comment, change }: { comment: string; change: (value: string) => void }) {
  return <>
    <label className={styles.editor}>Nhận xét dành cho sinh viên
      <textarea rows={4} aria-describedby="student-feedback-hint" placeholder="Nhập nhận xét chính thức gửi tới sinh viên..."
        value={comment} onChange={e => change(e.target.value)} />
    </label>
    <p id="student-feedback-hint" className={styles.fieldHint}>
      Sẽ hiển thị công khai trong phiếu kết quả của sinh viên sau khi xác nhận kết quả.
    </p>
  </>
}

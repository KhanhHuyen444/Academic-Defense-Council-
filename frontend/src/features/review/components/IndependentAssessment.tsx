import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DimensionCode, IndependentDraft, ReviewAction } from '../review.types'
import type { reviewStorage } from '../review.storage'
import { canEdit, canViewAI, dimensions, scoreOptions, validAssessment } from '../review.workflow'
import { AIAssessment, RubricSummary } from './AIAssessment'
import styles from '../review.module.css'

type Store = ReturnType<typeof reviewStorage>
type Session = NonNullable<ReturnType<Store['lecturer']>>
type Row = IndependentDraft['dimensions'][DimensionCode]

function blank(): Row {
  return { score: null, evidence_turns: [], rationale: '' }
}
const empty: IndependentDraft = {
  dimensions: { D1: blank(), D2: blank(), D3: blank(), D4: blank(), D5: blank() },
  overall_feedback: '',
}

function DimensionRow({ code, row, indices, invalid, change }: {
  code: DimensionCode
  row: Row
  indices: number[]
  invalid: boolean
  change: (row: Row) => void
}) {
  return (
    <div className={styles.dimension}>
      <h3>{code}</h3>
      <div>
        <fieldset aria-describedby={invalid ? code + '-error' : undefined}>
          <legend>Mức đánh giá <span className="sr-only">{code}</span></legend>
          <div className={styles.scores}>
            {scoreOptions.map(score => <label key={score}>
              <input className="sr-only" type="radio" name={code} value={score} checked={row.score === score}
                aria-invalid={invalid} onChange={() => change({ ...row, score })} />
              {score}
            </label>)}
          </div>
          {invalid && <p id={code + '-error'} className={styles.issue}>Chọn mức đánh giá cho {code}.</p>}
        </fieldset>
        {indices.length > 0 && <fieldset className={styles.evidence}>
          <legend>Lượt dẫn chứng <span className="sr-only">{code}</span></legend>
          {indices.map(index => <label key={index}>
            <input type="checkbox" checked={row.evidence_turns.includes(index)}
              onChange={event => change({ ...row, evidence_turns: event.target.checked
                ? [...row.evidence_turns, index].sort((a, b) => a - b)
                : row.evidence_turns.filter(i => i !== index) })} />
            {String(index).padStart(2, '0')}
          </label>)}
        </fieldset>}
      </div>
      <label>Nhận xét <span className="sr-only">{code}</span>
        <textarea rows={3} value={row.rationale} onChange={event => change({ ...row, rationale: event.target.value })} />
      </label>
    </div>
  )
}

export function IndependentAssessment({ session, store, isDemo = false }: {
  session: Session
  store: Store
  isDemo?: boolean
}) {
  const { review, session_id, turns } = session
  const [edit, setEdit] = useState<{ form: IndependentDraft; revision: number; base?: string } | null>(null)
  const [error, setError] = useState('')
  const [validate, setValidate] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const confirmingRevision = useRef<number | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const saved = review.independent ?? review.independent_draft
  const form = edit?.form ?? saved ?? empty
  // Saving a comment changes the record revision without replacing the rubric being edited.
  const revision = edit && edit.base !== JSON.stringify(saved) ? edit.revision : review.revision
  const indices = turns.map(t => t.turn_index).sort((a, b) => a - b)
  const locked = review.independent_locked
  const stateText = locked ? 'Đã khóa đánh giá độc lập' : error ? 'Lưu không thành công'
    : edit ? 'Có thay đổi chưa lưu' : review.independent_draft ? 'Đã lưu nháp' : saved ? 'Đã lưu' : 'Chưa lưu'
  const visible = canViewAI(session, review, 'LECTURER')
  const ai = visible && validAssessment(session.ai_pre_hitl, session, 'AI_PRE_HITL') ? session.ai_pre_hitl : null
  const missing = dimensions.filter(code => form.dimensions[code].score === null)
  const candidate = { session_id, scorer_type: 'LECTURER_INDEPENDENT',
    dimensions: form.dimensions, overall_feedback: form.overall_feedback }

  function update(next: IndependentDraft) {
    setEdit({ form: next, revision, base: edit ? edit.base : JSON.stringify(saved) })
    setError('')
  }

  function save(lock: boolean) {
    let action: ReviewAction
    if (validAssessment(candidate, session, 'LECTURER_INDEPENDENT')) {
      action = { type: lock ? 'lock' : 'independent', assessment: candidate }
    } else if (!lock && missing.length) {
      action = { type: 'independent-draft', draft: form }
    } else {
      setError('Phiếu đánh giá không hợp lệ. Kiểm tra mức đánh giá và lượt dẫn chứng.')
      return
    }
    try {
      store.save(session_id, revision, action)
      setEdit(null)
      setValidate(false)
      setError('')
      if (lock) requestAnimationFrame(() => status.current?.focus())
    } catch (reason) {
      setError('Lưu không thành công. ' + (reason instanceof Error ? reason.message : 'Vui lòng thử lại.'))
    }
  }

  function confirmLock() {
    setValidate(true)
    if (missing.length) {
      formRef.current?.querySelector<HTMLInputElement>('input[name="' + missing[0] + '"]')?.focus()
      return
    }
    confirmingRevision.current = revision
    dialog.current?.showModal()
  }

  return <>
    <section className={styles.independent} aria-labelledby="independent-title">
      <div className={styles.assessmentHeading}>
        <h2 id="independent-title">Đánh giá độc lập của giảng viên</h2>
        <p ref={status} role="status" tabIndex={-1}>
          {stateText}
        </p>
      </div>
      {locked && review.independent ? <>
        <RubricSummary assessment={review.independent} />
        <h3>Nhận xét tổng quan độc lập</h3>
        <p className={styles.ink}>{review.independent.overall_feedback || 'Chưa có dữ liệu'}</p>
      </> : canEdit(review) && <>
        <p>Vui lòng hoàn thành đánh giá độc lập trước khi đối chiếu với nhận xét của AI.</p>
        <p className={styles.hint}>Chọn mức đánh giá cho từng tiêu chí D1–D5 (1–4, NE-O hoặc NE-V). Lượt dẫn chứng và nhận xét chi tiết là tùy chọn.</p>
        <form ref={formRef} onSubmit={event => { event.preventDefault(); save(false) }}>
          {dimensions.map(code => <DimensionRow key={code} code={code} indices={indices} row={form.dimensions[code]}
            invalid={validate && missing.includes(code)}
            change={row => update({ ...form, dimensions: { ...form.dimensions, [code]: row } })} />)}
          <label className={styles.overall}>Nhận xét tổng quan độc lập
            <textarea rows={3} placeholder="Ghi nhận điểm mạnh, hạn chế hoặc câu hỏi cần lưu ý (tùy chọn)..."
              value={form.overall_feedback}
              onChange={event => update({ ...form, overall_feedback: event.target.value })} />
          </label>
          {validate && missing.length > 0 && <p role="alert" className={styles.issue}>
            Cần chọn đủ mức D1–D5 trước khi khóa. Còn thiếu {missing.join(', ')}.
          </p>}
          {error && <p role="alert" className={styles.issue}>{error}</p>}
          <div className={styles.actions}>
            <span>
              <span aria-hidden="true">{stateText}</span>
              {' · '}
              {missing.length > 0
                ? 'Chưa chọn: ' + missing.join(', ')
                : 'Đã chọn đủ D1–D5, sẵn sàng khóa'}
            </span>
            <Button type="submit" className={styles.secondary}>Lưu đánh giá</Button>
            <Button onClick={confirmLock}>Khóa đánh giá độc lập</Button>
          </div>
        </form>
        <dialog className={styles.lockDialog} ref={dialog} aria-labelledby="lock-title" aria-describedby="lock-description">
          <h3 id="lock-title">Khóa đánh giá độc lập?</h3>
          <p id="lock-description">Sau khi xác nhận, đánh giá độc lập của bạn sẽ được lưu và không thể chỉnh sửa. Bạn có thể tiếp tục đối chiếu với đánh giá sơ bộ của AI.</p>
          <div className={styles.actions}>
            <Button className={styles.secondary} onClick={() => dialog.current?.close()}>Quay lại chỉnh sửa</Button>
            <Button onClick={() => {
              if (!dialog.current?.open) return
              dialog.current.close()
              if (confirmingRevision.current !== revision) {
                setError('Hồ sơ đã thay đổi. Hãy kiểm tra lại trước khi khóa.')
                return
              }
              save(true)
            }}>Xác nhận khóa</Button>
          </div>
        </dialog>
      </>}
    </section>
    <AIAssessment visible={visible} assessment={ai} isDemo={isDemo} />
  </>
}

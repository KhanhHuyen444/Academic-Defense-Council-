import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { DimensionCode, IndependentDraft, ReviewAction } from '../review.types'
import type { reviewStorage } from '../review.storage'
import { canEdit, canViewAI, dimensions, scoreOptions, validAssessment } from '../review.workflow'
import { AIAssessment, RubricSummary } from './AIAssessment'
import { useIndependentDraft } from '../useIndependentDraft'
import type { LecturerDetail } from '@/services/reviewApi'
import { useReviewDecision } from '../useReviewDecision'
import { HttpComparison } from './HttpComparison'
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

const DIMENSION_META: Record<DimensionCode, { name: string; desc: string }> = {
  D1: {
    name: 'Hiểu biết về nghiên cứu',
    desc: 'Nắm rõ mục tiêu, phạm vi dữ liệu và đóng góp cốt lõi của đề tài.',
  },
  D2: {
    name: 'Lập luận học thuật',
    desc: 'Trình bày mạch lạc, logic chặt chẽ giữa cơ sở lý thuyết, phương pháp và kết quả.',
  },
  D3: {
    name: 'Lý giải dựa trên bằng chứng',
    desc: 'Bảo vệ luận điểm bằng số liệu, kết quả thực nghiệm hoặc trích dẫn cụ thể.',
  },
  D4: {
    name: 'Phản hồi câu hỏi',
    desc: 'Trả lời đúng trọng tâm câu hỏi của hội đồng, xử lý tình huống rõ ràng.',
  },
  D5: {
    name: 'Tư duy phản biện',
    desc: 'Nhận diện được giả định, giới hạn nghiên cứu và hướng khắc phục/phát triển.',
  },
}

const RUBRIC_SCALE = [
  { code: '1', title: 'Chưa đạt', desc: 'Trả lời sai trọng tâm hoặc thiếu căn cứ cơ bản.' },
  { code: '2', title: 'Đạt mức cơ bản', desc: 'Trả lời được ý chính nhưng còn sơ lược, ít dẫn chứng.' },
  { code: '3', title: 'Tốt', desc: 'Lập luận rõ ràng, có dẫn chứng cụ thể và xử lý câu hỏi hợp lý.' },
  { code: '4', title: 'Xuất sắc', desc: 'Phân tích sâu sắc, phản biện sắc bén và dẫn chứng thuyết phục.' },
  { code: 'NE-O', title: 'Không có cơ hội đánh giá', desc: 'Câu hỏi trong phiên chưa chạm tới tiêu chí này.' },
  { code: 'NE-V', title: 'Không đủ bằng chứng hợp lệ', desc: 'Có hỏi nhưng chưa đủ dữ kiện để kết luận mức điểm.' },
] as const

function DimensionRow({ code, row, indices, invalid, change, inspect }: {
  inspect?: (index: number) => void
  code: DimensionCode
  row: Row
  indices: number[]
  invalid: boolean
  change: (row: Row) => void
}) {
  const meta = DIMENSION_META[code]
  return (
    <div className={styles.dimension}>
      <div className={styles.dimensionHeader}>
        <h3 className="editorial-numeric">{code}</h3>
        <div>
          <p className={styles.dimensionName}>{meta.name}</p>
          <p className={styles.dimensionDesc}>{meta.desc}</p>
        </div>
      </div>
      <div>
        <fieldset aria-describedby={invalid ? code + '-error' : undefined}>
          <legend>Mức đánh giá <span className="sr-only">{code}</span></legend>
          <div className={styles.scores}>
            {scoreOptions.map(score => <label key={score} className="editorial-numeric">
              <input className="sr-only" type="radio" name={code} value={score} checked={row.score === score}
                aria-invalid={invalid} onChange={() => change({ ...row, score })} />
              {score}
            </label>)}
          </div>
          {inspect && row.score !== null && <button type="button" className="editorial-link mt-2 text-sm"
            aria-label={'Bỏ chọn điểm ' + code} onClick={() => change({ ...row, score: null })}>Bỏ chọn điểm</button>}
          {invalid && <p id={code + '-error'} className={styles.issue}>Chọn mức đánh giá cho {code}.</p>}
        </fieldset>
        {indices.length > 0 && <fieldset className={styles.evidence}>
          <legend>Lượt dẫn chứng <span className="sr-only">{code}</span></legend>
          {indices.map(index => <label key={index} className="editorial-numeric">
            <input type="checkbox" checked={row.evidence_turns.includes(index)}
              onChange={event => change({ ...row, evidence_turns: event.target.checked
                ? [...row.evidence_turns, index].sort((a, b) => a - b)
                : row.evidence_turns.filter(i => i !== index) })} />
            {String(index).padStart(2, '0')}
          </label>)}
          {inspect && <div className="flex flex-wrap gap-x-3">
            {indices.map(index => <button key={index} type="button" className="editorial-link py-1 text-sm"
              onClick={() => inspect(index)}>Xem lượt {index}</button>)}
          </div>}
        </fieldset>}
      </div>
      <label>Nhận xét <span className="sr-only">{code}</span>
        <textarea rows={2} value={row.rationale} onChange={event => change({ ...row, rationale: event.target.value })} />
      </label>
    </div>
  )
}

function transcriptLink({ session_id, turns }: LecturerDetail | Session) {
  return function inspect(index: number) {
    const turn = turns.find(t => t.turn_index === index)
    if (!turn) return
    const toggle = document.querySelector<HTMLButtonElement>(
      `[data-session-id="${session_id}"] [data-turn-id="${turn.turn_id}"][data-turn-index="${index}"] h3 button`)
    if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click()
    toggle?.focus()
    toggle?.scrollIntoView({ block: 'center' })
  }
}

type DraftControls = ReturnType<typeof useIndependentDraft>

export function HttpIndependentAssessment({ api, detail, accept }: {
  api: Parameters<typeof useIndependentDraft>[0]
  detail: LecturerDetail
  accept: (next: LecturerDetail) => void
}) {
  const http = useIndependentDraft(api, detail, accept)
  const decision = useReviewDecision(api, detail, accept)
  const busy = http.frozen || http.phase === 'saving' || http.phase === 'conflict'
  return <>
    <IndependentAssessment session={detail} http={{ ...http,
      canSave: http.canSave && decision.phase === 'ready', canLock: http.canLock && decision.phase === 'ready' }} />
    <HttpComparison api={api} detail={detail} accept={accept} inspect={transcriptLink(detail)}
      decision={decision} busy={busy} />
  </>
}

function DraftPreview({ draft }: { draft: IndependentDraft }) {
  return <div className="whitespace-pre-wrap text-sm">
    {dimensions.map(code => {
      const row = draft.dimensions[code]
      return <p key={code}>{code} · {row.score ?? 'Chưa chọn'} · {row.rationale}
        {row.evidence_turns.length > 0 && ' · Lượt ' + row.evidence_turns.join(', ')}</p>
    })}
    <p>{draft.overall_feedback}</p>
  </div>
}

type AssessmentProps =
  | { session: Session; store: Store; isDemo?: boolean; http?: never }
  | { session: LecturerDetail; http: DraftControls; store?: never; isDemo?: never }

export function IndependentAssessment({ session, store, http, isDemo = false }: AssessmentProps) {
  const { review, session_id, turns } = session
  const [edit, setEdit] = useState<{ form: IndependentDraft; revision: number; base?: string } | null>(null)
  const [error, setError] = useState('')
  const [validate, setValidate] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const confirmingRevision = useRef<number | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const saved = review.independent ?? review.independent_draft
  const form = http?.edit ?? edit?.form ?? saved ?? empty
  // Saving a comment changes the record revision without replacing the rubric being edited.
  const revision = edit && edit.base !== JSON.stringify(saved) ? edit.revision : review.revision
  const indices = turns
    .filter(t => typeof t.student_answer === 'string' && t.student_answer.trim().length > 0)
    .map(t => t.turn_index)
    .sort((a, b) => a - b)
  const locked = review.independent_locked
  const stateText = http ? http.status : locked ? 'Đã khóa đánh giá độc lập' : error ? 'Lưu không thành công'
    : edit ? 'Có thay đổi chưa lưu' : review.independent_draft ? 'Đã lưu nháp' : saved ? 'Đã lưu' : 'Chưa lưu'
  const visible = !http && canViewAI(session, review, 'LECTURER')
  const ai = visible && validAssessment(session.ai_pre_hitl, session, 'AI_PRE_HITL') ? session.ai_pre_hitl : null
  const missing = dimensions.filter(code => form.dimensions[code].score === null)
  const candidate = { session_id, scorer_type: 'LECTURER_INDEPENDENT',
    dimensions: form.dimensions, overall_feedback: form.overall_feedback }

  function update(next: IndependentDraft) {
    if (http) return http.update(next)
    setEdit({ form: next, revision, base: edit ? edit.base : JSON.stringify(saved) })
    setError('')
  }

  function save(lock: boolean) {
    if (http) {
      void http.save(lock ? form : undefined).then(() => {
        if (lock) status.current?.focus()
      })
      return
    }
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

  const inspect = transcriptLink(session)

  function confirmLock() {
    setValidate(true)
    if (missing.length) {
      formRef.current?.querySelector<HTMLInputElement>('input[name="' + missing[0] + '"]')?.focus()
      return
    }
    if (http && (!http.canLock || !validAssessment(candidate, session, 'LECTURER_INDEPENDENT'))) {
      setError('Kiểm tra lại điểm và lượt dẫn chứng của từng tiêu chí.')
      return
    }
    confirmingRevision.current = revision
    dialog.current?.showModal()
  }

  return <>
    <section className={styles.independent} aria-labelledby="independent-title">
      <div className={styles.assessmentHeading}>
        <div>
          <p className={styles.stepLabel}>Bước 2 · Đánh giá độc lập</p>
          <h2 id="independent-title">Đánh giá độc lập của giảng viên</h2>
        </div>
        <p ref={status} role="status" tabIndex={-1}>
          {stateText}
        </p>
      </div>
      {http?.phase === 'conflict' && <div className="my-4">
        <p role="alert" className={styles.issue}>{locked
          ? 'Hồ sơ đã khóa hoặc đã duyệt. Bạn có thể sao chép bản nháp chưa lưu bên dưới.'
          : 'Bản trên máy chủ khác bản vừa gửi. Hãy đối chiếu trước khi tiếp tục.'}</p>
        {locked && http.edit ? <DraftPreview draft={http.edit} /> :
          <details><summary>Xem bản trên máy chủ</summary>
            {saved ? <DraftPreview draft={saved} /> : <p>Chưa có bản chấm độc lập.</p>}
          </details>}
        <div className={styles.actions}>
          <Button type="button" className="h-auto whitespace-normal py-2" onClick={() => http.resolve(true)}>Bỏ nháp trên máy và dùng bản máy chủ</Button>
          {!locked && <Button type="button" className={styles.secondary} onClick={() => http.resolve(false)}>
            Giữ nháp để chỉnh sửa</Button>}
        </div>
        {!locked && <p className={styles.hint}>Nếu giữ nháp, lần lưu tiếp theo sẽ thay thế bản chấm trên máy chủ.</p>}
      </div>}
      {locked && review.independent ? <>
        <RubricSummary assessment={review.independent} />
        {http && <div className="flex flex-wrap gap-x-3">
          {indices.filter(index => dimensions.some(code =>
            review.independent?.dimensions[code].evidence_turns.includes(index))).map(index =>
            <button key={index} type="button" className="editorial-link py-1 text-sm" onClick={() => inspect(index)}>
              Xem lượt {index}
            </button>)}
        </div>}
        <h3>Nhận xét tổng quan độc lập</h3>
        <p className={styles.ink}>{review.independent.overall_feedback || 'Chưa có dữ liệu'}</p>
      </> : canEdit(review) && <>
        <p>Vui lòng hoàn thành đánh giá độc lập trước khi đối chiếu với nhận xét của AI.</p>
        <p className={styles.hint}>Chọn mức đánh giá cho từng tiêu chí D1–D5 (1–4, NE-O hoặc NE-V). Lượt dẫn chứng và nhận xét chi tiết là tùy chọn.</p>
        <details className={styles.rubricGuide}>
          <summary>Xem hướng dẫn thang điểm Rubric 3 (1–4, NE-O, NE-V)</summary>
          <ul className={styles.rubricScale}>
            {RUBRIC_SCALE.map(item => (
              <li key={item.code}>
                <span className={`editorial-numeric ${styles.rubricCode}`}>{item.code}</span>
                <span><strong>{item.title}</strong> - {item.desc}</span>
              </li>
            ))}
          </ul>
        </details>
        <form ref={formRef} onSubmit={event => { event.preventDefault(); save(false) }}>
          <fieldset className="min-w-0" disabled={http?.frozen}>
          {dimensions.map(code => <DimensionRow key={code} code={code} indices={indices} row={form.dimensions[code]}
            inspect={http ? inspect : undefined}
            invalid={validate && missing.includes(code)}
            change={row => update({ ...form, dimensions: { ...form.dimensions, [code]: row } })} />)}
          <div className={styles.overallBlock}>
            <label className={styles.overall}>Nhận xét tổng quan độc lập
              <textarea rows={3} aria-describedby="independent-overall-hint"
                placeholder="Ghi nhận điểm mạnh, hạn chế hoặc câu hỏi cần lưu ý (tùy chọn)..."
                value={form.overall_feedback}
                onChange={event => update({ ...form, overall_feedback: event.target.value })} />
            </label>
            <p id="independent-overall-hint" className={styles.fieldHint}>
              Lưu riêng trước khi xem đánh giá của AI để đảm bảo tính khách quan (nội bộ giảng viên, chưa công bố tới sinh viên).
            </p>
          </div>
          </fieldset>
          {validate && missing.length > 0 && <p role="alert" className={styles.issue}>
            Cần chọn đủ mức D1–D5 trước khi khóa. Còn thiếu {missing.join(', ')}.
          </p>}
          {error && <p role="alert" className={styles.issue}>{error}</p>}
          {http?.phase === 'failed' && <p role="alert" className={styles.issue}>Lưu thất bại. Bản nháp vẫn được giữ trên trang.</p>}
          {http?.phase === 'blocked' && <div role="alert" className={styles.issue}>
            Chưa thể đối soát. Hãy giữ trang này mở để tránh mất bản nháp.
            <Button type="button" onClick={() => void http.reconcile()}>Tải lại dữ liệu</Button>
          </div>}
          <div className={styles.actions}>
            <span>
              <span aria-hidden="true">{stateText}</span>
              {' · '}
              {missing.length > 0
                ? 'Chưa chọn: ' + missing.join(', ')
                : http ? 'Đã chọn đủ D1–D5' : 'Đã chọn đủ D1–D5, sẵn sàng khóa'}
            </span>
            <Button type="submit" disabled={http && !http.canSave} className={styles.secondary}>{http ? 'Lưu nháp' : 'Lưu đánh giá'}</Button>
            <Button type="button" disabled={http && !http.canLock} onClick={confirmLock}>Khóa đánh giá độc lập</Button>
          </div>
        </form>
        <dialog className={styles.lockDialog} ref={dialog} aria-labelledby="lock-title" aria-describedby="lock-description">
          <h3 id="lock-title">{http ? 'Bạn có chắc chắn muốn khóa đánh giá độc lập?' : 'Khóa đánh giá độc lập?'}</h3>
          <p id="lock-description">{http ? 'Sau khi khóa, bạn không thể chỉnh sửa bộ điểm độc lập này. Đánh giá AI sẽ được mở để đối chiếu.' : 'Sau khi xác nhận, đánh giá độc lập của bạn sẽ được lưu và không thể chỉnh sửa. Bạn có thể tiếp tục đối chiếu với đánh giá sơ bộ của AI.'}</p>
          <div className={styles.actions}>
            <Button className={styles.secondary} onClick={() => dialog.current?.close()}>{http ? 'Hủy' : 'Quay lại chỉnh sửa'}</Button>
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
    {!http && <AIAssessment visible={visible} assessment={ai} isDemo={isDemo} />}
  </>
}

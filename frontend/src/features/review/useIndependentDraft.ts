import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@/services/apiError'
import { ReviewError, type createReviewApi, type LecturerDetail } from '@/services/reviewApi'
import { validAssessment, dimensions, validIndependentDraft } from './review.workflow'
import type { IndependentDraft, ReviewRecord } from './review.types'

export type Client = Extract<ReturnType<typeof createReviewApi>, { mode: 'http' }>
type Attempt = { revision: number; independent_draft: IndependentDraft; lock: boolean }
type Phase = 'idle' | 'locking' | 'lockFailed' | 'saving' | 'failed' | 'checking' | 'blocked' | 'conflict'

export function matches(saved: IndependentDraft | undefined, sent: IndependentDraft) {
  return saved && saved.overall_feedback === sent.overall_feedback && dimensions.every(code => {
    const a = saved.dimensions[code], b = sent.dimensions[code]
    return a.score === b.score && a.rationale === b.rationale &&
      a.evidence_turns.length === b.evidence_turns.length &&
      a.evidence_turns.every((index, i) => index === b.evidence_turns[i])
  })
}

function confirmed(record: ReviewRecord, sent: Attempt) {
  if (sent.lock) return record.revision > sent.revision && record.independent_locked &&
    !!record.independent && matches(record.independent, sent.independent_draft)
  return record.revision > sent.revision && !record.independent_locked &&
    matches(record.independent_draft, sent.independent_draft)
}

export function useIndependentDraft(api: Client, detail: LecturerDetail, accept: (next: LecturerDetail) => void) {
  const { session_id, review } = detail
  const [edit, setEdit] = useState<IndependentDraft | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const pending = useRef<Attempt | null>(null)
  const request = useRef<AbortController | null>(null)
  const locked = review.independent_locked || review.review_status === 'APPROVED'
  const canLock = !locked && (phase === 'idle' || phase === 'failed' || phase === 'lockFailed')
  const canSave = canLock && !!edit

  useEffect(() => () => { request.current?.abort() }, [api, session_id])

  function acknowledge(next: LecturerDetail, sent: Attempt) {
    accept(next)
    pending.current = null
    // Edits are immutable. A newer object belongs to the next save.
    setEdit(current => current === sent.independent_draft ? null : current)
    setPhase('idle')
  }

  async function reconcile() {
    const sent = pending.current
    if (!sent || request.current) return
    const controller = new AbortController()
    request.current = controller
    setPhase('checking')
    try {
      const latest = await api.getSession(session_id, controller.signal)
      if (controller.signal.aborted) return
      if (latest.review.revision < sent.revision || latest.thesis_id.toLowerCase() !== detail.thesis_id.toLowerCase()) {
        setPhase('blocked')
      } else if (confirmed(latest.review, sent)) {
        acknowledge(latest, sent)
      } else if (sent.lock && !latest.review.independent_locked && latest.review.revision === sent.revision) {
        pending.current = null
        setPhase('lockFailed')
      } else {
        if (sent.lock) setEdit(sent.independent_draft)
        accept(latest)
        setPhase('conflict')
      }
    } catch {
      if (!controller.signal.aborted) setPhase('blocked')
    } finally {
      request.current = null
    }
  }

  async function save(lockForm?: IndependentDraft) {
    const form = lockForm ?? edit
    if (!form || !(lockForm ? canLock : canSave) || request.current || pending.current) return
    const { dimensions, overall_feedback } = form
    const assessment = { session_id, scorer_type: 'LECTURER_INDEPENDENT', dimensions, overall_feedback }
    const revision = review.revision
    const write = (signal: AbortSignal) => lockForm && validAssessment(assessment, detail, 'LECTURER_INDEPENDENT')
      ? api.lock(session_id, { revision, assessment }, signal)
      : !lockForm && validIndependentDraft(form, detail)
        ? api.saveDraft(session_id, { revision, independent_draft: form }, signal)
        : Promise.reject(new Error('Invalid rubric'))
    const sent = { revision, independent_draft: form, lock: !!lockForm }
    const controller = new AbortController()
    pending.current = sent
    request.current = controller
    setPhase(lockForm ? 'locking' : 'saving')
    try {
      const record = await write(controller.signal)
      if (controller.signal.aborted) return
      if (confirmed(record, sent) && record.review_status === review.review_status) {
        acknowledge({ ...detail, review: record }, sent)
        return
      }
    } catch (error) {
      if (controller.signal.aborted) return
      const uncertain = error instanceof ReviewError && error.commitUnknown
      const conflict = error instanceof ApiError && ['REVIEW_CONFLICT','REVIEW_ALREADY_APPROVED',
        'INDEPENDENT_ALREADY_LOCKED','SESSION_COMMIT_UNKNOWN'].includes(error.error.code)
      if (!uncertain && !conflict) {
        pending.current = null
        setPhase(lockForm ? 'lockFailed' : 'failed')
        return
      }
    } finally {
      request.current = null
    }
    await reconcile()
  }

  function resolve(useServer: boolean) {
    if (phase !== 'conflict' || (locked && !useServer)) return
    if (useServer) setEdit(null)
    pending.current = null
    setPhase('idle')
  }

  const frozen = phase === 'locking' || phase === 'checking' || phase === 'blocked'
  function update(form: IndependentDraft) {
    if (locked || frozen) return
    // A restored complete assessment also has session_id and scorer_type. Neither belongs in a draft.
    setEdit({ dimensions: form.dimensions, overall_feedback: form.overall_feedback })
    if (phase === 'failed' || phase === 'lockFailed') setPhase('idle')
  }

  const status = phase === 'locking' ? 'Đang khóa…' : phase === 'lockFailed' ? 'Chưa khóa được đánh giá'
    : phase === 'saving' ? 'Đang lưu…' : phase === 'checking' ? 'Đang đối soát dữ liệu…'
    : phase === 'blocked' ? 'Chưa xác minh được kết quả lưu' : phase === 'conflict' ? 'Bản nháp chưa đồng bộ'
    : phase === 'failed' ? 'Lưu thất bại' : locked ? 'Đã khóa đánh giá độc lập'
    : edit ? 'Có thay đổi chưa lưu' : review.independent_draft || review.independent ? 'Đã lưu' : 'Chưa lưu'
  return { edit, phase, status, frozen, canLock, canSave, update, save, reconcile, resolve }
}

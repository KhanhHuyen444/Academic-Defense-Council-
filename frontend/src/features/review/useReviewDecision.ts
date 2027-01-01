import { useEffect, useRef, useState } from 'react'
import { ApiError } from '@/services/apiError'
import { ReviewError, type Comparison, type LecturerDetail, type ReviewRecord } from '@/services/reviewApi'
import { detail as validDetail } from '@/services/reviewApi.validation'
import type { FinalAssessment, LecturerDraft } from './review.types'
import { matches, type Client } from './useIndependentDraft'

type Command =
  | { type: 'draft'; draft: LecturerDraft }
  | { type: 'REQUEST_REVIEW'; reason: string }
  | { type: 'RESUME' }
  | { type: 'approve'; final: FinalAssessment; comparison: Comparison }

function unchanged(a: ReviewRecord, b: ReviewRecord) {
  return a.independent_locked === b.independent_locked &&
    (b.independent ? matches(a.independent ?? undefined, b.independent) : !a.independent) &&
    (b.independent_draft ? matches(a.independent_draft, b.independent_draft) : !a.independent_draft)
}

function confirmed(record: ReviewRecord, before: ReviewRecord, command: Command) {
  if (record.revision !== before.revision + 1 || !unchanged(record, before)) return false
  const draft = command.type === 'draft' ? command.draft : before.draft
  if (command.type !== 'approve' && (record.draft.comment !== draft.comment ||
    record.draft.override_reason !== draft.override_reason)) return false
  switch (command.type) {
    case 'draft': return record.review_status === before.review_status && record.review_reason === before.review_reason
    case 'REQUEST_REVIEW': return record.review_status === 'NEEDS_REVIEW' &&
      record.review_reason === (command.reason.trim() || null)
    case 'RESUME': return record.review_status === 'PENDING' && record.review_reason === null
    case 'approve': return record.review_status === 'APPROVED' && !!record.final_post_hitl &&
      matches(record.final_post_hitl, command.final) &&
      record.final_post_hitl.override_reason === command.final.override_reason
  }
}

type Phase = 'ready' | 'writing' | 'checking' | 'blocked' | 'conflict'
export function useReviewDecision(api: Client, detail: LecturerDetail, accept: (value: LecturerDetail) => void) {
  const { session_id, review } = detail
  const [phase, setPhase] = useState<Phase>('ready')
  const [message, setMessage] = useState('')
  const [edit, setEdit] = useState<LecturerDraft | null>(null)
  const [reason, setReason] = useState('')
  const pending = useRef<Command | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [api, session_id])

  function finish(next: LecturerDetail, command: Command) {
    pending.current = null
    accept(next)
    setPhase('ready')
    if (command.type === 'draft') setEdit(null)
    if (command.type === 'REQUEST_REVIEW') setReason('')
    setMessage({ draft: 'Đã lưu nhận xét.', REQUEST_REVIEW: 'Đã yêu cầu xem lại.',
      RESUME: 'Đã mở lại xử lý.', approve: 'Đã xác nhận kết quả thành công.' }[command.type])
  }

  async function reconcile() {
    const command = pending.current
    if (!command || active.current) return
    const controller = new AbortController()
    active.current = controller
    setPhase('checking')
    try {
      const next = await api.getSession(session_id, controller.signal)
      if (controller.signal.aborted) return
      if (next.review.revision < review.revision || next.thesis_id.toLowerCase() !== detail.thesis_id.toLowerCase() ||
        (review.independent_locked && !unchanged(next.review, review))) {
        setPhase('blocked')
        return
      }
      if (confirmed(next.review, review, command)) return finish(next, command)
      pending.current = null
      accept(next)
      const changed = next.review.revision !== review.revision
      setPhase(changed && next.review.review_status !== 'APPROVED' ? 'conflict' : 'ready')
      setMessage(next.review.review_status === 'APPROVED' ? 'Hồ sơ đã được duyệt trên máy chủ.'
        : changed ? 'Hồ sơ đã thay đổi. Hãy đối chiếu bản trên máy chủ trước khi tiếp tục.'
          : 'Máy chủ chưa xác nhận thay đổi. Nội dung đang nhập vẫn được giữ.')
    } catch {
      if (!controller.signal.aborted) setPhase('blocked')
    } finally {
      active.current = null
    }
  }

  async function write(command: Command) {
    if (phase !== 'ready' || active.current || pending.current || review.review_status === 'APPROVED') return
    const { revision } = review
    if (command.type === 'approve' && (!review.independent_locked || review.review_status !== 'PENDING' ||
      command.comparison.revision !== revision)) return
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    pending.current = command
    setPhase('writing')
    setMessage('')
    try {
      const record = command.type === 'draft'
        ? await api.saveDraft(session_id, { revision, draft: command.draft }, signal)
        : command.type === 'approve'
          ? await api.approve(session_id, { revision, final: command.final }, signal, command.comparison)
          : await api.review(session_id, command.type === 'REQUEST_REVIEW'
            ? { revision, action: command.type, reason: command.reason }
            : { revision, action: command.type }, signal)
      if (signal.aborted) return
      const next = { ...detail, review: record,
        ai_pre_hitl: command.type === 'approve' ? command.comparison.ai_pre_hitl : detail.ai_pre_hitl }
      if (validDetail(next, session_id) && confirmed(record, review, command)) return finish(next, command)
    } catch (error) {
      if (signal.aborted) return
      const code = error instanceof ApiError ? error.error.code : ''
      if (!(error instanceof ReviewError && error.commitUnknown) &&
        !['SESSION_COMMIT_UNKNOWN','REVIEW_CONFLICT','REVIEW_ALREADY_APPROVED','INVALID_REVIEW_TRANSITION',
          'REVIEW_RESUME_REQUIRED','INDEPENDENT_NOT_LOCKED','AI_ASSESSMENT_UNAVAILABLE'].includes(code)) {
        pending.current = null
        setPhase('ready')
        setMessage(code === 'OVERRIDE_REASON_REQUIRED' ? 'Cần nhập lý do hiệu chỉnh.'
          : 'Không thể ghi thay đổi. Vui lòng kiểm tra lại dữ liệu và quyền truy cập.')
        return
      }
    } finally {
      active.current = null
    }
    await reconcile()
  }

  return { phase, message, reason, setReason, draft: edit ?? review.draft, write, reconcile,
    update(draft: LecturerDraft) { setEdit(draft); setMessage('') },
    resolve(discard: boolean) {
      if (discard) { setEdit(null); setReason('') }
      setPhase('ready')
      setMessage('')
    } }
}

import type { UserRole } from '@/types/contract'
import { isInteractiveDemo } from './review.demo'
import { reviewFixtures, needsReviewDemoId } from './review.fixtures'
import type { ReviewAction, ReviewRecord, ReviewSession, ReviewStorageEnvelope } from './review.types'
import {
  approvalIssues, initialReview, lecturerView, resultView, selectSession, shape, transition, validAssessment, validIndependentDraft,
} from './review.workflow'

const prefix = 'adc.demo.review.v1.record.'
const demoPrefix = 'adc.demo.review.v1.hitl-practice.'
const changes = new EventTarget()

function keyFor(id: string) {
  return (isInteractiveDemo(id) ? demoPrefix : prefix) + id
}

function timestamp(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
}

function validRecord(v: unknown, s: ReviewSession): v is ReviewRecord {
  const keys = Object.keys(initialReview(s))
  if (v && typeof v === 'object' && Object.hasOwn(v, 'independent_draft')) {
    keys.push('independent_draft')
    if (!shape(v, keys) || v.independent !== null || !validIndependentDraft(v.independent_draft, s)) return false
  }
  if (!shape(v, keys) || v.session_id !== s.session_id ||
      !shape(v.draft, ['comment', 'override_reason']) || typeof v.draft.comment !== 'string' ||
      typeof v.draft.override_reason !== 'string' || typeof v.independent_locked !== 'boolean' ||
      typeof v.revision !== 'number' || !Number.isSafeInteger(v.revision) || v.revision < 1 ||
      !timestamp(v.updated_at) || (v.review_reason !== null && typeof v.review_reason !== 'string')) return false
  const independent = v.independent
  if (independent !== null && !validAssessment(independent, s, 'LECTURER_INDEPENDENT')) return false
  if (v.independent_locked && !independent) return false
  if (v.review_status === 'APPROVED') {
    if (!v.independent_locked || !timestamp(v.approved_at) || v.review_reason !== null) return false
    const pending = { ...initialReview(s), independent_locked: true, independent }
    return !approvalIssues(s, pending, v.final_post_hitl, v.lecturer).length
  }
  return (v.review_status === 'NEEDS_REVIEW' || (v.review_status === 'PENDING' && v.review_reason === null)) &&
    v.approved_at === null && v.final_post_hitl === null && v.lecturer === null
}

type Store = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>

// Only the demo catalogue is used here. Do not access adc.demo.api or change role/theme.
export function reviewStorage(target?: Store, sessions = reviewFixtures()) {
  function read(s: ReviewSession): ReviewRecord {
    let raw
    try {
      raw = (target ?? globalThis.localStorage).getItem(keyFor(s.session_id))
    } catch {
      throw new Error('Không thể đọc bộ nhớ trình duyệt.')
    }
    if (raw === null) return initialReview(s, s.session_id === needsReviewDemoId
      ? '[DEMO] Cần kiểm tra phiên chưa có câu trả lời.' : null)
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch {
      throw new Error('Dữ liệu hồ sơ không phải JSON hợp lệ.')
    }
    if (!shape(data, ['version', 'record']) || data.version !== 1 || !validRecord(data.record, s))
      throw new Error('Hồ sơ sai cấu trúc, phiên hoặc phiên bản.')
    return data.record
  }

  function find(id: string) {
    const session = sessions.find(s => s.session_id === id)
    if (!session) throw new Error('Không tìm thấy phiên.')
    return session
  }

  return {
    list() {
      const order = { PENDING: 0, NEEDS_REVIEW: 1, APPROVED: 2 }
      return sessions.map(({ session_id, student, thesis_title, ended_at, status }) => {
        const summary = { session_id, student: { ...student }, thesis_title, ended_at, status }
        try {
          const { review_status, approved_at } = read(find(session_id))
          return { ...summary, review_status, approved_at, error: null }
        } catch (error) {
          return { ...summary, review_status: null, approved_at: null, error: String(error) }
        }
      }).sort((a, b) =>
        (a.review_status ? order[a.review_status] : 3) - (b.review_status ? order[b.review_status] : 3) ||
        (a.approved_at && b.approved_at ? b.approved_at.localeCompare(a.approved_at) :
          a.ended_at.localeCompare(b.ended_at)))
    },
    lecturer(params: URLSearchParams) {
      const s = selectSession(sessions, params)
      return s ? lecturerView(s, read(s)) : null
    },
    result(params: URLSearchParams, role: UserRole) {
      const s = selectSession(sessions, params)
      return s ? resultView(s, read(s), role) : null
    },
    save(id: string, revision: number, action: ReviewAction) {
      const s = find(id)
      const current = read(s)
      if (current.revision !== revision) throw new Error('Hồ sơ đã thay đổi. Hãy tải lại trước khi lưu.')
      const record = transition(s, current, action, new Date().toISOString())
      if (!validRecord(record, s)) throw new Error('Dữ liệu lưu không hợp lệ.')
      const data: ReviewStorageEnvelope = { version: 1, record }
      try {
        const store = target ?? globalThis.localStorage
        store.setItem(keyFor(id), JSON.stringify(data))
      } catch {
        throw new Error('Không thể lưu hồ sơ vào bộ nhớ trình duyệt.')
      }
      changes.dispatchEvent(new Event('change'))
      return lecturerView(s, record)
    },
    resetDemo(id: string) {
      if (!isInteractiveDemo(id)) throw new Error('Chỉ có thể đặt lại phiên thực hành DEMO HITL.')
      const s = find(id)
      try {
        const store = target ?? globalThis.localStorage
        if (typeof store.removeItem !== 'function') throw new Error('unavailable')
        store.removeItem(keyFor(id))
      } catch {
        throw new Error('Không thể đặt lại phiên demo trong bộ nhớ trình duyệt.')
      }
      changes.dispatchEvent(new Event('change'))
      return lecturerView(s, read(s))
    },
    subscribe(listener: () => void) {
      function changed(event: StorageEvent) {
        if (event.key === null || event.key.startsWith(prefix) || event.key.startsWith(demoPrefix)) listener()
      }
      changes.addEventListener('change', listener)
      globalThis.window?.addEventListener('storage', changed)
      return () => {
        changes.removeEventListener('change', listener)
        globalThis.window?.removeEventListener('storage', changed)
      }
    },
  }
}

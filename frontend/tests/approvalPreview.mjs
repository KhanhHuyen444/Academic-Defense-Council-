import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { LecturerFeedback } from '../src/features/review/components/LecturerFeedback'
import { reviewStorage } from '../src/features/review/review.storage'
import { question } from '../src/services/mockData'

// Test-only browser context. Use a separate sessionStorage record for reload checks.
export function previewSource(ai) {
  return {
    session_id: ai.session_id, ai_pre_hitl: ai, ai_public: false,
    thesis_title: '[DEMO] Phiếu kiểm thử Rubric 3',
    student: { name: 'Mẫu kiểm thử' },
    turns: [0, 1, 2].map(i => question('test-' + i, '', i)),
  }
}

export function preview(ai) {
  const host = globalThis.document.createElement('main')
  host.className = 'mx-auto max-w-5xl bg-card p-5 sm:p-10'
  globalThis.document.body.replaceChildren(host)
  const root = createRoot(host)
  const store = reviewStorage(globalThis.sessionStorage, [previewSource(ai)])
  const params = new globalThis.URLSearchParams({ sessionId: ai.session_id })
  const read = () => store.lecturer(params)
  if (!read().review.revision) {
    store.save(ai.session_id, 0, { type: 'lock', assessment: { ...ai, scorer_type: 'LECTURER_INDEPENDENT' } })
  }
  function render() {
    root.render(createElement(LecturerFeedback, { store, session: read() }))
  }
  store.subscribe(render)
  render()
  globalThis.previewRecord = read
}

import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { RoleProvider } from '../src/context/RoleContext'
import { ReviewResultPage as ResultPage } from '../src/pages/ResultPage'
import { reviewStorage } from '../src/features/review/review.storage'
import { previewSource } from './approvalPreview.mjs'

export function preview(ai, role) {
  const host = globalThis.document.createElement('main')
  host.className = 'p-4'
  globalThis.document.body.replaceChildren(host)
  globalThis.localStorage.setItem('adc.demo.role', role)
  const time = '2026-12-01T02:00:00Z'
  const store = reviewStorage(globalThis.sessionStorage, ai ? [{
    ...previewSource(ai), ai_public: true, started_at: time, ended_at: time,
  }] : [])
  createRoot(host).render(h(MemoryRouter, null, h(RoleProvider, null, h(ResultPage, { store }))))
  globalThis.approvePreview = () => {
    store.save(ai.session_id, 0, { type: 'lock', assessment: {
      ...ai, scorer_type: 'LECTURER_INDEPENDENT', overall_feedback: 'Nội bộ',
    } })
    store.save(ai.session_id, 1, { type: 'approve', lecturer: { name: 'Giảng viên DEMO', id: 'demo' },
      final: { ...ai, scorer_type: 'FINAL_POST_HITL', overall_feedback: 'Nhận xét đã công bố.', override_reason: 'Nội bộ' } })
  }
}

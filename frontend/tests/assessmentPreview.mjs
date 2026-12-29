import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { IndependentAssessment } from '../src/features/review/components/IndependentAssessment'
import { reviewStorage } from '../src/features/review/review.storage'
import { question } from '../src/services/mockData'

// Only the test browser mounts this contract example. It never enters the demo catalogue.
export function preview(ai) {
  const doc = globalThis.document
  const host = doc.createElement('main')
  host.className = 'mx-auto max-w-5xl bg-card p-5 sm:p-10'
  doc.body.replaceChildren(host)
  const root = createRoot(host)
  const source = {
    session_id: ai.session_id, ai_pre_hitl: ai, ai_public: false,
    turns: [0, 1, 2].map(i => question('test-' + i, '', i)),
  }
  const data = new Map()
  const store = reviewStorage({ getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }, [source])
  function render() {
    const session = store.lecturer(new globalThis.URLSearchParams({ sessionId: ai.session_id }))
    root.render(createElement(IndependentAssessment, { store, session }))
  }
  store.subscribe(render)
  render()
  globalThis.readTestAI = () => source.ai_pre_hitl
}

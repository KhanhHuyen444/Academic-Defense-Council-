// Browser-only component harness. No session or persisted data is modified.
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionTranscript } from '../src/features/review/components/SessionTranscript'
import { demoCitations, question } from '../src/services/mockData'
import { reviewFixtures } from '../src/features/review/review.fixtures'

export function preview(empty = false) {
  const doc = globalThis.document
  const host = doc.createElement('main')
  host.className = 'mx-auto max-w-5xl bg-card p-5 sm:p-10'
  doc.body.replaceChildren(host)
  const [chunk] = demoCitations()
  const first = question('preview-first', '', 0)
  const second = question('preview-second', '', 1)
  // Repeated occurrences of the same library example exercise ownership and numbering.
  first.evidence_chunks = [chunk, chunk]
  second.evidence_chunks = [chunk]
  const last = question('preview-fallback', '', 2)
  delete last.strategy
  delete last.agent_role
  last.raw_ai_question = last.raw_ai_question.repeat(12)
  last.student_answer = reviewFixtures()[0].turns.slice(0, 2).map(t => t.student_answer).join('\n\n')
  const turns = Object.freeze(empty ? [] : [last, second, first])
  createRoot(host).render(createElement(SessionTranscript, { turns }))
  return chunk
}

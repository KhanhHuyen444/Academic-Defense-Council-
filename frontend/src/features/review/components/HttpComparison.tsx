import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/services/apiError'
import type { Comparison, LecturerDetail } from '@/services/reviewApi'
import { answeredTurnIndices } from '@/services/reviewApi.validation'
import { matches, type Client } from '../useIndependentDraft'
import { dimensions } from '../review.workflow'
import { AIAssessment } from './AIAssessment'
import { HttpFeedback } from './HttpFeedback'
import type { useReviewDecision } from '../useReviewDecision'
import styles from '../review.module.css'

type Result = { detail: LecturerDetail } & ({ data: Comparison } | { error: string })

export function HttpComparison({ api, detail, accept, inspect, decision, busy }: {
  decision: ReturnType<typeof useReviewDecision>
  busy: boolean
  api: Client
  detail: LecturerDetail
  accept: (next: LecturerDetail) => void
  inspect: (index: number) => void
}) {
  const [result, setResult] = useState<Result | null>(null)
  const [attempt, setAttempt] = useState(0)
  const refreshed = useRef(false)

  useEffect(() => {
    const { session_id, review } = detail
    if (!review.independent_locked || !review.independent) return
    const independent = review.independent
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const data = await api.getComparison(session_id, signal)
        if (signal.aborted) return
        if (data.revision !== review.revision) {
          // Accepting a fresh detail starts another comparison. Bound this to one refresh per attempt.
          if (!refreshed.current) {
            refreshed.current = true
            const latest = await api.getSession(session_id, signal)
            if (signal.aborted) return
            if (latest.review.revision >= review.revision && latest.review.independent_locked &&
              latest.thesis_id.toLowerCase() === detail.thesis_id.toLowerCase()) {
              accept(latest)
              return
            }
          }
          setResult({ detail, error: 'Phiên bản đối chiếu không khớp với hồ sơ.' })
          return
        }
        const answered = answeredTurnIndices(detail.turns)
        if (!matches(data.independent, independent) ||
          (detail.ai_pre_hitl && !matches(data.ai_pre_hitl, detail.ai_pre_hitl)) ||
          (review.final_post_hitl ? !matches(data.final_post_hitl ?? undefined, review.final_post_hitl) ||
            review.final_post_hitl.override_reason !== data.final_post_hitl?.override_reason : !!data.final_post_hitl) ||
          dimensions.some(code => data.ai_pre_hitl.dimensions[code].evidence_turns.some(i => !answered.has(i)))) {
          setResult({ detail, error: 'Điểm hoặc minh chứng không khớp với hồ sơ.' })
          return
        }
        refreshed.current = false
        setResult({ detail, data })
      } catch (error) {
        if (!signal.aborted) setResult({ detail, error: error instanceof ApiError &&
          error.error.code === 'AI_ASSESSMENT_UNAVAILABLE'
          ? 'Đánh giá AI chưa sẵn sàng.' : 'Không thể tải dữ liệu đối chiếu.' })
      }
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, detail, accept, attempt])

  const current = result?.detail === detail ? result : null
  const snapshot = current && 'data' in current ? current.data : null
  const loading = detail.review.independent_locked && !current
  return <>
    {loading && <p role="status">Đang tải dữ liệu đối chiếu…</p>}
    {current && 'error' in current && <div className={styles.ai}>
      <p role="status">{current.error}</p>
      <Button type="button" disabled={decision.phase !== 'ready'} onClick={() => {
        refreshed.current = false
        setResult(null)
        setAttempt(n => n + 1)
      }}>Tải lại đối chiếu</Button>
    </div>}
    {snapshot && <AIAssessment visible assessment={snapshot.ai_pre_hitl} inspect={inspect} />}
    {snapshot && detail.review.review_status === 'APPROVED' &&
      <ClosedComparison snapshot={snapshot} inspect={inspect} />}
    <HttpFeedback detail={detail} snapshot={snapshot} inspect={inspect} decision={decision} busy={busy || loading} />
  </>
}

function ClosedComparison({ snapshot, inspect }: { snapshot: Comparison; inspect: (index: number) => void }) {
  const { independent, ai_pre_hitl: ai } = snapshot
  return <section className={styles.independent} aria-label="Đối chiếu điểm">
      <h2>Đối chiếu điểm độc lập và AI</h2>
      <div className={styles.comparison}>
        {dimensions.map(code => {
          const own = independent.dimensions[code], model = ai.dimensions[code]
          const same = own.score === model.score
          return <div key={code}>
            <div className={styles.compareLine}>
              <strong>{code}</strong>
              <span>Độc lập <b>{own.score}</b></span>
              <span>AI <b>{model.score}</b></span>
              <span className={same ? undefined : styles.diffTag}>{same ? 'Giống nhau' : 'Khác nhau'}</span>
            </div>
            <details>
              <summary>Nhận xét và minh chứng {code}</summary>
              {[own, model].map((row, i) => <p className="whitespace-pre-wrap" key={i}>
                <strong>{i ? 'AI' : 'Độc lập'} · </strong>{row.rationale}
                {row.evidence_turns.map(index => <button type="button" key={index}
                  className="editorial-link ml-2" onClick={() => inspect(index)}>Xem lượt {index}</button>)}
              </p>)}
            </details>
          </div>
        })}
      </div>
    </section>
}

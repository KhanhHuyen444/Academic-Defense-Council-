import { useEffect, useReducer } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Card } from '@/components/ui/card'
import { useRole } from '@/context/RoleContext'
import { interactiveDemoNotice, isInteractiveDemo, reviewCatalogue } from '@/features/review/review.demo'
import { reviewStorage } from '@/features/review/review.storage'
import type { ReviewSession, StudentReviewResult } from '@/features/review/review.types'
import { displayText, formatDate } from '@/features/review/components/ReviewFolderList'
import { AIAssessment } from '@/features/review/components/AIAssessment'
import { FinalAssessment } from '@/features/review/components/FinalAssessment'
import styles from '@/features/review/review.module.css'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import { StudentResultPage } from './StudentResultPage'

const fixtures = reviewCatalogue().sort((a, b) => b.ended_at.localeCompare(a.ended_at))
const fixtureIds = new Set(fixtures.map(session => session.session_id.toLowerCase()))
const catalogue = reviewStorage(undefined, fixtures)
const labels = { PENDING: 'CHỜ GIẢNG VIÊN DUYỆT', NEEDS_REVIEW: 'CẦN XEM LẠI', APPROVED: 'ĐÃ DUYỆT' }
const SAFE_SESSION_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i

function parseSourceSessionId(params: URLSearchParams): string | null {
  const values = params.getAll('from')
  if (values.length !== 1) return null
  const candidate = values[0].trim()
  if (!SAFE_SESSION_ID_RE.test(candidate)) return null
  if (fixtureIds.has(candidate.toLowerCase())) return null
  return candidate
}

function practiceResultPath(sourceSessionId: string | null): string {
  return sourceSessionId ? '/result?sessionId=' + encodeURIComponent(sourceSessionId) : '/result'
}

function ResultSheet({ result, lecturer }: { result: StudentReviewResult; lecturer: boolean }) {
  const { published, review_status: status } = result
  const isDemo = isInteractiveDemo(result.session_id)
  return <article aria-labelledby="result-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs font-semibold tracking-wider text-burgundy">
        {isDemo ? 'PHIẾU KẾT QUẢ · Thực hành duyệt' : 'PHIẾU KẾT QUẢ · DEMO'}
      </p>
      <span role="status" className={styles.status} data-status={status}>{labels[status]}</span>
    </div>
    {isDemo && <p className={styles.demoNotice}>{interactiveDemoNotice}</p>}
    <h2 id="result-title" className="mt-5 text-2xl leading-snug font-bold tracking-tight sm:text-3xl">
      {displayText(result.thesis_title)}
    </h2>
    <dl className="mt-6 flex flex-wrap gap-x-12 gap-y-4 border-y py-5 text-[15px] [&_dt]:mb-1 [&_dt]:text-sm [&_dt]:text-muted-foreground">
      <div><dt>Sinh viên</dt><dd>{displayText(result.student_name) || 'Chưa có dữ liệu'}</dd></div>
      <div><dt>Thời gian phản biện</dt><dd><time className="editorial-numeric" dateTime={result.started_at}>{formatDate(result.started_at)}</time></dd></div>
      <div><dt>Số lượt phản biện</dt><dd className="editorial-numeric">{result.turn_count}</dd></div>
    </dl>
    {status !== 'APPROVED' && <p className="mt-6 max-w-prose rounded-sm border-l-2 border-status-warning bg-status-warning-soft px-4 py-3 text-[15px] leading-7 text-foreground">
      {status === 'NEEDS_REVIEW' ? 'Phiên phản biện đang được giảng viên yêu cầu xem lại.'
        : 'Kết quả hiện tại là đánh giá sơ bộ của AI. Giảng viên đang xem xét và sẽ xác nhận kết quả chính thức.'}
    </p>}
    {(status !== 'NEEDS_REVIEW' || result.ai_pre_hitl) &&
      <AIAssessment visible={!lecturer || result.ai_visible} assessment={result.ai_pre_hitl} isDemo={isDemo} />}
    {published && <>
      <section className={styles.feedback}>
        <h2>Nhận xét của giảng viên</h2>
        <p className={styles.official}>{published.assessment.overall_feedback.trim() || 'Chưa có dữ liệu'}</p>
      </section>
      <FinalAssessment published={published} showComment={false} isDemo={isDemo} />
    </>}
  </article>
}

export function ReviewResultPage({ store = catalogue }: { store?: ReturnType<typeof reviewStorage> }) {
  const { role } = useRole()
  const [params] = useSearchParams()
  const sourceSessionId = role === 'STUDENT' ? parseSourceSessionId(params) : null
  const [, refresh] = useReducer(n => n + 1, 0)
  useEffect(() => store.subscribe(refresh), [store])
  const sessions = store.list().sort((a, b) => b.ended_at.localeCompare(a.ended_at))
  let result: StudentReviewResult | null = null
  let message = sessions.length ? 'Không tìm thấy phiên phản biện.' : 'Chưa có phiên phản biện.'
  try {
    result = store.result(params, role)
  } catch (error) {
    message = error instanceof Error && error.message === 'Không thể đọc bộ nhớ trình duyệt.'
      ? 'Không thể đọc bộ nhớ trình duyệt. Vui lòng kiểm tra quyền lưu trữ.'
      : 'Dữ liệu phiên đã lưu không hợp lệ. Vui lòng kiểm tra lại hồ sơ.'
  }
  return <div className="relative isolate mx-auto min-w-0 max-w-5xl [overflow-wrap:anywhere]">
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[36rem] overflow-hidden">
      <HeroAmbientMesh />
    </div>
    <header className="mb-7 flex flex-wrap items-end justify-between gap-5">
      <div>
        <p className="flex items-center gap-3 text-[11px] font-bold tracking-[0.15em] text-primary">
          <span className="h-px w-8 bg-primary" />HỘI ĐỒNG PHẢN BIỆN<span className="h-px w-8 bg-primary" />
        </p>
        <h1 className="mt-2 text-[28px] leading-snug font-bold tracking-tight sm:text-[32px]">Kết quả phản biện</h1>
        <p className="mt-2 text-[15px] leading-6 text-muted-foreground">Theo dõi đánh giá và kết quả phiên phản biện của bạn.</p>
      </div>
      {sessions.length > 0 && <ReviewPicker sessions={sessions} value={result?.session_id ?? ''} sourceSessionId={sourceSessionId} />}
    </header>
    {role === 'STUDENT' && store === catalogue && (
      <Link to={practiceResultPath(sourceSessionId)} className="editorial-link mb-5 text-sm font-semibold text-primary">Về phiên luyện tập</Link>
    )}
    <Card className="border-t-2 border-t-primary p-5 sm:p-10">
      {result ? <ResultSheet result={result} lecturer={role === 'LECTURER'} /> : (
        <p role="alert" className="rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-4 py-3 text-sm font-medium text-status-danger">
          {message}
        </p>
      )}
    </Card>
  </div>
}

function ReviewPicker({ sessions, value, sourceSessionId }: {
  sessions: Pick<ReviewSession, 'session_id' | 'student' | 'ended_at'>[]
  value: string
  sourceSessionId?: string | null
}) {
  const [, setParams] = useSearchParams()
  return <label className="grid w-full min-w-0 gap-2 text-sm font-medium sm:w-72">
    Hồ sơ mẫu của hội đồng
    <select className="min-h-11 w-full min-w-0 rounded-sm border bg-card px-3 shadow-surface focus-visible:outline-2 focus-visible:outline-primary"
      value={value} onChange={e => {
        const next: Record<string, string> = { sessionId: e.target.value }
        if (sourceSessionId) next.from = sourceSessionId
        setParams(next)
      }}>
      {!value && <option value="" disabled>Chọn hồ sơ mẫu</option>}
      {sessions.map(s => <option key={s.session_id} value={s.session_id}>
        {displayText(s.student.name)}{isInteractiveDemo(s.session_id) ? ' · Thực hành duyệt' : ''} · {new Date(s.ended_at).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
      </option>)}
    </select>
  </label>
}

export function ResultPage() {
  const { role } = useRole()
  const [params] = useSearchParams()
  const ids = params.getAll('sessionId')
  const id = ids[0]?.toLowerCase() ?? null
  const examples = params.getAll('example')
  const rubricExample = examples.length === 1 && examples[0] === 'rubric' && id === null && role === 'STUDENT'
  if (ids.length > 1 || id === '' || (examples.length > 0 && !rubricExample)) {
    return (
      <p role="alert" className="mx-auto max-w-6xl rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-4 py-3 text-sm font-medium text-status-danger">
        Liên kết kết quả không hợp lệ. <Link to="/result" className="underline">Về kết quả</Link>
      </p>
    )
  }

  // Only known review fixtures use the local HITL workflow. Other student IDs stay in the practice store.
  if (role === 'LECTURER' || (id !== null && fixtureIds.has(id.toLowerCase()))) {
    return <ReviewResultPage />
  }
  const sourceSessionId = rubricExample
    ? parseSourceSessionId(params)
    : (id && SAFE_SESSION_ID_RE.test(id) && !fixtureIds.has(id.toLowerCase()) ? id : null)
  return (
    <StudentResultPage
      id={id}
      example={rubricExample}
      backLink={rubricExample ? (
        <Link to={practiceResultPath(sourceSessionId)} className="editorial-link text-sm font-semibold text-primary">
          Về phiên luyện tập
        </Link>
      ) : undefined}
      headerAside={<ReviewPicker sessions={fixtures} value="" sourceSessionId={sourceSessionId} />}
    />
  )
}

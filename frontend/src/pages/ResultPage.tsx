import { useEffect, useReducer } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Card } from '@/components/ui/card'
import { useRole } from '@/context/RoleContext'
import { interactiveDemoNotice, isInteractiveDemo, reviewCatalogue } from '@/features/review/review.demo'
import { reviewStorage } from '@/features/review/review.storage'
import type { StudentReviewResult } from '@/features/review/review.types'
import { displayText, formatDate } from '@/features/review/components/ReviewFolderList'
import { AIAssessment } from '@/features/review/components/AIAssessment'
import { FinalAssessment } from '@/features/review/components/FinalAssessment'
import styles from '@/features/review/review.module.css'

const catalogue = reviewStorage(undefined, reviewCatalogue())
const labels = { PENDING: 'CHỜ GIẢNG VIÊN DUYỆT', NEEDS_REVIEW: 'CẦN XEM LẠI', APPROVED: 'ĐÃ DUYỆT' }

function ResultSheet({ result, lecturer }: { result: StudentReviewResult; lecturer: boolean }) {
  const { published, review_status: status } = result
  const isDemo = isInteractiveDemo(result.session_id)
  return <article aria-labelledby="result-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs font-semibold tracking-wider text-burgundy">
        {isDemo ? 'PHIẾU KẾT QUẢ · DEMO HITL' : 'PHIẾU KẾT QUẢ · DEMO'}
      </p>
      <span role="status" className={styles.status} data-status={status}>{labels[status]}</span>
    </div>
    {isDemo && <p className={styles.demoNotice}>{interactiveDemoNotice}</p>}
    <h2 id="result-title" className="mt-5 text-2xl leading-snug font-bold tracking-tight sm:text-3xl">
      {displayText(result.thesis_title)}
    </h2>
    <dl className="mt-6 flex flex-wrap gap-x-12 gap-y-4 border-y py-5 text-[15px] [&_dt]:mb-1 [&_dt]:text-sm [&_dt]:text-muted-foreground">
      <div><dt>Sinh viên</dt><dd>{displayText(result.student_name) || 'Chưa có dữ liệu'}</dd></div>
      <div><dt>Thời gian phản biện</dt><dd><time dateTime={result.started_at}>{formatDate(result.started_at)}</time></dd></div>
      <div><dt>Số lượt phản biện</dt><dd>{result.turn_count}</dd></div>
    </dl>
    {status !== 'APPROVED' && <p className="mt-6 max-w-prose border-l-2 border-primary pl-4 text-[15px] leading-7">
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

export function ResultPage({ store = catalogue }: { store?: ReturnType<typeof reviewStorage> }) {
  const { role } = useRole()
  const [params, setParams] = useSearchParams()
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
  return <div className="mx-auto min-w-0 max-w-5xl [overflow-wrap:anywhere]">
    <header className="mb-7 flex flex-wrap items-end justify-between gap-5">
      <div>
        <p className="text-[11px] font-bold tracking-[0.15em] text-primary">HỘI ĐỒNG PHẢN BIỆN</p>
        <h1 className="mt-2 text-[28px] leading-snug font-bold tracking-tight sm:text-[32px]">Kết quả phản biện</h1>
        <p className="mt-2 text-[15px] leading-6 text-muted-foreground">Theo dõi đánh giá và kết quả phiên phản biện của bạn.</p>
      </div>
      {sessions.length > 0 && <label className="grid w-full min-w-0 gap-2 text-sm font-medium sm:w-72">
        Phiên phản biện
        <select className="min-h-11 w-full min-w-0 rounded-sm border bg-card px-3 focus-visible:outline-2 focus-visible:outline-primary"
          value={result?.session_id ?? ''} onChange={e => setParams({ sessionId: e.target.value })}>
          {!result && <option value="" disabled>Chọn phiên</option>}
          {sessions.map(s => <option key={s.session_id} value={s.session_id}>
            {displayText(s.student.name)}{isInteractiveDemo(s.session_id) ? ' · DEMO HITL' : ''} · {new Date(s.ended_at).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
          </option>)}
        </select>
      </label>}
    </header>
    <Card className="border-t-2 border-t-primary p-5 sm:p-10">
      {result ? <ResultSheet result={result} lecturer={role === 'LECTURER'} /> : <p role="alert">{message}</p>}
    </Card>
  </div>
}

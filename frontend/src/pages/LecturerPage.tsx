import { useLayoutEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { useRole } from '@/context/RoleContext'
import { isHttpApiMode } from '@/services/api'
import { uuid } from '@/services/reviewApi.validation'
import { useLecturerList } from '@/features/review/useLecturerList'
import { useLecturerSession } from '@/features/review/useLecturerSession'
import { SessionTranscript } from '@/features/review/components/SessionTranscript'
import { HttpIndependentAssessment } from '@/features/review/components/IndependentAssessment'
import { ReviewFolderList, StatusLabel, formatDate } from '@/features/review/components/ReviewFolderList'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import { LecturerHeader } from './LecturerHeader'

// In MOCK the desk must be ready as soon as the role switches. Vite fixes the mode at startup.
const MockLecturerDesk = isHttpApiMode() ? null : (await import('./MockLecturerDesk')).default

export function LecturerPage() {
  const { role } = useRole()
  if (role !== 'LECTURER') return (
    <section className="mx-auto max-w-3xl">
      <Card className="border-t-2 border-t-primary p-6 sm:p-8">
        <h1 className="text-2xl font-semibold">Không gian giảng viên</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">
          Hãy chọn vai trò Giảng viên trên thanh điều hướng để mở hồ sơ đánh giá.
        </p>
      </Card>
    </section>
  )
  if (MockLecturerDesk) return <MockLecturerDesk />
  return <HttpDesk />
}

function HttpDesk() {
  const [params] = useSearchParams()
  const ids = params.getAll('sessionId')
  if (ids.length) return (
    <section className="mx-auto max-w-5xl [overflow-wrap:anywhere]">
      <Link className="editorial-link items-center gap-2 py-2 text-sm font-medium text-primary" to="/lecturer" replace>
        <ArrowLeft size={16} aria-hidden /> Quay lại danh sách
      </Link>
      {ids.length === 1 && uuid(ids[0])
        ? <HttpSession key={ids[0]} sessionId={ids[0]} />
        : <p className="mt-5" role="alert">Liên kết hồ sơ không hợp lệ.</p>}
    </section>
  )
  return <HttpList />
}

function HttpSession({ sessionId }: { sessionId: string }) {
  const { state, refresh, api, accept } = useLecturerSession(sessionId)
  const detail = state.phase === 'ready' ? state.detail : null
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (state.phase !== 'loading') return
    window.scrollTo({ top: 0, behavior: 'instant' })
    heading.current?.focus({ preventScroll: true })
  }, [sessionId, state.phase])

  return (
    <Card aria-busy={state.phase === 'loading'} className="mt-5 border-t-2 border-t-primary p-5 shadow-elevated sm:p-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs font-semibold tracking-wider text-burgundy">BIÊN BẢN PHẢN BIỆN</p>
        {detail && <StatusLabel status={detail.review.review_status} />}
      </div>
      <h1 ref={heading} tabIndex={-1} className="mt-5 text-2xl leading-snug font-bold tracking-tight outline-none sm:text-3xl">
        {detail ? detail.thesis_title : 'Hồ sơ phản biện'}
      </h1>
      {state.phase === 'loading' && <p role="status">Đang tải biên bản…</p>}
      {state.phase === 'error' && <>
        <p role="alert">{state.message}</p>
        {state.retry && <Button className="mt-4" onClick={refresh}>Thử lại</Button>}
      </>}
      {detail && <>
        <dl className="mt-6 flex flex-wrap gap-x-12 gap-y-5 border-t pt-6 text-[15px] [&_dt]:mb-1 [&_dt]:text-sm [&_dt]:text-muted-foreground">
          <div><dt>Sinh viên</dt><dd>{detail.student.name}</dd></div>
          <div><dt>Thời gian phản biện</dt><dd><time className="editorial-numeric" dateTime={detail.started_at}>{formatDate(detail.started_at)}</time></dd></div>
          <div><dt>Số lượt phản biện</dt><dd className="editorial-numeric">{detail.turns.length}</dd></div>
        </dl>
        <SessionTranscript sessionId={detail.session_id} turns={detail.turns} />
        {api.mode === 'http' && <HttpIndependentAssessment api={api} detail={detail} accept={accept} />}
      </>}
    </Card>
  )
}

function HttpList() {
  const { state, refresh } = useLecturerList()
  const loading = state.phase === 'loading'
  return (
    <div className="relative isolate min-w-0 [overflow-wrap:anywhere]">
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[36rem] overflow-hidden">
        <HeroAmbientMesh />
      </div>
      <LecturerHeader />
      {state.phase === 'ready' && state.rows.length > 0
        ? <ReviewFolderList rows={state.rows} />
        : <Card aria-busy={loading} className="mt-3 min-h-48 border-t-2 border-t-primary p-6 sm:p-8">
            {loading && <p role="status">Đang tải danh sách hồ sơ…</p>}
            {state.phase === 'error' && <p role="alert">{state.message}</p>}
            {state.phase === 'ready' && <p role="status">Chưa có hồ sơ phản biện.</p>}
            {!loading && (state.phase !== 'error' || state.retry) &&
              <Button className="mt-4" onClick={refresh}>{state.phase === 'error' ? 'Thử lại' : 'Tải lại'}</Button>}
          </Card>}
    </div>
  )
}

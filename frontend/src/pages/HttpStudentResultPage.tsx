import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { useRole } from '@/context/RoleContext'
import { ApiError, createApi, type Transcript } from '@/services/api'
import { createReviewApi, ReviewError, type PublishedResult } from '@/services/reviewApi'
import { answeredTurnIndices, result as validateResult, transcript, uuid } from '@/services/reviewApi.validation'
import { SessionTranscript } from '@/features/review/components/SessionTranscript'
import { FinalAssessment } from '@/features/review/components/FinalAssessment'
import { formatDate } from '@/features/review/components/ReviewFolderList'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'

type Failure = { message: string; retry: boolean }
function failure(error: unknown): Failure {
  if (error instanceof ApiError) {
    if (error.status === 401) return { message: 'Vui lòng đăng nhập lại.', retry: false }
    if (error.status === 403) return { message: 'Bạn không có quyền xem phiên này.', retry: false }
    if (error.status === 404) return { message: 'Không tìm thấy phiên phản biện.', retry: false }
    if (error instanceof ReviewError && error.kind === 'timeout')
      return { message: 'Đã hết thời gian chờ tải kết quả.', retry: true }
    if (error.status === 503) return { message: 'Không thể kết nối với dịch vụ. Vui lòng thử lại.', retry: true }
  }
  return { message: 'Dữ liệu không hợp lệ hoặc không khớp với phiên đã chọn.', retry: true }
}

function Notice({ issue, retry }: { issue: Failure; retry: () => void }) {
  return <div className="my-4">
    <p role="alert" className="mb-3 text-status-danger">{issue.message}</p>
    {issue.retry && <Button onClick={retry}>Thử lại</Button>}
  </div>
}

function Publication({ session, inspect }: { session: Transcript; inspect: (index: number) => void }) {
  const { role } = useRole()
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<PublishedResult | Failure | 'waiting' | 'loading'>('loading')
  useEffect(() => {
    const api = createReviewApi(role)
    if (role !== 'STUDENT' || api.mode !== 'http') return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const result = await api.getResult(session.session_id, signal)
        if (signal.aborted) return
        // Validate published evidence_turns against actual answered turns in the transcript.
        const answered = answeredTurnIndices(session.turns)
        if (result.turn_count !== session.turns.length ||
          !validateResult(result, session.session_id, answered) ||
          Date.parse(result.started_at) !== Date.parse(session.started_at) ||
          Date.parse(result.ended_at) !== Date.parse(session.ended_at ?? '')) {
          setState(failure(null))
          return
        }
        setState(result)
      } catch (error) {
        if (!signal.aborted) setState(error instanceof ReviewError && error.kind === 'backend' &&
          error.error.code === 'RESULT_NOT_PUBLISHED' ? 'waiting' : failure(error))
      }
    }, 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [role, session, attempt])

  function refresh() {
    setState('loading')
    setAttempt(n => n + 1)
  }
  if (state === 'loading') return <p role="status">Đang tải kết quả…</p>
  if (state === 'waiting') return <div className="flex flex-wrap items-center justify-between gap-4">
    <p role="status" className="font-semibold text-burgundy">Chờ giảng viên đánh giá</p>
    <Button onClick={refresh}>Làm mới kết quả</Button>
  </div>
  if ('message' in state) return <Notice issue={state} retry={refresh} />
  return <>
    <h2 className="text-2xl font-bold tracking-tight">{state.thesis_title}</h2>
    <p className="mt-3">Sinh viên · {state.student_name}</p>
    <FinalAssessment published={state.published} inspect={inspect} />
  </>
}

function StudentSession({ id }: { id: string }) {
  const { role } = useRole()
  const [state, setState] = useState<Transcript | Failure | null>(null)
  const [attempt, setAttempt] = useState(0)
  const paper = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (role !== 'STUDENT') return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const session = await createApi(role).getSession(id, signal)
        if (signal.aborted) return
        if (session.session_id.toLowerCase() !== id || !uuid(session.thesis_id) ||
          (session.status === 'COMPLETED' && (!session.ended_at || session.current_turn_id !== null ||
            !transcript(session.turns)))) {
          setState(failure(null))
          return
        }
        setState(session)
      } catch (error) {
        if (!signal.aborted) setState(failure(error))
      }
    }, 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [id, role, attempt])

  if (!state) return <p role="status">Đang tải biên bản…</p>
  if ('message' in state) return <Notice issue={state} retry={() => { setState(null); setAttempt(n => n + 1) }} />
  const session = state
  const defense = <Link className="editorial-link font-semibold text-primary" to={'/defense/' + id}>Xem lại phiên</Link>
  if (session.status !== 'COMPLETED') return <p>Phiên này chưa có kết quả. {defense}</p>

  function inspect(index: number) {
    const turn = session.turns.find(t => t.turn_index === index)
    if (!turn) return
    const button = paper.current?.querySelector<HTMLButtonElement>(
      `[data-turn-id="${turn.turn_id}"][data-turn-index="${index}"] h3 button`)
    if (!button) return
    if (button.getAttribute('aria-expanded') === 'false') button.click()
    button.focus({ preventScroll: true })
    button.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  return <div ref={paper}>
    <p className="editorial-numeric mb-4 text-sm text-muted-foreground">
      {formatDate(session.started_at)} · {session.turns.length} lượt phản biện
    </p>
    <Publication session={session} inspect={inspect} />
    <SessionTranscript sessionId={id} turns={session.turns} />
    {defense}
  </div>
}

export default function HttpStudentResultPage() {
  const { role } = useRole()
  const [params] = useSearchParams()
  const ids = params.getAll('sessionId')
  const id = ids.length === 1 && uuid(ids[0]) && !params.has('example') ? ids[0].toLowerCase() : null
  return <article className="relative isolate mx-auto min-w-0 max-w-5xl [overflow-wrap:anywhere]">
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 overflow-clip opacity-50">
      <HeroAmbientMesh />
    </div>
    <Link to={role === 'STUDENT' ? '/history' : '/lecturer'} className="editorial-link mb-4 text-sm text-primary">
      <ArrowLeft size={16} aria-hidden />{role === 'STUDENT' ? 'Xem lịch sử phiên' : 'Về danh sách hồ sơ'}
    </Link>
    <h1 className="mb-7 text-[28px] font-bold tracking-tight sm:text-[32px]">Kết quả phản biện</h1>
    <Card className="border-t-2 border-t-primary p-5 sm:p-10">
      {role !== 'STUDENT' ? <p role="alert">Hãy chọn vai trò Sinh viên để xem kết quả.</p>
        : id ? <StudentSession key={id} id={id} />
          : !ids.length && !params.has('example') ? <p>Hãy chọn một phiên đã hoàn thành trong lịch sử phiên.</p>
            : <p role="alert">Liên kết kết quả không hợp lệ.</p>}
    </Card>
  </article>
}

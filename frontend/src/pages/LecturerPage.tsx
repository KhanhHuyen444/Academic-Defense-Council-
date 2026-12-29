import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, RotateCcw } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { interactiveDemoNotice, isInteractiveDemo, reviewCatalogue } from '@/features/review/review.demo'
import { reviewStorage } from '@/features/review/review.storage'
import { SessionTranscript } from '@/features/review/components/SessionTranscript'
import { IndependentAssessment } from '@/features/review/components/IndependentAssessment'
import { LecturerFeedback } from '@/features/review/components/LecturerFeedback'
import { useRole } from '@/context/RoleContext'
import { Academy } from './HistoryMasthead'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import { ReviewFolderList, StatusLabel, displayText, formatDate } from '@/features/review/components/ReviewFolderList'
import styles from '@/features/review/review.module.css'

const store = reviewStorage(undefined, reviewCatalogue())

function ResetDemoControl({ sessionId, onReset }: { sessionId: string; onReset: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')

  function confirmReset() {
    if (!dialog.current?.open) return
    dialog.current.close()
    try {
      store.resetDemo(sessionId)
      setError('')
      onReset()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể đặt lại phiên demo.')
    }
  }

  return (
    <div className={styles.resetRow}>
      <div>
        <p>Muốn trình diễn lại từ đầu? Đặt lại chỉ ảnh hưởng đến phiên thực hành này.</p>
        {error && <p role="alert" className={styles.issue}>{error}</p>}
      </div>
      <Button className={styles.resetButton} onClick={() => dialog.current?.showModal()}>
        <RotateCcw size={14} aria-hidden /> Đặt lại phiên demo
      </Button>
      <dialog ref={dialog} className={styles.lockDialog} aria-labelledby="reset-demo-title" aria-describedby="reset-demo-desc">
        <h3 id="reset-demo-title">Đặt lại phiên thực hành?</h3>
        <p id="reset-demo-desc">
          Nội dung chấm điểm, nhận xét và kết quả xác nhận của phiên demo này sẽ được đặt lại. Các hồ sơ khác không bị ảnh hưởng.
        </p>
        <div className={styles.actions}>
          <Button className={styles.secondary} onClick={() => dialog.current?.close()}>Hủy</Button>
          <Button onClick={confirmReset}>Đặt lại phiên demo</Button>
        </div>
      </dialog>
    </div>
  )
}

function readDesk(params: URLSearchParams) {
  if (params.has('sessionId')) {
    try {
      const session = store.lecturer(params)
      return session ? { session } : { error: 'Không tìm thấy hồ sơ.' }
    } catch {
      return { error: 'Không thể đọc hồ sơ. Vui lòng kiểm tra bộ nhớ trình duyệt.' }
    }
  }
  const rows = store.list().map(row => {
    try {
      const session = row.error ? null : store.lecturer(new URLSearchParams({ sessionId: row.session_id }))
      return { ...row, count: session?.turns.length, started_at: session?.started_at }
    } catch {
      return { ...row, review_status: null, approved_at: null, error: 'Không thể đọc hồ sơ.' }
    }
  })
  return { rows }
}

export function LecturerPage() {
  const { role } = useRole()
  if (role !== 'LECTURER') return (
    <section className="mx-auto max-w-3xl">
      <Card className="border-t-2 border-t-primary p-6 sm:p-8">
        <h1 className="text-2xl font-semibold">Không gian giảng viên</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">
          Hãy chọn vai trò Giảng viên trên thanh điều hướng để mở hồ sơ đánh giá mẫu.
        </p>
      </Card>
    </section>
  )
  return <LecturerDesk />
}

function LecturerDesk() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const reduced = useReducedMotion()
  const [, refresh] = useReducer(n => n + 1, 0)
  const [resetEpoch, setResetEpoch] = useState(0)
  const [resetNotice, setResetNotice] = useState<{ sessionId: string; text: string } | null>(null)
  const prevRevision = useRef<{ id: string; revision: number } | null>(null)
  useEffect(() => store.subscribe(() => {
    const id = params.get('sessionId')
    if (id && isInteractiveDemo(id) && prevRevision.current?.id === id && prevRevision.current.revision > 0) {
      try {
        const next = store.lecturer(new URLSearchParams({ sessionId: id }))
        if (next && next.review.revision === 0) setResetEpoch(n => n + 1)
      } catch {
        // Ignore read errors here; render handles error state.
      }
    }
    refresh()
  }), [params])
  const { rows, session, error } = readDesk(params)
  const opened = useRef<{ id: string; scroll: number } | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const detail = params.has('sessionId')
  const isDemo = session ? isInteractiveDemo(session.session_id) : false

  useEffect(() => {
    prevRevision.current = session ? { id: session.session_id, revision: session.review.revision } : null
  }, [session])

  useLayoutEffect(() => {
    if (detail) {
      window.scrollTo({ top: 0, behavior: 'instant' })
      heading.current?.focus({ preventScroll: true })
    } else if (opened.current) {
      const { id, scroll } = opened.current
      const link = document.getElementById('folder-' + id)
      window.scrollTo({ top: scroll, behavior: 'instant' })
      if (link) link.focus({ preventScroll: true })
      else heading.current?.focus()
      opened.current = null
    }
  }, [detail, location.key])

  function handleReset() {
    if (!session) return
    setResetEpoch(n => n + 1)
    setResetNotice({ sessionId: session.session_id, text: 'Đã đặt lại phiên demo. Bạn có thể thực hành lại từ đầu.' })
    window.scrollTo({ top: 0, behavior: reduced ? 'instant' : 'smooth' })
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
  }

  return (
    <div className="relative isolate min-w-0 [overflow-wrap:anywhere]">
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[36rem] overflow-hidden">
        <HeroAmbientMesh />
      </div>
      <div hidden={detail}>
        <header className="relative isolate pb-3 sm:pb-4">
          <div className="relative z-10 sm:max-w-[62%]">
            <p className="flex items-center gap-3 text-[11px] font-bold tracking-[0.15em] text-primary">
              <span className="h-px w-8 bg-primary" />HỘI ĐỒNG PHẢN BIỆN<span className="h-px w-8 bg-primary" />
            </p>
            <h1 ref={!detail ? heading : undefined} tabIndex={-1} className="mt-1.5 text-[26px] leading-snug font-bold tracking-tight text-balance outline-none sm:text-[32px]">
              Không gian giảng viên
            </h1>
            <p className="mt-1.5 max-w-[58ch] text-[15px] leading-6 text-muted-foreground">
              Duyệt biên bản phản biện và xác nhận kết quả đánh giá của sinh viên.
            </p>
          </div>
          <Academy className="pointer-events-none hidden sm:block absolute bottom-0 right-0 w-[44%] max-w-[440px] text-burgundy opacity-70 [mask-image:linear-gradient(to_right,transparent,black_22%,black_84%,transparent)] dark:opacity-55" />
        </header>
        <ReviewFolderList rows={rows ?? []} onOpen={id => { opened.current = { id, scroll: window.scrollY } }} />
      </div>
      {detail && (
        <motion.section key={location.key}
          initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduced ? 0 : 0.22, ease: EDITORIAL_EASE }}
          className="mx-auto max-w-5xl">
          <Link className="editorial-link items-center gap-2 py-2 text-sm font-medium text-primary"
            to="/lecturer" replace onClick={event => {
              if (location.state?.fromDesk && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
                event.preventDefault()
                navigate(-1)
              }
            }}>
            <ArrowLeft size={16} aria-hidden /> Quay lại danh sách
          </Link>
          <Card className="mt-5 border-t-2 border-t-primary p-5 shadow-elevated sm:p-10">
            {session && <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-semibold tracking-wider text-burgundy">
                {isDemo ? 'BIÊN BẢN PHẢN BIỆN · Thực hành duyệt' : 'BIÊN BẢN PHẢN BIỆN · DEMO'}
              </p>
              <StatusLabel status={session.review.review_status} />
            </div>}
            {isDemo && <p className={styles.demoNotice}>{interactiveDemoNotice}</p>}
            {isDemo && resetNotice && resetNotice.sessionId === session?.session_id && session?.review.revision === 0 && (
              <p role="status" className={styles.successBanner}>{resetNotice.text}</p>
            )}
            <h1 ref={heading} tabIndex={-1} className="mt-5 text-2xl leading-snug font-bold tracking-tight outline-none sm:text-3xl">
              {session ? displayText(session.thesis_title) : error}
            </h1>
            {session && <dl className="mt-6 flex flex-wrap gap-x-12 gap-y-5 border-t pt-6 text-[15px] [&_dt]:mb-1 [&_dt]:text-sm [&_dt]:text-muted-foreground">
              <div><dt>Sinh viên</dt><dd>{displayText(session.student.name)}</dd></div>
              <div><dt>Thời gian phản biện</dt><dd><time className="editorial-numeric" dateTime={session.started_at}>{formatDate(session.started_at)}</time></dd></div>
              <div><dt>Số lượt phản biện</dt><dd className="editorial-numeric">{session.turns.length}</dd></div>
            </dl>}
            {session && <SessionTranscript key={session.session_id} turns={session.turns} />}
            {session && (
              <>
                <IndependentAssessment
                  key={'assessment-' + session.session_id + '-' + resetEpoch}
                  session={session}
                  store={store}
                  isDemo={isDemo}
                />
                <LecturerFeedback
                  key={'feedback-' + session.session_id + '-' + resetEpoch}
                  session={session}
                  store={store}
                  isDemo={isDemo}
                  postApproveAction={
                    <>
                      <p className="text-sm text-muted-foreground">
                        Chuyển vai trò sang <strong>Sinh viên</strong> trên thanh điều hướng, rồi mở <strong>Kết quả</strong> để kiểm tra góc nhìn người học.
                      </p>
                      <Link
                        className="editorial-link inline-flex items-center gap-2 py-1 text-sm font-semibold text-primary"
                        to={'/result?sessionId=' + session.session_id}>
                        Xem kết quả sinh viên <ArrowRight size={16} aria-hidden />
                      </Link>
                    </>
                  }
                />
                {isDemo && <ResetDemoControl sessionId={session.session_id} onReset={handleReset} />}
              </>
            )}
          </Card>
        </motion.section>
      )}
    </div>
  )
}

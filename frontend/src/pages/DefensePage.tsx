import { thesisTitle } from './upload/thesisTitle'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import './DefensePage.css'
import { HeroFadeUp } from '@/components/motion/EditorialMotion'
import { Dialog } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { Clock3, Headphones, Send, Square, ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { VoiceBar } from '@/components/voice/VoiceBar'
import { isHttpApiMode } from '@/services/api'
import { COUNCIL_EXPERT_BY_ROLE } from '@/config/councilExperts'
import { Council } from './defense/Council'
import { History } from './defense/Turns'
import { useRole } from '@/context/RoleContext'
import { cn } from '@/lib/utils'
import { useDefense } from './useDefense'

const labels = {
  ACTIVE: 'Đang diễn ra',
  COMPLETED: 'Đã kết thúc',
  FAILED_SYSTEM: 'Đã dừng do lỗi hệ thống',
} as const

const statusTone = {
  ACTIVE: 'bg-status-info-soft text-status-info',
  COMPLETED: 'bg-status-success-soft text-status-success',
  FAILED_SYSTEM: 'bg-status-danger-soft text-status-danger',
} as const

const date = (s: string) => new Date(s).toLocaleString('vi-VN')
const outline = 'border border-border-strong bg-card text-foreground enabled:hover:bg-muted'
const home = (
  <Link to="/" className="editorial-link text-sm font-medium text-muted-foreground hover:text-primary">
    <ArrowLeft size={15} aria-hidden="true" />
    Về trang tải tài liệu
  </Link>
)

function Duration({ start, end }: { start: string; end: string | null }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (end) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [end])
  const seconds = Math.max(0, Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000))
  return (
    <span className="editorial-numeric inline-flex items-center gap-1" title={'Bắt đầu ' + date(start)}>
      <Clock3 size={14} aria-hidden="true" />
      <span className="sr-only">Thời lượng phiên</span>
      {[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(n => String(n).padStart(2, '0'))
        .join(':')}
    </span>
  )
}

function Session({ id }: { id: string }) {
  const { session, pending, active, busy, error, draft, previous, voice, write, valid, edit, recovery, retry } = useDefense(id)
  const dialog = useRef<HTMLDialogElement>(null)
  const [handsFree, setHandsFree] = useState(false)
  const [interruptSignal, setInterruptSignal] = useState(0)
  const disabled = !active || !pending
  const turns = [...(session?.turns ?? [])].sort((a, b) => a.turn_index - b.turn_index)
  const answeredCount = turns.filter(t => t.student_answer !== undefined).length
  const title = thesisTitle(session?.thesis_id) || 'Phiên phản biện'
  const count = [...draft.text].length
  const effectiveHandsFree = handsFree && session?.status === 'ACTIVE' && !recovery

  return (
    <div className="defense-room relative isolate mx-auto w-full max-w-6xl [overflow-wrap:anywhere]">
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-64 overflow-hidden opacity-50 [mask-image:radial-gradient(ellipse_at_38%_45%,black_10%,transparent_72%)]">
        <HeroAmbientMesh />
      </div>

      <HeroFadeUp>
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border py-2.5 lg:flex-nowrap lg:py-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 lg:flex-nowrap">
            <h1 title={title} className="min-w-0 line-clamp-1 text-base font-bold tracking-tight sm:text-xl">
              {title}
            </h1>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground sm:text-xs">
              {session ? (
                <span className={cn('rounded-sm px-2 py-0.5 font-semibold', statusTone[session.status])}>
                  {isHttpApiMode() ? labels[session.status] : `DEMO · ${labels[session.status]}`}
                </span>
              ) : (
                !isHttpApiMode() && <span className="font-semibold text-burgundy">DEMO</span>
              )}
              {session && <Duration start={session.started_at} end={session.ended_at} />}
              <span className="editorial-numeric">Đã trả lời {answeredCount} câu</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {session?.status === 'COMPLETED' && (
              <Link
                className="editorial-link text-sm font-semibold text-primary"
                to={'/result?sessionId=' + session.session_id}
              >
                Xem kết quả
              </Link>
            )}
            {session?.status === 'ACTIVE' && (
              <>
                <button
                  type="button"
                  aria-pressed={handsFree}
                  disabled={recovery}
                  onClick={() => setHandsFree(prev => !prev)}
                  title={
                    handsFree
                      ? 'Tắt vấn đáp tự động'
                      : 'Vấn đáp tự động: hội đồng tự đọc câu hỏi (vi-VN), tự mở micro và tự gửi sau 2 giây im lặng'
                  }
                  className={cn(
                    'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-xs font-semibold transition-colors sm:px-3',
                    handsFree
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border-strong bg-transparent text-muted-foreground hover:bg-card hover:text-foreground',
                  )}
                >
                  <Headphones size={15} strokeWidth={handsFree ? 2 : 1.8} aria-hidden="true" />
                  <span>Vấn đáp tự động</span>
                </button>
                <Button
                  className="shrink-0 border border-border-strong bg-transparent px-2.5 text-foreground shadow-none enabled:hover:bg-card sm:px-4"
                  disabled={!active}
                  onClick={() => dialog.current?.showModal()}
                >
                  <Square size={14} />
                  <span>
                    Kết thúc<span className="sr-only sm:not-sr-only"> phiên phản biện</span>
                  </span>
                </Button>
              </>
            )}
          </div>
        </header>
      </HeroFadeUp>

      {session && turns.length > 0 && (
        <div
          aria-label="Tiến trình các lượt phản biện"
          className="flex items-center gap-3 border-b border-border py-2"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {turns.map(turn => {
              const expert = COUNCIL_EXPERT_BY_ROLE[turn.agent_role]
              const isCurrent = pending?.turn_id === turn.turn_id
              const isAnswered = turn.student_answer !== undefined
              const accent = `var(${expert.accentVar})`
              const soft = `var(${expert.softVar})`
              return (
                <span
                  key={turn.turn_id}
                  title={`Câu ${turn.turn_index} · ${expert.roleLabel}`}
                  style={
                    isAnswered
                      ? { backgroundColor: accent }
                      : isCurrent
                        ? { backgroundColor: soft, border: `1px solid ${accent}` }
                        : { backgroundColor: accent, opacity: 0.3 }
                  }
                  className={cn(
                    'block flex-1 rounded-[1px] transition-opacity',
                    isCurrent ? 'h-2' : 'h-1.5',
                  )}
                />
              )
            })}
          </div>
          <span className="editorial-numeric shrink-0 text-[11px] font-medium text-muted-foreground">
            {answeredCount}/{turns.length} lượt
          </span>
        </div>
      )}

      {!session && !error && <p role="status" className="py-4 text-sm text-muted-foreground">Đang tải phiên…</p>}

      {session && (
        <HeroFadeUp delay={0.1} className="min-h-0 flex-1">
          <section className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2 md:grid-cols-[minmax(14rem,25%)_minmax(0,1fr)] md:grid-rows-1 md:gap-6 lg:gap-8">
            <aside className="min-h-0 md:overflow-y-auto md:border-r md:border-border md:pr-5">
              <h2 className="hidden pb-3 pt-4 text-xs font-semibold tracking-[0.12em] uppercase text-muted-foreground md:block">
                Hội đồng phản biện
              </h2>
              <Council role={pending?.agent_role} />
            </aside>

            <div className="flex min-h-0 min-w-0 flex-col">
              <History turns={turns} current={pending?.turn_id} />

              <div className="answer-composer rounded-sm border border-border-strong border-t-2 border-t-primary bg-card/80 px-3 py-2 focus-within:border-primary sm:px-5 sm:py-3">
                {error && (
                  <p role="alert" className="mb-2 rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-3 py-2 text-sm font-medium text-status-danger">
                    {error}
                  </p>
                )}
                {previous && (
                  <details className="mb-2 text-xs text-muted-foreground">
                    <summary className="cursor-pointer font-medium">Bản nháp lượt trước</summary>
                    <p className="mt-1 whitespace-pre-wrap">{previous}</p>
                  </details>
                )}
                {recovery && !busy && (
                  <Button className={outline} onClick={() => void retry()}>Kiểm tra lại trạng thái</Button>
                )}
                <div className="flex items-baseline justify-between gap-1">
                  <label htmlFor="answer" className="text-xs font-semibold text-muted-foreground">
                    Câu trả lời
                  </label>
                  <span id="limit" className="editorial-numeric ml-auto text-xs text-muted-foreground">
                    {count} / 10.000
                  </span>
                </div>
                <Textarea
                  id="answer"
                  rows={1}
                  value={draft.text}
                  disabled={disabled}
                  className="min-h-[150px] max-h-[max(150px,32dvh)] [field-sizing:content] resize-none border-0 bg-transparent px-0 leading-6 focus-visible:outline-none"
                  aria-describedby={pending ? 'current-question limit' : 'limit'}
                  aria-invalid={!!count && !valid}
                  onChange={e => {
                    setInterruptSignal(n => n + 1)
                    edit(e.target.value)
                  }}
                  placeholder={disabled ? '' : 'Trả lời…'}
                />
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-2 sm:gap-3 [&>button:first-of-type]:bg-primary/15 [&>button:first-of-type]:text-burgundy [&>button:first-of-type:hover]:bg-primary/25">
                  <VoiceBar
                    key={pending?.turn_id}
                    disabled={disabled}
                    latestAiText={pending?.raw_ai_question}
                    onTranscriptReady={voice}
                    handsFree={effectiveHandsFree}
                    autoRead={effectiveHandsFree}
                    autoReadTriggerKey={pending?.turn_id}
                    interruptSignal={interruptSignal}
                    canAutoSubmit={valid && !busy && !disabled}
                    onAutoSubmit={() => void write('submit')}
                  />
                  <Button
                    className="shrink-0 shadow-sm"
                    loading={busy === 'submit'}
                    disabled={disabled || !valid}
                    onClick={() => void write('submit')}
                  >
                    <span className="text-sm">Gửi câu trả lời</span>
                    {busy !== 'submit' && <Send size={15} aria-hidden="true" />}
                  </Button>
                </div>
                {count > 0 && !valid && (
                  <p role="alert" className="mt-2 rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-3 py-1.5 text-sm font-medium text-status-danger">
                    Cần nội dung hợp lệ, tối đa 10.000 ký tự.
                  </p>
                )}
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <div role="status" className="mr-auto text-xs leading-5 text-muted-foreground empty:hidden">
                    {busy === 'checking'
                      ? 'Đang kiểm tra trạng thái phiên…'
                      : busy === 'submit'
                      ? 'Đang chờ câu hỏi tiếp theo…'
                      : busy === 'end'
                        ? 'Đang kết thúc phiên…'
                        : session.status !== 'ACTIVE'
                          ? labels[session.status] + ' · Chỉ đọc'
                          : !pending
                            ? 'Không có câu hỏi đang chờ.'
                            : draft.voice
                              ? isHttpApiMode() ? 'Đã thêm lời nói vào bản nháp.' : 'Đã thêm lời nói mô phỏng vào bản nháp.'
                              : null}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </HeroFadeUp>
      )}

      {!session && error && (
        <p role="alert" className="my-4 rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-3 py-2 text-sm font-medium text-status-danger">
          {error}
        </p>
      )}

      {!session && error && recovery && (
        <Button className={outline} onClick={() => void retry()}>Kiểm tra lại trạng thái</Button>
      )}
      <div className="py-2 leading-none">{home}</div>

      <Dialog ref={dialog} aria-labelledby="end-title" aria-describedby="end-description">
        <h2 id="end-title" className="text-lg font-semibold">
          Kết thúc phiên phản biện?
        </h2>
        <p id="end-description" className="my-4 text-sm leading-6 text-muted-foreground">
          Bạn chỉ có thể xem lại lịch sử sau khi kết thúc. Bản nháp chưa gửi sẽ không được lưu.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button className={outline} onClick={() => dialog.current?.close()}>
            Hủy
          </Button>
          <Button
            disabled={!active}
            onClick={() => {
              dialog.current?.close()
              void write('end')
            }}
          >
            Xác nhận kết thúc
          </Button>
        </div>
      </Dialog>
    </div>
  )
}

export function DefensePage() {
  const { sessionId = '' } = useParams()
  const { role } = useRole()
  return role === 'STUDENT' ? <Session key={sessionId} id={sessionId} /> : <Navigate to="/lecturer" replace />
}

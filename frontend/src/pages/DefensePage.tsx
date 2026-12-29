import { thesisTitle } from './upload/thesisTitle'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import './DefensePage.css'
import { HeroFadeUp } from '@/components/motion/EditorialMotion'
import { Dialog } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { Clock3, Send, Square, ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { VoiceBar } from '@/components/voice/VoiceBar'
import { Council } from './defense/Council'
import { History } from './defense/Turns'
import { useRole } from '@/context/RoleContext'
import { useDefense } from './useDefense'

const labels = { ACTIVE: 'Đang diễn ra', COMPLETED: 'Đã kết thúc', FAILED_SYSTEM: 'Đã dừng do lỗi hệ thống' }
const date = (s: string) => new Date(s).toLocaleString('vi-VN')
const outline = 'border border-border-strong bg-card text-foreground enabled:hover:bg-muted'
const home = <Link to="/" className="editorial-link text-sm font-medium text-muted-foreground hover:text-primary"><ArrowLeft size={15} aria-hidden="true" />Về trang tải tài liệu</Link>

function Duration({ start, end }: { start: string; end: string | null }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (end) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [end])
  const seconds = Math.max(0, Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000))
  return <span className="inline-flex items-center gap-1 tabular-nums" title={'Bắt đầu ' + date(start)}>
    <Clock3 size={14} aria-hidden="true"/><span className="sr-only">Thời lượng phiên</span>
    {[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':')}
  </span>
}

function Session({ id }: { id: string }) {
  const { session, pending, active, busy, error, draft, previous, voice, write, valid, edit } = useDefense(id)
  const dialog = useRef<HTMLDialogElement>(null)
  const disabled = !active || !pending
  const turns = [...(session?.turns ?? [])].sort((a,b) => a.turn_index - b.turn_index)
  const title = thesisTitle(session?.thesis_id) || 'Phiên phản biện'
  const count = [...draft.text].length
  return <div className="defense-room relative isolate mx-auto w-full max-w-6xl [overflow-wrap:anywhere]">
    <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-64 overflow-hidden opacity-50 [mask-image:radial-gradient(ellipse_at_38%_45%,black_10%,transparent_72%)]">
      <HeroAmbientMesh />
    </div>
    <HeroFadeUp><header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b py-2 sm:py-4">
      <h1 title={title} className="line-clamp-2 text-base font-bold tracking-tight sm:text-2xl">{title}</h1>
      <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-x-3 text-[10px] text-muted-foreground sm:col-span-1 sm:gap-x-5 sm:text-xs">
        <span className="font-semibold text-burgundy">DEMO {session && '· ' + labels[session.status]}</span>
        {session && <Duration start={session.started_at} end={session.ended_at}/>}
        <span>Đã trả lời {turns.filter(t => t.student_answer !== undefined).length} câu</span>
      </div>
      {session?.status === 'COMPLETED' && (
        <Link className="sm:row-span-2 sm:col-start-2 sm:row-start-1 editorial-link text-sm font-semibold text-primary" to={'/result?sessionId=' + session.session_id}>
          Xem kết quả
        </Link>
      )}
      {session?.status === 'ACTIVE' && <Button className="sm:row-span-2 sm:col-start-2 sm:row-start-1 shrink-0 border border-border-strong bg-transparent px-2 text-foreground shadow-none enabled:hover:bg-card sm:px-4" disabled={!active}
        onClick={() => dialog.current?.showModal()}><Square size={15}/><span>Kết thúc<span className="sr-only sm:not-sr-only"> phiên phản biện</span></span></Button>}
    </header></HeroFadeUp>
    {!session && !error && <p role="status">Đang tải phiên…</p>}
    {session && <HeroFadeUp delay={0.1} className="min-h-0 flex-1">
      <section className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-2 md:grid-cols-[minmax(13rem,24%)_minmax(0,1fr)] md:grid-rows-1 md:gap-6 lg:gap-9">
        <aside className="min-h-0 md:overflow-y-auto md:border-r md:pr-5">
          <h2 className="hidden pb-3 pt-4 font-semibold md:block">Hội đồng phản biện</h2>
          <Council role={pending?.agent_role}/>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-col">
          <History turns={turns} current={pending?.turn_id}/>
          <div className="answer-composer rounded-xl border border-border-strong bg-card/65 px-3 py-2 focus-within:border-primary sm:px-5 sm:py-3">
              {error && <p role="alert" className="text-sm text-primary">{error}</p>}
              {previous && <details><summary>Bản nháp lượt trước</summary><p className="whitespace-pre-wrap">{previous}</p></details>}
              <div className="flex items-baseline justify-between gap-1">
                <label htmlFor="answer" className="text-xs font-semibold text-muted-foreground">Câu trả lời</label>
                <span id="limit" className="ml-auto text-xs tabular-nums text-muted-foreground">{count} / 10.000</span>
              </div>
                <Textarea id="answer" rows={1} value={draft.text} disabled={disabled}
                  className="min-h-[150px] max-h-[max(150px,32dvh)] [field-sizing:content] resize-none border-0 bg-transparent px-0 leading-6 focus-visible:outline-none"
                  aria-describedby={pending ? 'current-question limit' : 'limit'} aria-invalid={!!count && !valid}
                  onChange={e => edit(e.target.value)} placeholder={disabled ? '' : 'Trả lời…'} />
              <div className="flex items-center justify-end gap-3 border-t pt-2 [&>button:first-of-type]:bg-primary/15 [&>button:first-of-type]:text-burgundy [&>button:first-of-type:hover]:bg-primary/25">
              <VoiceBar key={pending?.turn_id} disabled={disabled} latestAiText={pending?.raw_ai_question} onTranscriptReady={voice}/>
                <Button className="shrink-0 shadow-sm" loading={busy === 'submit'} disabled={disabled || !valid} onClick={() => void write('submit')}>
                  <span className="text-sm">Gửi câu trả lời</span>{busy !== 'submit' && <Send size={15} aria-hidden="true" />}
                </Button>
              </div>
              {count > 0 && !valid && <p role="alert" className="text-sm text-primary">Cần nội dung hợp lệ, tối đa 10.000 ký tự.</p>}
              <div className="flex flex-wrap items-center justify-end gap-3">
                <div role="status" className="mr-auto text-xs leading-5 text-muted-foreground empty:hidden">
                  {busy === 'submit' ? 'Đang chờ câu hỏi tiếp theo…' : busy === 'end' ? 'Đang kết thúc phiên…' :
                    session.status !== 'ACTIVE' ? labels[session.status] + ' · Chỉ đọc' :
                    !pending ? 'Không có câu hỏi đang chờ.' : draft.voice ? 'Đã thêm lời nói mô phỏng vào bản nháp.' : null}
                </div>
              </div>
            </div>
        </div>
      </section>
    </HeroFadeUp>}
    {!session && error && <p role="alert">{error}</p>}
    <div className="py-2 leading-none">{home}</div>
    <Dialog ref={dialog} aria-labelledby="end-title" aria-describedby="end-description">
      <h2 id="end-title" className="text-lg font-semibold">Kết thúc phiên phản biện?</h2>
      <p id="end-description" className="my-4 text-sm leading-6 text-muted-foreground">Bạn chỉ có thể xem lại lịch sử sau khi kết thúc. Bản nháp chưa gửi sẽ không được lưu.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button className={outline} onClick={() => dialog.current?.close()}>Hủy</Button>
        <Button disabled={!active} onClick={() => { dialog.current?.close(); void write('end') }}>Xác nhận kết thúc</Button>
      </div>
    </Dialog>
  </div>
}

export function DefensePage() {
  const { sessionId = '' } = useParams()
  const { role } = useRole()
  return role === 'STUDENT' ? <Session key={sessionId} id={sessionId}/> : <Navigate to="/lecturer" replace/>
}

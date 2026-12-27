import { useLayoutEffect, useRef } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { BookOpen, FlaskConical, ScanSearch, Send, Square, Quote } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { VoiceBar } from '@/components/voice/VoiceBar'
import { COUNCIL_EXPERT_BY_ROLE } from '@/config/councilExperts'
import { useRole } from '@/context/RoleContext'
import { demoCitations } from '@/services/api'
import type { AgentRole, DefenseTurn } from '@/types/contract'
import { useDefense } from './useDefense'

const agents = {
  RESEARCH_AGENT: {
    name: COUNCIL_EXPERT_BY_ROLE.RESEARCH_AGENT.name,
    icon: BookOpen,
    color:
      'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800/60',
  },
  METHOD_AGENT: {
    name: COUNCIL_EXPERT_BY_ROLE.METHOD_AGENT.name,
    icon: FlaskConical,
    color:
      'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60',
  },
  CRITICAL_REVIEWER: {
    name: COUNCIL_EXPERT_BY_ROLE.CRITICAL_REVIEWER.name,
    icon: ScanSearch,
    color:
      'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60',
  },
}
const labels = { ACTIVE: 'Đang diễn ra', COMPLETED: 'Đã kết thúc', FAILED_SYSTEM: 'Đã dừng do lỗi hệ thống' }
const date = (s: string) => new Date(s).toLocaleString('vi-VN')
const outline = 'border border-border-strong bg-card text-foreground enabled:hover:bg-muted'
const home = <Link to="/" className="text-sm underline underline-offset-4">Về trang tải tài liệu</Link>

function Council({ role }: { role?: AgentRole }) {
  return <Card className="h-fit p-4">
    <h2 className="mb-3 font-semibold">Hội đồng phản biện</h2>
    <ul className="grid gap-2 sm:grid-cols-3 lg:grid-cols-1">
      {Object.entries(agents).map(([key, { name, icon: Icon, color }]) =>
        <li key={key} aria-current={role === key}
          className={'flex items-start gap-3 rounded-md border p-3 ' + (role === key ? color : 'border-transparent text-muted-foreground')}>
          <Icon size={19} className="shrink-0" />
          <div className="text-sm font-medium">{name}
            <div className="mt-1 text-xs font-normal">{key}</div>
            {role === key && <div className="mt-1 text-xs font-semibold">Đang đặt câu hỏi</div>}
          </div>
        </li>)}
    </ul>
  </Card>
}

function History({ turns, current }: { turns: DefenseTurn[]; current: string | null }) {
  const list = useRef<HTMLOListElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    if (el && el.lastElementChild) el.scrollTop = el.lastElementChild.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
  }, [turns.length])
  const preview = demoCitations()
  return <ol ref={list} aria-label="Lịch sử hỏi đáp" tabIndex={0} className="max-h-[48vh] divide-y overflow-y-auto">
    {!turns.length && <li className="p-5">Chưa có câu hỏi.</li>}
    {[...turns].sort((a,b) => a.turn_index - b.turn_index).map(t => {
      const agent = agents[t.agent_role]
      const citations = t.evidence_chunks.length ? t.evidence_chunks : preview
      return <li key={t.turn_id} className="space-y-3 p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className={'rounded-md border px-2 py-1 font-medium ' + agent.color}>{agent.name}</span>
          Câu {t.turn_index}
          <time className="sm:ml-auto" dateTime={t.created_at}>{date(t.created_at)}</time>
        </div>
        <p className="whitespace-pre-wrap text-lg font-medium">{t.raw_ai_question}</p>
        {citations.length ? citations.map(c => <blockquote key={c.chunk_id}
          className="border-l-2 pl-3 text-sm text-muted-foreground">
          <Quote size={14} className="mr-2 inline" />Trích dẫn DEMO · Trang {c.page_number}
          <p className="whitespace-pre-wrap">{c.snippet}</p>
        </blockquote>) : <p>Không có trích dẫn.</p>}
        {t.student_answer !== undefined ?
          <div className="ml-auto w-fit max-w-[94%] rounded-lg bg-muted p-3">
            <strong className="text-xs text-muted-foreground">Sinh viên · {t.input_mode}</strong>
            <p className="whitespace-pre-wrap">{t.student_answer}</p>
          </div> : <p className="text-sm text-muted-foreground">{current === t.turn_id ? 'Đang chờ trả lời' : 'Chưa trả lời'}</p>}
      </li>
    })}
  </ol>
}

function Session({ id }: { id: string }) {
  const { session, pending, active, busy, error, draft, previous, voice, write, valid, edit } = useDefense(id)
  const dialog = useRef<HTMLDialogElement>(null)
  const disabled = !active || !pending
  const count = [...draft.text].length
  return <div className="space-y-5 [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="space-y-1">
        <div className="text-xs font-semibold tracking-wider text-muted-foreground">DEMO {session && '· ' + labels[session.status]}</div>
        <h1 className="text-2xl font-semibold">Phiên phản biện</h1>
        <code className="break-all text-xs text-muted-foreground">{id}</code>
        {session && <p className="text-sm text-muted-foreground">Bắt đầu {date(session.started_at)}
          {session.ended_at && ' · Kết thúc ' + date(session.ended_at)}</p>}
      </div>
      {session?.status === 'ACTIVE' && <Button className={outline} disabled={!active}
        onClick={() => dialog.current?.showModal()}><Square size={15}/>Kết thúc phiên phản biện</Button>}
    </header>
    {!session && !error && <p role="status">Đang tải phiên…</p>}
    {session && <div className="grid gap-5 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <Council role={pending?.agent_role}/>
      <Card className="min-w-0">
        <History turns={session.turns} current={session.current_turn_id}/>
        <div className="space-y-3 border-t p-4 sm:p-6">
          {error && <p role="alert" className="text-sm text-primary">{error}</p>}
          {previous && <details><summary>Bản nháp lượt trước</summary><p className="whitespace-pre-wrap">{previous}</p></details>}
          <div className="flex flex-wrap justify-between gap-1 text-sm">
            <label htmlFor="answer" className="font-medium">Câu trả lời · {draft.voice ? 'VOICE' : 'CHAT'}</label>
            <span id="limit">{count} / 10.000</span>
          </div>
          <textarea id="answer" rows={3} value={draft.text} disabled={disabled}
            aria-describedby="limit" aria-invalid={!!count && !valid}
            onChange={e => edit(e.target.value)} placeholder={disabled ? '' : 'Nhập câu trả lời của bạn…'}
            className="block w-full rounded-md border border-border-strong bg-background p-3 text-foreground disabled:bg-muted"/>
          {count > 0 && !valid && <p role="alert">Cần nội dung hợp lệ, tối đa 10.000 ký tự.</p>}
          <div role="status" className="text-sm">
            {busy === 'submit' ? 'Đang chờ câu hỏi tiếp theo…' : busy === 'end' ? 'Đang kết thúc phiên…' :
              session.status !== 'ACTIVE' ? labels[session.status] + ' · Chỉ đọc' :
              !pending ? 'Không có câu hỏi đang chờ.' : 'Mic mô phỏng thêm văn bản vào cuối bản nháp.'}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <VoiceBar key={pending?.turn_id} disabled={disabled} latestAiText={pending?.raw_ai_question} onTranscriptReady={voice}/>
            <Button disabled={disabled || !valid} onClick={() => void write('submit')}><Send size={16}/>Gửi câu trả lời</Button>
          </div>
        </div>
      </Card>
    </div>}
    {!session && error && <p role="alert">{error}</p>}
    {home}
    <dialog ref={dialog} aria-labelledby="end-title" className="m-auto w-[90%] max-w-md rounded-lg border border-border bg-card p-6 text-foreground backdrop:bg-black/50">
      <h2 id="end-title" className="text-lg font-semibold">Kết thúc phiên phản biện?</h2>
      <p className="my-4">Bạn chỉ có thể xem lại lịch sử sau khi kết thúc. Bản nháp chưa gửi sẽ không được lưu.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button className={outline} onClick={() => dialog.current?.close()}>Hủy</Button>
        <Button disabled={!active} onClick={() => { dialog.current?.close(); void write('end') }}>Xác nhận kết thúc</Button>
      </div>
    </dialog>
  </div>
}

export function DefensePage() {
  const { sessionId = '' } = useParams()
  const { role } = useRole()
  return role === 'STUDENT' ? <Session key={sessionId} id={sessionId}/> : <Navigate to="/lecturer" replace/>
}

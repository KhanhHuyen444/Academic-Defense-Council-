import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import {
  ArrowRight, FileCheck2, ChevronDown, CircleAlert,
  Clock3, MessagesSquare, RotateCcw, Search, SlidersHorizontal,
} from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE, HeroFadeUp } from '@/components/motion/EditorialMotion'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useRole } from '@/context/RoleContext'
import { isHttpApiMode } from '@/services/api'
import { createHistoryClient, isHistoryExample } from './historyDemo'
import { HistoryMasthead } from './HistoryMasthead'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'
import { labels, useRecentSessions } from './upload/useRecentSessions'
import { thesisTitle } from './upload/thesisTitle'

const time = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit' })
const date = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })
const statusTextClass = {
  ACTIVE: 'text-status-info',
  COMPLETED: 'text-status-success',
  FAILED_SYSTEM: 'text-status-danger',
} as const

function SessionTime({ start, end, active }: { start: number; end: string | null; active: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active || end) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, end])
  const seconds = Math.floor(((end ? Date.parse(end) : active ? now : NaN) - start) / 1000)
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
  return <span className="editorial-numeric inline-flex items-center gap-1.5" title={active ? 'Thời gian từ lúc bắt đầu' : 'Thời lượng phiên'}>
    <Clock3 size={13} aria-hidden="true"/><span className="sr-only">Thời lượng phiên </span>{duration}
  </span>
}

function HistoryBackground() {
  return <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[34rem] overflow-hidden opacity-40 [mask-image:radial-gradient(ellipse_at_22%_22%,black,transparent_72%)]">
    <HeroAmbientMesh/>
  </div>
}

function searchText(value: string) {
  return value.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
}

export function HistoryPage() {
  const { role } = useRole()
  return role === 'STUDENT' ? <StudentHistory/> : <Navigate to="/lecturer" replace/>
}

function StudentHistory() {
  const [api] = useState(createHistoryClient)
  const { sessions, error, retry } = useRecentSessions(api)
  const reduced = useReducedMotion()
  const [query, setQuery] = useState('')
  const [oldestFirst, setOldestFirst] = useState(false)
  const [statusFilter, setStatusFilter] = useState('')
  const [counts, setCounts] = useState<Record<string, number | null>>({})
  // Session summaries are newest first. In HTTP mode, turn_count comes directly
  // from GET /api/sessions (no N+1). Only fetch getSession() when turn_count is absent (MOCK mode).
  useEffect(() => {
    if (!sessions?.length) return
    const missingCounts = sessions.filter(s => typeof s.turn_count !== 'number')
    if (!missingCounts.length) return
    let active = true
    void Promise.all(missingCounts.map(async ({ session_id: id }) => {
      try {
        const { turns } = await api.getSession(id)
        return [id, turns.length] as const
      } catch {
        return [id, null] as const
      }
    })).then(entries => {
      if (active) setCounts(Object.fromEntries(entries))
    })
    return () => { active = false }
  }, [api, sessions])

  const latestActiveId = useMemo(() => {
    if (!sessions?.length) return null
    let latest: { id: string; ts: number } | null = null
    for (const session of sessions) {
      if (session.status !== 'ACTIVE') continue
      const ts = Date.parse(session.started_at)
      if (!latest || ts > latest.ts) {
        latest = { id: session.session_id, ts }
      }
    }
    return latest?.id ?? null
  }, [sessions])

  const rows = useMemo(() => sessions?.map(session => ({
    ...session,
    title: session.thesis_title || thesisTitle(session.thesis_id) || 'Phiên ' + session.session_id.slice(0, 8),
  })) ?? [], [sessions])
  const term = searchText(query)
  const visible = rows.filter(row => (!statusFilter || row.status === statusFilter) &&
    (!term || searchText(row.title).includes(term)))
  if (oldestFirst) visible.reverse()

  return <article className="relative isolate mx-auto min-w-0 max-w-6xl">
    <HistoryBackground/>
    <HistoryMasthead/>
    <HeroFadeUp delay={0.08}>
      <div className="flex flex-wrap items-center gap-3 pb-4 lg:gap-5 sm:pb-5">
        <p role="status" className="editorial-numeric mr-auto text-base font-semibold tracking-tight sm:text-lg">
          {sessions ? visible.length + ' phiên' : 'Danh sách phiên'}
          {sessions && visible.length !== sessions.length &&
            <span className="text-sm font-normal text-muted-foreground"> / {sessions.length}</span>}
        </p>
        {(query || statusFilter) && <Button className="bg-transparent p-1 text-xs text-burgundy enabled:hover:bg-transparent enabled:hover:text-primary"
          onClick={() => { setQuery(''); setStatusFilter('') }}>
          <RotateCcw size={14} aria-hidden="true"/>Xóa bộ lọc
        </Button>}
        <label className="relative w-full max-lg:order-last lg:w-64 xl:w-72">
          <Search aria-hidden="true" size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"/>
          <Input type="search" aria-label="Tìm theo đề tài" placeholder="Tìm theo đề tài…" className="min-h-10 rounded-sm border-border bg-card pl-10 text-sm shadow-surface"
            value={query} onChange={event => setQuery(event.target.value)}/>
        </label>
        <div className="flex flex-wrap items-center gap-2 max-sm:order-last max-sm:w-full max-sm:justify-between sm:gap-5">
          <label className="relative text-xs font-medium sm:text-sm">
            <SlidersHorizontal size={15} aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-burgundy"/>
            <select aria-label="Lọc trạng thái" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}
              className="min-h-10 appearance-none rounded-sm border border-border bg-card pl-7 pr-6 shadow-surface transition-colors hover:bg-muted/40 sm:pl-9 sm:pr-8 [&>option]:bg-card">
              <option value="">Tất cả trạng thái</option>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 sm:right-2"/>
          </label>
          <label className="relative text-xs font-medium sm:text-sm">
            <select aria-label="Sắp xếp theo thời gian" value={oldestFirst ? 'oldest' : 'newest'}
              onChange={e => setOldestFirst(e.target.value === 'oldest')}
              className="min-h-10 appearance-none bg-transparent pr-5 transition-colors hover:text-primary [&>option]:bg-background">
              <option value="newest">Mới nhất trước</option>
              <option value="oldest">Cũ nhất trước</option>
            </select>
            <ChevronDown size={15} className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2" aria-hidden="true"/>
          </label>
        </div>
      </div>
        {error ? <div className="flex flex-wrap items-center gap-4 py-6">
          <p role="alert" className="rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-3.5 py-2.5 text-sm font-medium text-status-danger">{error}</p>
          <Button onClick={retry}>Thử lại</Button>
        </div> : !sessions ? <p role="status" className="py-8">Đang tải danh sách phiên…</p>
          : !visible.length ? <div className="border-t py-10">
            <h2 className="text-lg font-semibold">{sessions.length ? 'Không tìm thấy phiên phù hợp' : 'Chưa có phiên phản biện'}</h2>
            <p className="mt-2 text-sm text-muted-foreground">{sessions.length
              ? 'Thử tìm theo đề tài khác hoặc xóa bộ lọc.'
              : 'Tải tài liệu và bắt đầu phản biện để lưu phiên đầu tiên.'}</p>
          </div> :
          <ul aria-label="Danh sách phiên" className="border-y border-border-strong/70 py-2">
            {visible.map(({ session_id: id, thesis_id, status, started_at, ended_at, title, turn_count }, i) => {
              const active = status === 'ACTIVE'
              const isLatestActive = active && id === latestActiveId
              const start = new Date(started_at)
              const resolvedCount = typeof turn_count === 'number' ? turn_count : counts[id]
              return <motion.li key={id} initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                transition={{ delay: reduced ? 0 : Math.min(i, 5) * .05, duration: reduced ? 0 : .28, ease: EDITORIAL_EASE }}
                className="group grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 py-1.5 sm:grid-cols-[8.25rem_auto_minmax(0,1fr)] sm:gap-x-5 sm:py-2">
                <time dateTime={started_at} className="editorial-numeric hidden items-center gap-3 pl-1 sm:flex">
                  <span className={cn('text-[1.65rem] font-semibold tracking-tight', active && 'text-burgundy')}>
                    {String(start.getDate()).padStart(2,'0')}
                  </span>
                  <span className="text-xs leading-5 text-muted-foreground">
                    Thg {start.getMonth() + 1}, {start.getFullYear()}<br/>{time.format(start)}
                  </span>
                </time>
                <div aria-hidden="true" className="relative grid self-stretch place-items-center before:absolute before:inset-y-0 before:w-px before:bg-border-strong/70 group-first:before:top-1/2 group-last:before:bottom-1/2">
                  <span className={cn('relative grid size-8 place-items-center rounded-full ring-4 ring-background sm:size-9 motion-safe:transition-transform motion-safe:group-hover:scale-105',
                    active ? 'bg-btn-primary text-primary-foreground shadow-surface' : 'border border-border bg-card text-burgundy')}>
                    {active ? <MessagesSquare size={16}/> : status === 'FAILED_SYSTEM' ? <CircleAlert size={16} className="text-status-danger"/> : <FileCheck2 size={16}/>}
                  </span>
                </div>
                <div className={cn(
                  'flex min-w-0 flex-col gap-3 rounded-sm border border-border bg-card px-4 py-3.5 sm:px-5 sm:py-4 md:flex-row md:items-center md:justify-between md:gap-5 motion-safe:transition-shadow duration-200 hover:shadow-hover',
                  active && 'border-l-2 border-l-primary',
                  isLatestActive ? 'shadow-elevated' : 'shadow-surface',
                )}>
                  <div className="min-w-0 flex-1">
                    <time dateTime={started_at} className="editorial-numeric mb-1.5 block text-xs text-muted-foreground sm:hidden">
                      {date.format(start)} · {time.format(start)}
                    </time>
                    <h2 className="min-w-0 text-base font-semibold leading-snug tracking-tight [overflow-wrap:anywhere] lg:text-[1.0625rem]">{title}</h2>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs leading-5 text-muted-foreground sm:gap-x-4">
                      <span className={cn('font-semibold', statusTextClass[status])}>
                        {labels[status]}
                      </span>
                      <SessionTime start={start.getTime()} end={ended_at} active={active}/>
                      <span className="editorial-numeric">{resolvedCount === null ? 'Chưa rõ' : resolvedCount ?? '…'} lượt hỏi</span>
                      {isHistoryExample(thesis_id) && <span className="border-l border-border-strong pl-3 text-[11px] font-medium tracking-wider">DEMO</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border pt-2.5 text-sm font-semibold sm:gap-4 md:justify-end md:border-t-0 md:pt-0">
                    <Link className={cn('inline-flex min-h-9 items-center gap-2 transition-colors',
                      active ? 'rounded-sm bg-btn-primary px-4 py-2 text-primary-foreground shadow-surface hover:bg-btn-primary-hover' : 'editorial-link text-muted-foreground hover:text-foreground')}
                      to={'/defense/' + id}>
                      {active ? <>Tiếp tục <ArrowRight size={15} aria-hidden="true" className="motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5"/></> : 'Xem lại'}
                    </Link>
                    {status === 'COMPLETED' && <>
                      <span aria-hidden="true" className="h-4 w-px bg-border-strong"/>
                      <Link className="editorial-link min-h-9 text-burgundy" to={'/result?sessionId=' + id}>Xem kết quả <ArrowRight size={15} aria-hidden="true"/></Link>
                    </>}
                  </div>
                </div>
              </motion.li>
            })}
          </ul>}
      <p className="mt-5 text-xs leading-5 text-muted-foreground">
        {isHttpApiMode()
          ? 'Lịch sử phiên phản biện được đồng bộ trực tiếp từ hệ thống.'
          : 'Phiên được lưu trong thẻ trình duyệt này. Phiên mẫu có nhãn DEMO.'}
      </p>
    </HeroFadeUp>
  </article>
}

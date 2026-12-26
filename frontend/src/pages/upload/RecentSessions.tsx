import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, History, MessagesSquare } from 'lucide-react'
import type { createApi, SessionSummary } from '@/services/api'
import { Card } from '@/components/ui/card'
import { uploadError } from './uploadErrors'

const labels = { ACTIVE: 'Đang diễn ra', COMPLETED: 'Đã kết thúc', FAILED_SYSTEM: 'Lỗi hệ thống' }
const time = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })

export function RecentSessions({ api }: { api: ReturnType<typeof createApi> }) {
  const [sessions, setSessions] = useState<SessionSummary[]>()
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      try {
        const list = await api.getRecentSessions()
        if (active) setSessions(list)
      } catch (e) {
        if (active) setError(uploadError(e, 'Không thể tải danh sách phiên gần đây.'))
      }
    }, 0)
    return () => { active = false; clearTimeout(timer) }
  }, [api])

  return (
    <Card className="min-w-0">
      <h2 className="flex items-center gap-2.5 border-b px-5 py-5 text-lg font-semibold">
        <History size={20} aria-hidden />Phiên gần đây
      </h2>
      {error ? <p role="alert" className="p-5 text-sm text-red-700">{error}</p>
        : !sessions ? <p role="status" className="p-5 text-sm">Đang tải danh sách phiên…</p>
        : !sessions.length ? (
          <div className="px-6 py-9 text-center">
            <MessagesSquare size={32} strokeWidth={1.5} className="mx-auto text-slate-400" aria-hidden />
            <p className="mt-4 text-sm font-medium">Chưa có phiên phản biện</p>
            <p className="mt-1 text-sm text-muted-foreground">Các phiên bạn bắt đầu sẽ xuất hiện tại đây.</p>
          </div>
        ) : (
          <ul className="divide-y">
            {sessions.map(s => (
              <li key={s.session_id} className="p-5 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">Phiên {s.session_id.slice(0, 8)}</span>
                  <span className={s.status === 'ACTIVE' ? 'text-emerald-700' : 'text-muted-foreground'}>{labels[s.status]}</span>
                </div>
                <time dateTime={s.started_at} className="mt-1 block text-muted-foreground">{time.format(new Date(s.started_at))}</time>
                <Link to={'/defense/' + s.session_id} className="mt-3 inline-flex items-center gap-1 font-semibold hover:underline">
                  {s.status === 'ACTIVE' ? 'Tiếp tục' : 'Xem lại'}<ArrowRight size={15} aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      <p className="border-t px-5 py-4 text-xs leading-5 text-muted-foreground">Lịch sử DEMO chỉ được lưu trong thẻ trình duyệt này.</p>
    </Card>
  )
}

import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { isHttpApiMode, type createApi } from '@/services/api'
import { cn } from '@/lib/utils'
import { labels, useRecentSessions } from './useRecentSessions'
import { isHistoryExample } from '../historyDemo'

const time = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })

export function RecentSessions({ api }: { api: ReturnType<typeof createApi> }) {
  const { sessions: recent, error } = useRecentSessions(api)
  const sessions = recent?.filter(session => !isHistoryExample(session.thesis_id))

  return (
    <Card id="phien-gan-day" className="min-w-0 overflow-hidden scroll-mt-8">
      <div className="border-b border-border px-5 py-5 sm:px-6">
        <p className="text-[11px] font-semibold tracking-[0.12em] uppercase text-burgundy">
          Lưu trữ phiên
        </p>
        <h3 className="mt-1 text-lg font-semibold tracking-tight text-foreground">
          Phiên gần đây
        </h3>
      </div>

      {error ? (
        <p role="alert" className="p-5 text-sm text-primary sm:px-6">
          {error}
        </p>
      ) : !sessions ? (
        <p role="status" className="p-5 text-sm text-muted-foreground sm:px-6">
          Đang tải danh sách phiên…
        </p>
      ) : !sessions.length ? (
        <div className="px-6 py-10 text-left">
          <p className="text-sm font-semibold text-foreground">Chưa có phiên phản biện</p>
          <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
            Các phiên bạn bắt đầu sẽ xuất hiện tại đây để bạn tiếp tục trả lời hoặc xem lại
            toàn văn hỏi đáp.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {sessions.map(s => {
            const isActive = s.status === 'ACTIVE'
            return (
              <li
                key={s.session_id}
                className={cn(
                  'p-5 text-sm transition-colors sm:px-6',
                  isActive
                    ? 'border-l-2 border-l-primary bg-[#FAF4F0] dark:bg-[#2A181C]'
                    : 'bg-card hover:bg-background/60',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold tracking-tight text-foreground [overflow-wrap:anywhere]">
                    {s.thesis_title || 'Phiên ' + s.session_id.slice(0, 8)}
                  </span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 text-xs font-semibold',
                      isActive ? 'text-primary' : 'text-muted-foreground',
                    )}
                  >
                    {isActive && (
                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                    )}
                    {labels[s.status]}
                  </span>
                </div>
                <time dateTime={s.started_at} className="mt-1.5 block text-xs text-muted-foreground">
                  {time.format(new Date(s.started_at))}
                </time>
                <Link
                  to={'/defense/' + s.session_id}
                  className="editorial-link group mt-3 text-sm font-semibold text-primary hover:text-burgundy"
                >
                  {isActive ? 'Tiếp tục' : 'Xem lại'}
                  <ArrowRight
                    size={15}
                    aria-hidden="true"
                    className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
                  />
                </Link>
              </li>
            )
          })}
        </ul>
      )}

      <div className="border-t border-border bg-background/60 px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs leading-5 text-muted-foreground">
            {isHttpApiMode()
              ? 'Danh sách phiên được đồng bộ từ máy chủ.'
              : 'Lịch sử DEMO chỉ được lưu trong thẻ trình duyệt này.'}
          </p>
          <Link
            to="/result"
            className="editorial-link text-xs font-semibold text-foreground hover:text-primary"
          >
            Xem kết quả đánh giá
          </Link>
        </div>
      </div>
    </Card>
  )
}

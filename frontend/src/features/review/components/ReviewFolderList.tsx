import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CircleCheck, Clock3, RotateCcw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { LecturerSummary } from '@/services/reviewApi'
import type { ReviewStatus } from '../review.types'
import styles from '../review.module.css'

type Row = Pick<LecturerSummary, 'session_id' | 'student' | 'thesis_title'> & {
  review_status: ReviewStatus | null
  error?: string | null
  practice?: boolean
  count?: number
  started_at?: string
}
const labels = { ALL: 'Tất cả', PENDING: 'Chờ duyệt', NEEDS_REVIEW: 'Cần xem lại', APPROVED: 'Đã duyệt' }
const filters = ['ALL', 'PENDING', 'NEEDS_REVIEW', 'APPROVED'] as const
const date = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh',
})

export function formatDate(value: string) {
  return date.format(new Date(value))
}

export function displayText(text: string) {
  return text.replace(/^\[DEMO\]\s*/, '')
}

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').trim()
}

const statusIcons: Record<ReviewStatus, typeof Clock3> = {
  PENDING: Clock3,
  NEEDS_REVIEW: RotateCcw,
  APPROVED: CircleCheck,
}

export function StatusLabel({ status }: { status: ReviewStatus }) {
  const Icon = statusIcons[status]
  return (
    <span className={styles.status} data-status={status}>
      <Icon size={12} strokeWidth={2} aria-hidden />
      <span>{labels[status]}</span>
    </span>
  )
}

interface Props {
  rows: Row[]
  onOpen?: (id: string) => void
  mock?: boolean
}

export function ReviewFolderList({ rows, onOpen, mock = false }: Props) {
  const [filter, setFilter] = useState<typeof filters[number]>('ALL')
  const [query, setQuery] = useState('')
  const term = normalize(query)
  const matches = rows.filter(row => [row.thesis_title, row.student.name].some(value =>
    normalize(displayText(value)).includes(term)))
  const visible = matches.filter(row => filter === 'ALL' || row.review_status === filter)

  return (
    <section aria-label="Danh sách hồ sơ" className="mt-2 sm:mt-3">
      <div className={styles.filterBar}>
        <div role="radiogroup" aria-label="Lọc theo trạng thái" className={styles.filters}>
          {filters.map(key => {
            const count = key === 'ALL' ? matches.length : matches.filter(row => row.review_status === key).length
            return <label key={key}>
              <input className="sr-only" type="radio" name="review-filter" checked={key === filter}
                onChange={() => setFilter(key)} />
              <span>{labels[key]}</span>{' '}
              <span className={styles.filterCount}>{count}</span>
            </label>
          })}
        </div>
        <label className={styles.searchBox}>
          <Search aria-hidden size={16} />
          <input type="search" aria-label="Tìm theo đề tài hoặc sinh viên" placeholder="Tìm đề tài hoặc sinh viên"
            className="min-w-0 flex-1 bg-transparent py-2 text-sm text-foreground outline-none! placeholder:text-muted-foreground"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
      </div>
      <div className={styles.deskSurface}>
        {rows.some(row => row.error) && <p role="alert" className="mb-4 rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-3.5 py-2.5 text-sm font-medium text-status-danger">
          Không thể đọc trạng thái một số hồ sơ. Vui lòng kiểm tra bộ nhớ trình duyệt.
        </p>}
        {visible.length ? <ul className={visible.length === 4 ? 'grid gap-x-6 gap-y-6 md:grid-cols-2' : 'grid gap-x-6 gap-y-6 md:grid-cols-2 xl:grid-cols-3'}>
          {visible.map(row => {
            const isDemo = mock && row.practice
            return (
            <li key={row.session_id} className="min-w-0">
              <Link id={'folder-' + row.session_id} className={styles.folder}
                to={'?sessionId=' + row.session_id} state={{ fromDesk: true }}
                onClick={() => onOpen?.(row.session_id)}>
                <span className={styles.tab}>
                  {isDemo ? 'Thực hành' : 'Hồ sơ ' + String(rows.indexOf(row) + 1).padStart(2, '0')}
                </span>
                <div className={styles.cover}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {row.review_status ? <StatusLabel status={row.review_status} /> :
                      <span className="text-xs font-medium text-status-danger">Lỗi lưu trữ</span>}
                    {mock && (isDemo
                      ? <span className={styles.demoTag}>Thực hành duyệt</span>
                      : <span className="text-[11px] tracking-widest text-muted-foreground">DEMO</span>)}
                  </div>
                  <h2 className="mt-3.5 mb-4 grow text-lg leading-[1.4] font-semibold tracking-tight text-balance sm:text-[19px]">
                    {displayText(row.thesis_title)}
                  </h2>
                  <p className="text-[15px] font-medium">{displayText(row.student.name)}</p>
                  <p className="editorial-numeric mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px] leading-5 text-muted-foreground">
                    {row.started_at && <time dateTime={row.started_at}>{formatDate(row.started_at)}</time>}
                    {row.count !== undefined && <span>{row.count} lượt hỏi đáp</span>}
                  </p>
                  {!mock && <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">Mã phiên · {row.session_id}</p>}
                  <span className="mt-3.5 flex items-center justify-between border-t pt-3 text-sm font-semibold text-primary">
                    {isDemo ? 'Bắt đầu thực hành' : 'Mở biên bản'} <ArrowRight size={18} aria-hidden />
                  </span>
                </div>
              </Link>
            </li>
            )
          })}
        </ul> : <div className="border-y border-dashed border-border-strong py-12 text-center">
          <p role="status" className="font-medium">{term && (mock || !matches.length) ? 'Không tìm thấy hồ sơ phù hợp.' :
            filter === 'ALL' ? 'Chưa có hồ sơ.' : 'Chưa có hồ sơ ' + labels[filter].toLowerCase() + '.'}</p>
          {(term || filter !== 'ALL') && <Button className="mt-3 bg-transparent text-primary enabled:hover:bg-muted"
            onClick={() => { setFilter('ALL'); setQuery('') }}>Xem tất cả hồ sơ</Button>}
        </div>}
      </div>
    </section>
  )
}

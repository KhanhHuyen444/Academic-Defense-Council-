import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isInteractiveDemo } from '../review.demo'
import type { reviewStorage } from '../review.storage'
import type { ReviewStatus } from '../review.types'
import styles from '../review.module.css'

type Row = ReturnType<ReturnType<typeof reviewStorage>['list']>[number] & {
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

export function StatusLabel({ status }: { status: ReviewStatus }) {
  return <span className={styles.status} data-status={status}>{labels[status]}</span>
}

interface Props {
  rows: Row[]
  onOpen: (id: string) => void
}

export function ReviewFolderList({ rows, onOpen }: Props) {
  const [filter, setFilter] = useState<typeof filters[number]>('ALL')
  const [query, setQuery] = useState('')
  const term = normalize(query)
  const matches = rows.filter(row => [row.thesis_title, row.student.name].some(value =>
    normalize(displayText(value)).includes(term)))
  const visible = matches.filter(row => filter === 'ALL' || row.review_status === filter)

  return (
    <section aria-label="Danh sách hồ sơ">
      <div className="my-6 flex flex-wrap items-center justify-between gap-4 sm:mb-9">
        <div role="radiogroup" aria-label="Lọc theo trạng thái" className={styles.filters}>
          {filters.map(key => {
            const count = key === 'ALL' ? matches.length : matches.filter(row => row.review_status === key).length
            return <label key={key}>
              <input className="sr-only" type="radio" name="review-filter" checked={key === filter}
                onChange={() => setFilter(key)} />
              {labels[key]} <span className="text-xs tabular-nums">({count})</span>
            </label>
          })}
        </div>
        <label className="flex w-full items-center gap-2 rounded-sm border border-border-strong bg-card px-3 text-muted-foreground focus-within:outline-2 focus-within:outline-primary sm:w-72">
          <Search aria-hidden size={16} />
          <input type="search" aria-label="Tìm theo đề tài hoặc sinh viên" placeholder="Tìm đề tài hoặc sinh viên"
            className="min-w-0 flex-1 bg-transparent py-3 text-sm text-foreground outline-none! placeholder:text-muted-foreground"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
      </div>
      {rows.some(row => row.error) && <p role="alert" className="mb-5 text-sm text-primary">
        Không thể đọc trạng thái một số hồ sơ. Vui lòng kiểm tra bộ nhớ trình duyệt.
      </p>}
      {visible.length ? <ul className={visible.length === 4 ? 'grid gap-x-7 gap-y-9 md:grid-cols-2' : 'grid gap-x-7 gap-y-9 md:grid-cols-2 xl:grid-cols-3'}>
        {visible.map(row => {
          const isDemo = isInteractiveDemo(row.session_id)
          return (
          <li key={row.session_id} className="min-w-0">
            <Link id={'folder-' + row.session_id} className={styles.folder}
              to={'?sessionId=' + row.session_id} state={{ fromDesk: true }}
              onClick={() => onOpen(row.session_id)}>
              <span className={styles.tab}>
                {isDemo ? 'Thực hành' : 'Hồ sơ ' + String(rows.indexOf(row) + 1).padStart(2, '0')}
              </span>
              <div className={styles.cover}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {row.review_status ? <StatusLabel status={row.review_status} /> :
                    <span className="text-xs text-primary">Lỗi lưu trữ</span>}
                  {isDemo
                    ? <span className={styles.demoTag}>DEMO HITL</span>
                    : <span className="text-[11px] tracking-widest text-muted-foreground">DEMO</span>}
                </div>
                <h2 className="mt-5 mb-6 grow text-xl leading-[1.42] font-semibold tracking-tight text-balance sm:text-[21px]">
                  {displayText(row.thesis_title)}
                </h2>
                <p className="text-[15px] font-medium">{displayText(row.student.name)}</p>
                <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[13px] leading-5 text-muted-foreground">
                  {row.started_at && <time dateTime={row.started_at}>{formatDate(row.started_at)}</time>}
                  {row.count !== undefined && <span>{row.count} lượt hỏi đáp</span>}
                </p>
                <span className="mt-4 flex items-center justify-between border-t pt-3.5 text-sm font-semibold text-primary">
                  {isDemo ? 'Bắt đầu thực hành' : 'Mở biên bản'} <ArrowRight size={18} aria-hidden />
                </span>
              </div>
            </Link>
          </li>
          )
        })}
      </ul> : <div className="border-y border-dashed border-border-strong py-14 text-center">
        <p role="status" className="font-medium">{term ? 'Không tìm thấy hồ sơ phù hợp.' :
          filter === 'ALL' ? 'Chưa có hồ sơ.' : 'Chưa có hồ sơ ' + labels[filter].toLowerCase() + '.'}</p>
        {(term || filter !== 'ALL') && <Button className="mt-3 bg-transparent text-primary enabled:hover:bg-muted"
          onClick={() => { setFilter('ALL'); setQuery('') }}>Xem tất cả hồ sơ</Button>}
      </div>}
    </section>
  )
}

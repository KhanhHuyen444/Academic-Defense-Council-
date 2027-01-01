import { useEffect, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, CircleAlert, LoaderCircle, FileText } from 'lucide-react'
import { motion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { isHttpApiMode, type Api, type DocumentInfo } from '@/services/api'
import { uploadError } from './uploadErrors'

const HTTP_POLL_INTERVAL_MS = 3000
// First read is immediate. Allow for the 600 s ingest timeout plus a margin.
const HTTP_POLL_MAX_ATTEMPTS = 210
const MOCK_POLL_INTERVAL_MS = 600
const MOCK_POLL_MAX_ATTEMPTS = 25

function Context({ info }: { info: DocumentInfo }) {
  const context = info.domain_context
  const details = [
    ['Lĩnh vực', context?.field],
    ['Chủ đề', context?.topic],
    ['Công nghệ', context?.technologies.filter(t => t.trim())],
    ['Phương pháp', context?.methodology],
    ['Mục tiêu', context?.key_objectives.filter(t => t.trim())],
    ['Tóm tắt', context?.summary],
  ].filter(([, value]) => Array.isArray(value) ? value.length : value?.trim())

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: EDITORIAL_EASE }}
      className="mt-6 border-t border-border pt-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-semibold tracking-tight text-foreground">Thông tin luận văn</h3>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        <span>Số trang</span> · <strong className="text-foreground">{info.total_pages ?? 'Chưa xác định'}</strong>
      </p>
      <p className="mt-2 text-sm leading-6 text-burgundy">
        {isHttpApiMode()
          ? 'Dữ liệu chuyên ngành được trích xuất tự động từ tệp PDF luận văn.'
          : 'Dữ liệu DEMO minh họa, không trích xuất từ tệp PDF.'}
      </p>
      {!context && <p className="mt-4 text-sm text-foreground">Chưa có thông tin chuyên ngành.</p>}
      {context && !details.length && (
        <p className="mt-4 text-sm text-foreground">Chưa có thông tin chi tiết.</p>
      )}
      {!!details.length && (
        <dl className="mt-5 divide-y divide-border/70 border-y border-border/70 text-sm leading-6">
          {details.map(([label, value]) => (
            <div className="grid gap-x-5 gap-y-1 py-3 sm:grid-cols-[7.5rem_1fr]" key={String(label)}>
              <dt className="font-medium text-muted-foreground">{label}</dt>
              <dd className="text-foreground [overflow-wrap:anywhere]">
                {Array.isArray(value) ? label === 'Công nghệ' ? (
                  <div className="flex flex-wrap gap-2">
                    {value.map((tech, i) => <Badge variant="secondary" key={i}>{tech}</Badge>)}
                  </div>
                ) : (
                  <ul className="list-disc pl-4 marker:text-primary">
                    {value.map((goal, i) => <li key={i}>{goal}</li>)}
                  </ul>
                ) : value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </motion.section>
  )
}

const labels = {
  UPLOADED: 'Đã tải lên, đang chờ xử lý',
  PROCESSING: 'Đang xử lý tài liệu…',
  READY: 'Tài liệu đã sẵn sàng',
  FAILED: 'Xử lý thất bại. Hãy chọn lại tài liệu.',
}

interface Props {
  api: Api
  id: string
  busy: boolean
  blocked?: boolean
  selection?: { title: string; file: string }
  confirmed: boolean
  onConfirm: (value: boolean) => void
  onStart: () => void
  onReplace: () => void
  onReadyChange?: (ready: boolean) => void
}

export function DocumentPreview({
  api,
  id,
  busy,
  blocked = false,
  selection,
  confirmed,
  onConfirm,
  onStart,
  onReplace,
  onReadyChange,
}: Props) {
  const review = useRef<HTMLDivElement>(null)
  const [info, setInfo] = useState<DocumentInfo>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const httpMode = isHttpApiMode()
    const intervalMs = httpMode ? HTTP_POLL_INTERVAL_MS : MOCK_POLL_INTERVAL_MS
    let remaining = httpMode ? HTTP_POLL_MAX_ATTEMPTS : MOCK_POLL_MAX_ATTEMPTS
    let timer = setTimeout(poll, 0)
    async function poll() {
      try {
        const result = await api.getDocumentStatus(id, signal)
        if (signal.aborted) return
        if (result.thesis_id.toLowerCase() !== id.toLowerCase()) throw new Error()
        setInfo(result)
        onReadyChange?.(result.status === 'READY')
        if (result.status === 'READY' || result.status === 'FAILED') return
        if (--remaining > 0) timer = setTimeout(poll, intervalMs)
        else setError('Quá thời gian chờ xử lý. Hãy kiểm tra lại trạng thái.')
      } catch (e) {
        if (!signal.aborted) setError(uploadError(e, 'Không thể kiểm tra trạng thái tài liệu.'))
      }
    }
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [api, id, attempt, onReadyChange])

  const ready = info?.status === 'READY'
  const failed = info?.status === 'FAILED'
  const Icon = ready ? CheckCircle2 : failed || error ? CircleAlert : LoaderCircle

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.25, ease: EDITORIAL_EASE }}
    >
      <div ref={review} tabIndex={-1} className="mb-5 flex items-start gap-3 rounded-sm bg-background p-4">
        <FileText size={21} className="text-primary" aria-hidden="true" />
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 className="font-semibold leading-snug">{selection?.title || 'Tài liệu đã tải lên'}</h3>
          {selection && <p className="mt-1 text-xs leading-5 text-muted-foreground">{selection.file}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p
          role="status"
          className={
            'flex items-center gap-2.5 text-sm font-semibold ' +
            (ready ? 'text-emerald-800 dark:text-emerald-400' : failed ? 'text-primary' : 'text-foreground')
          }
        >
          <Icon className={!ready && !failed && !error ? "motion-safe:animate-spin" : undefined} size={19} aria-hidden="true" />
          <span>{error ? 'Chưa xác định được trạng thái' : info ? labels[info.status] : 'Đang kiểm tra tài liệu…'}</span>
        </p>
        <span className="font-mono text-[11px] text-muted-foreground">
          ID {id.slice(0, 8)}
        </span>
      </div>

      {error && (
        <div className="mt-4 rounded-sm border border-primary/30 bg-background p-4 text-sm">
          <p role="alert" className="font-medium text-primary">
            {error}
          </p>
          <Button
            className="mt-3"
            onClick={() => {
              setError('')
              setAttempt(n => n + 1)
            }}
          >
            Kiểm tra lại
          </Button>
        </div>
      )}

      {ready && (
        <>
          <Context info={info} />
          <div className="mt-5 rounded-sm border border-border bg-background p-4">
            <label className="flex cursor-pointer items-start gap-3 text-sm font-semibold leading-6">
              <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-btn-primary"
                checked={confirmed} disabled={busy} onChange={event => onConfirm(event.target.checked)} />
              Tôi xác nhận đề tài cho phiên luyện tập
            </label>
            <p className="mt-1 pl-8 text-xs leading-5 text-muted-foreground">
              {info.domain_context
                ? (isHttpApiMode() ? 'Phiên này sử dụng ngữ cảnh luận văn ở trên.' : 'Phiên này sử dụng thông tin mẫu ở trên.')
                : 'Chưa có dữ liệu chuyên ngành. Phiên này chỉ dùng câu hỏi mẫu.'}
            </p>
            {confirmed && (
              <button type="button" disabled={busy} className="editorial-link mt-2 ml-8 text-sm font-medium text-primary"
                onClick={() => {
                  onConfirm(false)
                  review.current?.focus({ preventScroll: true })
                  review.current?.scrollIntoView({ block: 'start' })
                }}>
                Quay lại kiểm tra
              </button>
            )}
          </div>
        </>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Button
          className="border border-border-strong bg-background text-foreground enabled:hover:bg-muted"
          disabled={busy}
          onClick={onReplace}
        >
          Chọn tài liệu khác
        </Button>
        <Button loading={busy} disabled={blocked || !ready || !confirmed} onClick={onStart} className="px-5">
          <span>{busy ? 'Đang tạo phiên…' : 'Bắt đầu phản biện'}</span>
          {!busy && <ArrowRight
            size={16}
            aria-hidden="true"
            className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
          />}
        </Button>
      </div>
    </motion.div>
  )
}

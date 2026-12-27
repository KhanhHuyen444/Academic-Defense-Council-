import { useEffect, useState } from 'react'
import { ArrowRight, CheckCircle2, CircleAlert, Clock3 } from 'lucide-react'
import { motion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { Button } from '@/components/ui/button'
import type { Api, DocumentInfo } from '@/services/api'
import { uploadError } from './uploadErrors'

function Context({ info }: { info: DocumentInfo }) {
  const context = info.domain_context
  const details = [
    ['Lĩnh vực', context?.field],
    ['Chủ đề', context?.topic],
    ['Công nghệ', context?.technologies.filter(t => t.trim()).join(', ')],
    ['Phương pháp', context?.methodology],
    ['Mục tiêu', context?.key_objectives.filter(t => t.trim()).join(' · ')],
    ['Tóm tắt', context?.summary],
    ['Số trang', info.total_pages?.toString()],
  ].filter(([, value]) => value?.trim())

  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: EDITORIAL_EASE }}
      className="mt-6 border-t border-border pt-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold tracking-tight text-foreground">Thông tin luận văn</h3>
      </div>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Dữ liệu DEMO minh họa, không trích xuất từ tệp PDF.
      </p>
      {!context && <p className="mt-4 text-sm text-foreground">Chưa có thông tin chuyên ngành.</p>}
      {context && !details.length && (
        <p className="mt-4 text-sm text-foreground">Chưa có thông tin chi tiết.</p>
      )}
      {!!details.length && (
        <dl className="mt-5 divide-y divide-border/70 border-y border-border/70 text-sm leading-6">
          {details.map(([label, value]) => (
            <div className="grid gap-x-5 gap-y-1 py-3 sm:grid-cols-[7.5rem_1fr]" key={label}>
              <dt className="font-medium text-muted-foreground">{label}</dt>
              <dd className="text-foreground [overflow-wrap:anywhere]">{value}</dd>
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
  onStart: () => void
  onReplace: () => void
  onReadyChange?: (ready: boolean) => void
}

export function DocumentPreview({
  api,
  id,
  busy,
  onStart,
  onReplace,
  onReadyChange,
}: Props) {
  const [info, setInfo] = useState<DocumentInfo>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    let remaining = 25
    let timer = setTimeout(poll, 0)
    async function poll() {
      try {
        const result = await api.getDocumentStatus(id)
        if (!active) return
        if (result.thesis_id !== id) throw new Error()
        setInfo(result)
        onReadyChange?.(result.status === 'READY')
        if (result.status === 'READY' || result.status === 'FAILED') return
        if (--remaining > 0) timer = setTimeout(poll, 600)
        else setError('Quá thời gian chờ xử lý. Hãy kiểm tra lại trạng thái.')
      } catch (e) {
        if (active) setError(uploadError(e, 'Không thể kiểm tra trạng thái tài liệu.'))
      }
    }
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, id, attempt, onReadyChange])

  const ready = info?.status === 'READY'
  const failed = info?.status === 'FAILED'
  const Icon = ready ? CheckCircle2 : failed ? CircleAlert : Clock3

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.25, ease: EDITORIAL_EASE }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p
          role="status"
          className={
            'flex items-center gap-2.5 text-sm font-semibold ' +
            (ready ? 'text-emerald-800 dark:text-emerald-400' : failed ? 'text-primary' : 'text-foreground')
          }
        >
          <Icon size={19} aria-hidden="true" />
          <span>{info ? labels[info.status] : 'Đang kiểm tra tài liệu…'}</span>
        </p>
        <span className="font-mono text-[11px] text-muted-foreground">
          ID {id.slice(0, 8)}
        </span>
      </div>

      {error && (
        <div className="mt-4 rounded-sm border border-primary/30 bg-[#FAF0F1] p-4 text-sm dark:bg-[#3A161D]">
          <p role="alert" className="font-medium text-primary">
            {error}
          </p>
          <Button
            className="mt-3 bg-foreground text-primary-foreground enabled:hover:bg-foreground/90"
            onClick={() => {
              setError('')
              setAttempt(n => n + 1)
            }}
          >
            Kiểm tra lại
          </Button>
        </div>
      )}

      {ready && <Context info={info} />}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Button
          className="border border-border-strong bg-background text-foreground enabled:hover:bg-muted"
          disabled={busy}
          onClick={onReplace}
        >
          Chọn tài liệu khác
        </Button>
        <Button disabled={!ready || busy} onClick={onStart} className="px-5">
          <span>{busy ? 'Đang tạo phiên…' : 'Bắt đầu phản biện'}</span>
          <ArrowRight
            size={16}
            aria-hidden="true"
            className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
          />
        </Button>
      </div>
    </motion.div>
  )
}

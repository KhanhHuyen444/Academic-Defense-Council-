import { useEffect, useState } from 'react'
import { ArrowRight, CheckCircle2, Clock3, CircleAlert } from 'lucide-react'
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
    <section className="mt-5 border-t pt-5">
      <h2 className="text-lg font-semibold">Thông tin luận văn</h2>
      <p className="mt-1 text-sm text-muted-foreground">Dữ liệu DEMO minh họa, không trích xuất từ tệp PDF.</p>
      {!context && <p className="mt-4 text-sm">Chưa có thông tin chuyên ngành.</p>}
      {context && !details.length && <p className="mt-4 text-sm">Chưa có thông tin chi tiết.</p>}
      <dl className="mt-4 space-y-3 text-sm leading-6">
        {details.map(([label, value]) => (
          <div className="grid gap-x-4 sm:grid-cols-[7rem_1fr]" key={label}>
            <dt className="font-medium text-muted-foreground">{label}</dt>
            <dd className="[overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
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
}

export function DocumentPreview({ api, id, busy, onStart, onReplace }: Props) {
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
        if (result.status === 'READY' || result.status === 'FAILED') return
        if (--remaining > 0) timer = setTimeout(poll, 600)
        else setError('Quá thời gian chờ xử lý. Hãy kiểm tra lại trạng thái.')
      } catch (e) {
        if (active) setError(uploadError(e, 'Không thể kiểm tra trạng thái tài liệu.'))
      }
    }
    return () => { active = false; clearTimeout(timer) }
  }, [api, id, attempt])

  const ready = info?.status === 'READY'
  const failed = info?.status === 'FAILED'
  const Icon = ready ? CheckCircle2 : failed ? CircleAlert : Clock3
  return (
    <>
      <p role="status" className={'flex items-center gap-2 font-semibold ' +
        (ready ? 'text-emerald-700' : failed ? 'text-red-700' : 'text-primary')}>
        <Icon size={20} aria-hidden />{info ? labels[info.status] : 'Đang kiểm tra tài liệu…'}
      </p>
      {error && (
        <div className="mt-4 text-sm">
          <p role="alert" className="text-red-700">{error}</p>
          <Button className="mt-2" onClick={() => { setError(''); setAttempt(n => n + 1) }}>Kiểm tra lại</Button>
        </div>
      )}
      {ready && <Context info={info} />}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t pt-5">
        <Button className="border bg-white text-primary enabled:hover:bg-muted" disabled={busy} onClick={onReplace}>
          Chọn tài liệu khác
        </Button>
        <Button disabled={!ready || busy} onClick={onStart}>
          {busy ? 'Đang tạo phiên…' : 'Bắt đầu phản biện'}<ArrowRight size={16} aria-hidden />
        </Button>
      </div>
    </>
  )
}

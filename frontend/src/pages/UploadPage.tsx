import { useLayoutEffect, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { CloudUpload, FileText, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useRole } from '@/context/RoleContext'
import { createApi } from '@/services/api'
import { DocumentPreview } from './upload/DocumentPreview'
import { RecentSessions } from './upload/RecentSessions'
import { uploadError } from './upload/uploadErrors'

const currentKey = 'adc.demo.upload.thesis_id'

function restore() {
  try { return sessionStorage.getItem(currentKey) } catch { return null }
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' byte'
  return bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 / 1024).toFixed(2) + ' MiB'
}

export function UploadPage() {
  const { role } = useRole()
  return role === 'STUDENT' ? <StudentUpload /> : <Navigate to="/lecturer" replace />
}

function StudentUpload() {
  const { role } = useRole()
  const navigate = useNavigate()
  const picker = useRef<HTMLInputElement>(null)
  const locked = useRef(false)
  const [client] = useState(() => {
    // The mock checks this getter again before each write, even after navigation.
    let active = true
    const api = createApi(() => {
      if (!active) throw new DOMException('Trang đã đóng', 'AbortError')
      return role
    })
    return { api,
      active: () => active, setActive: (value: boolean) => { active = value } }
  })
  useLayoutEffect(() => {
    client.setActive(true)
    return () => client.setActive(false)
  }, [client])
  const [id, setId] = useState(restore)
  const [file, setFile] = useState<File>()
  const [title, setTitle] = useState('')
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')

  function select(files: FileList | null) {
    if (locked.current || !files?.length) return
    const candidate = files[0]
    let issue = ''
    if (files.length !== 1) issue = 'Mỗi lần chỉ chọn một tệp PDF.'
    else if (!/\.pdf$/i.test(candidate.name) || candidate.type !== 'application/pdf') issue = 'Hãy chọn tệp PDF hợp lệ.'
    else if (!candidate.size) issue = 'Tệp PDF rỗng. Hãy chọn tệp khác.'
    else if (candidate.size > 20 * 1024 * 1024) issue = 'Tệp vượt quá 20 MiB. Hãy chọn tệp nhỏ hơn.'
    setError(issue)
    setFile(issue ? undefined : candidate)
  }

  function remember(next: string | null) {
    setId(next)
    setFile(undefined)
    setTitle('')
    setError('')
    try {
      if (next) sessionStorage.setItem(currentKey, next)
      else sessionStorage.removeItem(currentKey)
    } catch {
      setError('Không thể lưu lựa chọn trong thẻ này. Tải lại trang có thể làm mất lựa chọn.')
    }
  }

  async function perform(operation: 'upload' | 'start') {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setProgress(0)
    try {
      if (operation === 'upload' && file) {
        const result = await client.api.uploadDocument({ file, title }, value => {
          if (client.active()) setProgress(value)
        })
        if (client.active()) remember(result.thesis_id)
      } else if (operation === 'start' && id) {
        const result = await client.api.createSession({ thesis_id: id })
        if (client.active()) navigate('/defense/' + result.session_id)
      }
    } catch (e) {
      if (client.active()) setError(uploadError(e, operation === 'upload'
        ? 'Tải lên thất bại. Hãy thử lại.' : 'Không thể tạo phiên phản biện. Hãy thử lại.'))
    } finally {
      locked.current = false
      if (client.active()) setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">Tài liệu bảo vệ</h1>
        <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">DEMO</span>
      </div>
      <p className="mt-3 leading-7 text-muted-foreground">Tải lên luận văn, kiểm tra thông tin mẫu và bắt đầu phiên phản biện.</p>
      <div className="mt-8 grid items-start gap-6 md:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <Card className="min-w-0 p-5 sm:p-7">
          {id ? (
            <DocumentPreview key={id} api={client.api} id={id} busy={busy}
              onStart={() => perform('start')} onReplace={() => remember(null)} />
          ) : (
            <form onSubmit={event => { event.preventDefault(); if (file) void perform('upload') }}>
              <h2 className="text-lg font-semibold">Tải lên luận văn</h2>
              <input hidden ref={picker} type="file" accept=".pdf,application/pdf" disabled={busy}
                aria-label="Tệp luận văn PDF" onChange={event => {
                  select(event.target.files)
                  event.target.value = ''
                }} />
              <div onDragOver={e => { e.preventDefault(); if (!busy) setDrag(true) }}
                onDragLeave={() => setDrag(false)}
                onDrop={e => { e.preventDefault(); setDrag(false); select(e.dataTransfer.files) }}
                className={'mt-5 flex flex-col items-center rounded-lg border border-dashed px-4 py-7 text-center ' +
                  (drag ? 'border-blue-600 bg-blue-50' : 'border-slate-300 bg-background')}>
                {file ? <>
                  <FileText size={32} aria-hidden />
                  <p className="mt-3 max-w-full text-sm font-semibold [overflow-wrap:anywhere]">{file.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{size(file.size)}</p>
                </> : <>
                  <CloudUpload size={38} strokeWidth={1.5} className="text-slate-600" aria-hidden />
                  <p className="mt-3 font-medium">Kéo thả tệp PDF vào đây</p>
                  <p className="mt-1 text-sm text-muted-foreground">Một tệp duy nhất · Tối đa 20 MiB</p>
                </>}
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Button className="border bg-white text-primary enabled:hover:bg-muted" disabled={busy}
                    onClick={() => picker.current?.click()}>{file ? 'Đổi tệp' : 'Chọn tệp PDF'}</Button>
                  {file && <Button className="bg-transparent text-red-700 enabled:hover:bg-red-50" disabled={busy}
                    onClick={() => { setFile(undefined); setError('') }}><X size={16} aria-hidden />Bỏ tệp</Button>}
                </div>
              </div>
              <label className="mt-5 block text-sm font-medium" htmlFor="thesis-title">Tiêu đề luận văn</label>
              <input id="thesis-title" disabled={busy} value={title} aria-required="true"
                onChange={e => setTitle(e.target.value)} placeholder="Nhập tiêu đề luận văn"
                className="mt-2 w-full rounded-md border border-slate-300 px-3 py-2.5 text-sm disabled:bg-muted" />
              {busy && <div className="mt-4">
                <label htmlFor="upload-progress" className="text-sm">Đang tải lên · {progress}%</label>
                <progress className="block w-full accent-slate-900" id="upload-progress" value={progress} max={100} />
              </div>}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs leading-5 text-muted-foreground">Tệp PDF chỉ được kiểm tra trên thiết bị này.</p>
                <Button type="submit" disabled={!file || busy}><Upload size={16} aria-hidden />{busy ? 'Đang tải…' : 'Tải lên'}</Button>
              </div>
            </form>
          )}
          {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
        </Card>
        <RecentSessions api={client.api} />
      </div>
    </div>
  )
}

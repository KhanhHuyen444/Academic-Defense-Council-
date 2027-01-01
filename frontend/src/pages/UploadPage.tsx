import { rememberTitle } from './upload/thesisTitle'
import { Input } from '@/components/ui/input'
import { useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { FileText, Upload, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE, ScrollReveal } from '@/components/motion/EditorialMotion'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useRole } from '@/context/RoleContext'
import { createApi, isHttpApiMode } from '@/services/api'
import { CreationError } from '@/services/apiError'
import { uuid } from '@/services/reviewApi.validation'
import { cn } from '@/lib/utils'
import { CouncilOverviewStrip } from './home/CouncilOverviewStrip'
import { StudentHero } from './home/StudentHero'
import { DocumentPreview } from './upload/DocumentPreview'
import { RecentSessions } from './upload/RecentSessions'
import { uploadError } from './upload/uploadErrors'

const currentKey = isHttpApiMode() ? 'adc.http.upload.thesis_id' : 'adc.demo.upload.thesis_id'
type Operation = 'upload' | 'start'
const pendingKey = 'adc.http.upload.unconfirmed'

// Save only the operation name. An interrupted tab cannot infer the new resource ID.
function pendingOperation(): Operation | null {
  if (!isHttpApiMode()) return null
  try {
    const value = sessionStorage.getItem(pendingKey)
    return value === 'start' || value === 'upload' ? value : null
  } catch { return null }
}

function markPending(operation: Operation | null) {
  if (!isHttpApiMode()) return
  try {
    if (operation) sessionStorage.setItem(pendingKey, operation)
    else sessionStorage.removeItem(pendingKey)
  } catch { /* The live form is also guarded when session storage is unavailable. */ }
}

function restore() {
  try {
    const value = sessionStorage.getItem(currentKey)
    return isHttpApiMode() && !uuid(value) ? null : value
  } catch {
    return null
  }
}

const selectionKey = currentKey + '.selection'

function restoreSelection(id: string | null) {
  try {
    const item = JSON.parse(sessionStorage.getItem(selectionKey) ?? 'null')
    if (id && item?.id === id && typeof item.title === 'string' && typeof item.file === 'string')
      return { title: String(item.title), file: String(item.file) }
  } catch {
    // The document can still be retrieved without the local display metadata.
  }
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' byte'
  return bytes < 1024 * 1024
    ? (bytes / 1024).toFixed(1) + ' KiB'
    : (bytes / 1024 / 1024).toFixed(2) + ' MiB'
}

export function UploadPage() {
  const { role } = useRole()
  return role === 'STUDENT' ? <StudentUpload /> : <Navigate to="/lecturer" replace />
}

function StudentUpload() {
  const { role } = useRole()
  const navigate = useNavigate()
  const picker = useRef<HTMLInputElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const locked = useRef(false)
  const request = useRef<AbortController | null>(null)
  const [uncertain, setUncertain] = useState(pendingOperation)
  const [client] = useState(() => {
    // The mock checks this getter again before each write, even after navigation.
    let active = true
    const api = createApi(() => {
      if (!active) throw new DOMException('Trang đã đóng', 'AbortError')
      return role
    }, { onCreationStart: action => markPending(action === 'upload' ? 'upload' : 'start') })
    return {
      api,
      active: () => active,
      setActive: (value: boolean) => {
        active = value
      },
    }
  })

  useLayoutEffect(() => {
    client.setActive(true)
    return () => {
      client.setActive(false)
      request.current?.abort()
    }
  }, [client])

  useLayoutEffect(() => {
    if (window.location.hash === '#tai-lieu-luyen-tap') {
      workspaceRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' })
    }
  }, [])

  const [id, setId] = useState(restore)
  const [selection, setSelection] = useState(() => restoreSelection(id))
  const [confirmed, setConfirmed] = useState(false)
  const [readyDoc, setReadyDoc] = useState(false)
  const [file, setFile] = useState<File>()
  const [title, setTitle] = useState('')
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [highlightWorkspace, setHighlightWorkspace] = useState(false)
  const reduced = useReducedMotion()

  function select(files: FileList | null) {
    if (locked.current || !files?.length) return
    const candidate = files[0]
    let issue = ''
    if (files.length !== 1) issue = 'Mỗi lần chỉ chọn một tệp PDF.'
    else if (!/\.pdf$/i.test(candidate.name) || candidate.type !== 'application/pdf')
      issue = 'Hãy chọn tệp PDF hợp lệ.'
    else if (!candidate.size) issue = 'Tệp PDF rỗng. Hãy chọn tệp khác.'
    else if (candidate.size > 20 * 1024 * 1024) issue = 'Tệp vượt quá 20 MiB. Hãy chọn tệp nhỏ hơn.'
    setError(issue)
    setFile(issue ? undefined : candidate)
  }

  function remember(next: string | null) {
    const selected = next && file ? { title: title.trim(), file: file.name + ' · ' + size(file.size) } : undefined
    if (id) rememberTitle(id, selection?.title)
    setSelection(selected)
    setConfirmed(false)
    setId(next)
    setReadyDoc(false)
    setFile(undefined)
    setTitle('')
    setError('')
    try {
      if (next) sessionStorage.setItem(currentKey, next)
      else sessionStorage.removeItem(currentKey)
      if (selected) sessionStorage.setItem(selectionKey, JSON.stringify({ id: next, ...selected }))
      else sessionStorage.removeItem(selectionKey)
    } catch {
      setError('Không thể lưu lựa chọn trong thẻ này. Tải lại trang có thể làm mất lựa chọn.')
    }
  }

  async function perform(operation: Operation) {
    if (!client.active() || locked.current || uncertain || busy ||
      (operation === 'upload' ? !file || !!id : !id || !readyDoc || !confirmed)) return
    locked.current = true
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    setProgress(0)
    try {
      if (operation === 'upload' && file) {
        const result = await client.api.uploadDocument({ file, title }, value => {
          if (client.active()) setProgress(value)
        }, controller.signal)
        if (client.active()) {
          markPending(null)
          remember(result.thesis_id)
        }
      } else if (operation === 'start' && id) {
        const result = await client.api.createSession({ thesis_id: id }, controller.signal)
        if (client.active()) {
          markPending(null)
          rememberTitle(id, selection?.title)
          // Back can cancel the route transition before this form unmounts.
          // Require fresh confirmation for any subsequent session.
          setConfirmed(false)
          navigate('/defense/' + result.session_id)
        }
      }
    } catch (e) {
      if (!client.active()) return
      if (e instanceof CreationError) {
        setUncertain(operation)
        if (operation === 'start') setConfirmed(false)
        return
      }
      markPending(null)
      setError(uploadError(e, operation === 'upload'
        ? 'Tải lên thất bại. Hãy thử lại.'
        : 'Không thể tạo phiên phản biện. Hãy thử lại.'))
    } finally {
      request.current = null
      locked.current = false
      if (client.active()) setBusy(false)
    }
  }

  function handleStartPractice() {
    workspaceRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
    setHighlightWorkspace(true)
    setTimeout(() => setHighlightWorkspace(false), 650)
    if (!id) {
      setTimeout(() => titleInputRef.current?.focus({ preventScroll: true }), 260)
    }
  }

  function handleJumpToHistory() {
    navigate('/history')
  }

  return (
    <div className="space-y-0">
      <StudentHero
        hasReadyDocument={readyDoc}
        onStartPractice={handleStartPractice}
        onJumpToHistory={handleJumpToHistory}
      />

      <ScrollReveal
        ref={workspaceRef}
        id="tai-lieu-luyen-tap"
        aria-labelledby="workspace-heading"
        className="scroll-mt-8 pt-12 sm:pt-16"
      >
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.14em] uppercase text-primary">
              Hồ sơ bảo vệ & Phiên làm việc
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <h2
                id="workspace-heading"
                className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl"
              >
                Tài liệu bảo vệ
              </h2>
              {!isHttpApiMode() && (
                <span className="rounded-sm border border-border-strong bg-card px-2 py-0.5 text-[11px] font-semibold tracking-wider text-burgundy">
                  DEMO
                </span>
              )}
            </div>
          </div>
          <p className="max-w-md text-sm leading-6 text-muted-foreground">
            {isHttpApiMode()
              ? 'Tải lên luận văn PDF, kiểm tra ngữ cảnh chuyên ngành rồi xác nhận đề tài để bắt đầu phản biện.'
              : 'Tải lên luận văn, kiểm tra thông tin mẫu rồi xác nhận đề tài để bắt đầu. Bạn cũng có thể tiếp tục phiên gần đây.'}
          </p>
        </div>

        <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] lg:gap-10">
          <motion.div
            layout
            animate={
              highlightWorkspace && !reduced
                ? { scale: [1, 1.01, 1] }
                : { scale: 1 }
            }
            transition={{ duration: 0.4, ease: EDITORIAL_EASE }}
            className="min-w-0"
          >
            <Card
              className={cn(
                'min-w-0 border-t-2 border-t-primary p-4 transition-colors duration-300 sm:p-8',
                highlightWorkspace && 'border-primary',
              )}
            >
              <ol aria-label="Tiến trình chuẩn bị" className="mb-6 grid grid-cols-3 gap-2 text-xs font-medium">
                {['Tải PDF', 'Kiểm tra', 'Xác nhận'].map((label, index) => {
                  const current = !id ? 0 : confirmed ? 2 : 1
                  return (
                    <li key={label} aria-current={current === index ? 'step' : undefined}
                      className={cn('border-t-2 pt-2.5 transition-colors', index <= current
                        ? 'border-primary text-burgundy' : 'border-border text-muted-foreground')}>
                      <span className="editorial-numeric mr-2 hidden sm:inline">0{index + 1}</span>{label}
                    </li>
                  )
                })}
              </ol>
              <AnimatePresence mode="wait" initial={false}>
                {id ? (
                  <DocumentPreview
                    key={id}
                    api={client.api}
                    id={id}
                    busy={busy}
                    blocked={!!uncertain}
                    selection={selection}
                    confirmed={confirmed}
                    onConfirm={value => {
                      setConfirmed(value)
                      setError('')
                    }}
                    onStart={() => perform('start')}
                    onReplace={() => remember(null)}
                    onReadyChange={setReadyDoc}
                  />
                ) : (
                  <motion.form
                    key="upload-form"
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.25, ease: EDITORIAL_EASE }}
                    onSubmit={event => {
                      event.preventDefault()
                      if (file) void perform('upload')
                    }}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-lg font-semibold tracking-tight text-foreground">
                        Tải lên luận văn
                      </h3>
                      <span className="text-xs font-medium text-muted-foreground">
                        Định dạng PDF · Tối đa 20 MiB
                      </span>
                    </div>

                    <input
                      hidden
                      ref={picker}
                      type="file"
                      accept=".pdf,application/pdf"
                      disabled={busy}
                      aria-label="Tệp luận văn PDF"
                      onChange={event => {
                        select(event.target.files)
                        event.target.value = ''
                      }}
                    />

                    <div
                      onDragOver={e => {
                        e.preventDefault()
                        if (!busy) setDrag(true)
                      }}
                      onDragLeave={() => setDrag(false)}
                      onDrop={e => {
                        e.preventDefault()
                        setDrag(false)
                        select(e.dataTransfer.files)
                      }}
                      className={cn(
                        'mt-5 rounded-sm border p-1.5 transition-colors duration-200',
                        drag
                          ? 'border-primary bg-primary/10'
                          : 'border-border-strong bg-background hover:border-foreground/45',
                      )}
                    >
                      <div
                        className={cn(
                          'flex flex-col items-center rounded-[2px] border border-dashed px-4 py-8 text-center transition-colors duration-200 sm:px-6',
                          drag ? 'border-primary/70' : 'border-border',
                        )}
                      >
                        {file ? (
                          <div className="w-full max-w-md rounded-sm border border-border bg-card px-4 py-3.5 text-left">
                            <div className="flex items-start gap-3">
                              <span
                                aria-hidden="true"
                                className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-sm bg-muted text-primary"
                              >
                                <FileText size={19} strokeWidth={1.65} />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-semibold tracking-[0.06em] uppercase text-muted-foreground">
                                    Bản thảo đã chọn
                                  </span>
                                  <span className="rounded-sm bg-status-success-soft px-2 py-0.5 text-[11px] font-semibold text-status-success">
                                    Sẵn sàng tải lên
                                  </span>
                                </div>
                                <p className="mt-1 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
                                  {file.name}
                                </p>
                                <p className="editorial-numeric mt-0.5 text-xs font-medium text-muted-foreground">
                                  {size(file.size)}
                                </p>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            <Upload size={26} strokeWidth={1.6} className="text-burgundy" aria-hidden="true" />
                            <p className="mt-3 text-sm font-semibold text-foreground">
                              Kéo thả tệp PDF vào đây
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              Hoặc chọn một tệp từ thiết bị
                            </p>
                          </>
                        )}

                        <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                          <Button
                            className="border border-border-strong bg-card text-foreground enabled:hover:bg-muted"
                            disabled={busy}
                            onClick={() => picker.current?.click()}
                          >
                            {file ? 'Đổi tệp' : 'Chọn tệp PDF'}
                          </Button>
                          {file && (
                            <Button
                              className="border border-transparent bg-transparent text-primary enabled:hover:bg-primary/10"
                              disabled={busy}
                              onClick={() => {
                                setFile(undefined)
                                setError('')
                              }}
                            >
                              <X size={15} aria-hidden="true" />
                              <span>Bỏ tệp</span>
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-6">
                      <label
                        className="block text-sm font-semibold text-foreground"
                        htmlFor="thesis-title"
                      >
                        Tiêu đề luận văn
                      </label>
                      <Input
                        ref={titleInputRef}
                        id="thesis-title"
                        disabled={busy}
                        value={title}
                        aria-required="true"
                        onChange={e => { setTitle(e.target.value); setError('') }}
                        placeholder="Ví dụ: Thiết kế hệ thống hỗ trợ tra cứu học liệu thông minh"
                        aria-describedby="title-hint"
                        className="mt-2"
                      />
                      <p id="title-hint" className="editorial-numeric mt-2 text-xs text-muted-foreground">Bắt buộc · {[...title.trim()].length} / 255 ký tự</p>
                    </div>

                    {busy && (
                      <div className="mt-5 space-y-2">
                        <div className="flex items-center justify-between text-xs font-medium text-foreground">
                          <label htmlFor="upload-progress" className="editorial-numeric">Đang tải lên · {progress}%</label>
                        </div>
                        <progress
                          className="editorial-progress block w-full"
                          id="upload-progress"
                          value={progress}
                          max={100}
                        />
                      </div>
                    )}

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5">
                      <p className="text-xs leading-5 text-muted-foreground">
                        {isHttpApiMode()
                          ? 'Tệp PDF được xử lý trên máy chủ để trích xuất ngữ cảnh và bằng chứng phản biện.'
                          : 'Tệp PDF chỉ được kiểm tra cục bộ trên thiết bị này.'}
                      </p>
                      <Button type="submit" disabled={!file || !!uncertain} loading={busy} className="px-5">
                        {!busy && <Upload size={15} aria-hidden="true" />}
                        <span>{busy ? 'Đang tải…' : 'Tải lên'}</span>
                      </Button>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {uncertain && (
                <div className="mt-4 rounded-sm border-l-2 border-status-warning bg-status-warning-soft p-3 text-sm">
                  <p role="alert" className="font-medium leading-6">
                    {uncertain === 'upload'
                      ? 'Chưa thể xác nhận tài liệu đã được tải lên. Vui lòng kiểm tra với quản trị viên trước khi tải lại để tránh trùng lặp.'
                      : 'Chưa thể xác nhận phiên phản biện đã được tạo. Hãy kiểm tra lịch sử phiên trước khi tạo lại.'}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    {uncertain === 'start' && <Link className="editorial-link font-semibold text-primary" to="/history">Xem lịch sử phiên</Link>}
                    <Button className="h-auto whitespace-normal" onClick={() => {
                      markPending(null)
                      setUncertain(null)
                      setConfirmed(false)
                    }}>Tôi đã kiểm tra</Button>
                  </div>
                </div>
              )}
              {error && (
                <p role="alert" className="mt-4 rounded-sm border-l-2 border-status-danger bg-status-danger-soft p-3 text-sm font-medium text-status-danger">
                  {error}
                </p>
              )}
            </Card>
          </motion.div>

          <RecentSessions api={client.api} />
        </div>
      </ScrollReveal>

      <CouncilOverviewStrip />
    </div>
  )
}

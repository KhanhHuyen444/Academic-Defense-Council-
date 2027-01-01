import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ApiError, createApi, isHttpApiMode, type Answer, type Transcript } from '@/services/api'
import { afterSubmit, extendsHistory, sameId, sameSession, savedAnswer, submitted, validHistory } from '@/services/defenseRecovery'
import { uuid, validAnswer } from '@/services/mockStorage'

const messages = new Map(Object.entries({
  INVALID_SESSION_ID: 'Mã phiên không hợp lệ.',
  SESSION_NOT_FOUND: 'Không tìm thấy phiên phản biện trong thẻ trình duyệt này.',
  INVALID_USER: 'Bạn cần đăng nhập để xem phiên.',
  NOT_AUTHORIZED: 'Bạn không có quyền truy cập phiên này.',
  INVALID_ANSWER: 'Câu trả lời không hợp lệ.',
  TURN_NOT_FOUND: 'Không tìm thấy lượt hỏi.',
  TURN_CONFLICT: 'Lượt hỏi đã thay đổi.',
  TURN_ALREADY_ANSWERED: 'Câu hỏi này đã được trả lời.',
  SESSION_COMPLETED: 'Phiên đã kết thúc.',
  SESSION_FAILED_SYSTEM: 'Phiên đã dừng do lỗi hệ thống.',
  QUESTION_PROVIDER_ERROR: 'Không nhận được câu hỏi hợp lệ.',
  QUESTION_PROVIDER_TIMEOUT: 'Đã hết thời gian chờ câu hỏi.',
  QUESTION_PROVIDER_UNAVAILABLE: 'Dịch vụ tạo câu hỏi tạm thời không khả dụng.',
  SERVICE_UNAVAILABLE: 'Dịch vụ tạm thời không khả dụng.',
  INTERNAL_ERROR: 'Không thể đọc hoặc lưu dữ liệu phiên trên trình duyệt.',
  SESSION_COMMIT_UNKNOWN: 'Chưa rõ kết quả lưu. Hãy kiểm tra lịch sử trước khi thao tác tiếp.',
}))

function codeOf(error: unknown): string {
  return error instanceof ApiError ? error.error.code : 'SESSION_COMMIT_UNKNOWN'
}
function message(code: string) {
  if (isHttpApiMode()) {
    if (code === 'SESSION_NOT_FOUND') return 'Không tìm thấy phiên phản biện.'
    if (code === 'INTERNAL_ERROR') return 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại.'
  }
  return messages.get(code) ?? 'Không thể thực hiện thao tác với phiên này.'
}

const blank = { text: '', voice: false }
type Attempt = { before: Transcript; draft: typeof blank; answer?: Answer }
// Survive route changes while a write is unresolved. Never persist answers to browser storage.
const unresolved = new Map<string, Attempt>()

function pendingTurn(data: Transcript) {
  const id = data.current_turn_id
  return id ? data.turns.find(t => t.turn_id.toLowerCase() === id.toLowerCase()) : undefined
}

function outcome(attempt: Attempt, latest: Transcript) {
  const { before, answer } = attempt
  if (!extendsHistory(before, latest)) return 'invalid'
  if (!answer) return latest.status === 'ACTIVE' ? 'waiting' : 'terminal'
  if (savedAnswer(before, latest, answer)) return 'saved'
  if (latest.status !== 'ACTIVE') return 'terminal'
  return latest.current_turn_id && sameId(latest.current_turn_id, answer.turn_id) ? 'waiting' : 'conflict'
}

export function useDefense(id: string) {
  const http = isHttpApiMode()
  const key = id.toLowerCase()
  const [client] = useState(() => {
    let active = false
    const api = createApi(() => active ? 'STUDENT' : 'LECTURER')
    let firstRead: Promise<Transcript> | undefined
    return { api,
      load: () => firstRead ??= api.getSession(id),
      activate(value: boolean) { active = value }, live: () => active }
  })
  const [session, setSession] = useState<Transcript>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState<'' | 'submit' | 'end' | 'checking'>('')
  const [blocked, setBlocked] = useState(false)
  const [draft, setDraft] = useState(blank)
  const [previous, setPrevious] = useState('')
  const locked = useRef(false)
  const request = useRef<AbortController | null>(null)
  const pending = session && pendingTurn(session)
  const active = session?.status === 'ACTIVE' && !blocked && !busy
  const current = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { current.current = active ? pending?.turn_id : undefined }, [active, pending])

  const apply = useCallback((attempt: Attempt, latest: Transcript) => {
    const result = outcome(attempt, latest)
    if (result === 'invalid') {
      setError('Dữ liệu phiên không khớp. Hãy kiểm tra lại trạng thái trước khi tiếp tục.')
      return
    }
    if (result === 'waiting' || result === 'conflict') {
      setError(result === 'conflict'
        ? 'Lượt này đã có câu trả lời khác. Hãy sao chép bản nháp rồi tải lại trang để kiểm tra lịch sử phiên.'
        : attempt.answer ? 'Chưa thể xác nhận kết quả gửi. Câu trả lời của bạn vẫn được giữ lại.'
          : 'Phiên vẫn đang hoạt động. Chưa thể xác nhận yêu cầu kết thúc.')
      return
    }
    unresolved.delete(key)
    setBlocked(false)
    setSession(latest)
    if (result === 'saved') {
      setDraft(current => afterSubmit(current, attempt.draft))
      setError('')
    } else {
      setError(attempt.answer ? 'Phiên đã dừng. Câu trả lời chưa được xác nhận, bản nháp vẫn được giữ lại.' : '')
    }
  }, [key])

  useLayoutEffect(() => {
    client.activate(true)
    return () => {
      client.activate(false)
      request.current?.abort()
    }
  }, [client])

  useEffect(() => {
    let stale = false
    if (http) {
      const controller = new AbortController()
      request.current = controller
      const timer = setTimeout(async () => {
        try {
          if (!uuid(id)) throw new ApiError('INVALID_SESSION_ID')
          const data = await client.api.getSession(id, controller.signal)
          if (controller.signal.aborted) return
          if (!validHistory(data, id)) throw new ApiError('INTERNAL_ERROR')
          const attempt = unresolved.get(key)
          if (!attempt) setSession(data)
          else if (sameSession(attempt.before, data)) {
            setDraft(attempt.draft)
            setBlocked(true)
            setSession(attempt.before)
            apply(attempt, data)
          } else setError(message('INTERNAL_ERROR'))
        } catch (e) {
          if (!controller.signal.aborted) {
            setError(message(codeOf(e)))
            setBlocked(unresolved.has(key))
          }
        }
      }, 0)
      return () => {
        clearTimeout(timer)
        controller.abort()
      }
    }
    // StrictMode can replay this effect after the request has already started.
    const read = uuid(id) ? client.load() : Promise.reject(new ApiError('INVALID_SESSION_ID'))
    void read.then(data => { if (!stale) setSession(data) },
      e => { if (!stale) setError(message(codeOf(e))) })
    return () => { stale = true }
  }, [client, id, http, key, apply, reload])

  function voice(text: string) {
    if (!client.live() || locked.current || !pending || current.current !== pending.turn_id || !text.trim()) return
    setDraft(old => ({ text: old.text ? old.text + '\n' + text : text, voice: true }))
  }

  async function check(attempt: Attempt, signal: AbortSignal) {
    setBlocked(true)
    setBusy('checking')
    setError('')
    try {
      const latest = await client.api.getSession(id, signal)
      if (!signal.aborted) apply(attempt, latest)
    } catch {
      if (!signal.aborted) setError('Không thể kiểm tra trạng thái phiên. Vui lòng kiểm tra kết nối và thử lại.')
    }
  }

  async function retry() {
    if (http && !session && client.live()) {
      setError('')
      setReload(n => n + 1)
      return
    }
    const attempt = unresolved.get(key)
    if (!attempt || !client.live() || locked.current) return
    locked.current = true
    const controller = new AbortController()
    request.current = controller
    try { await check(attempt, controller.signal) }
    finally {
      locked.current = false
      if (!controller.signal.aborted) setBusy('')
    }
  }

  async function send(attempt: Attempt) {
    const { answer, before } = attempt
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    unresolved.set(key, attempt)
    try {
      if (answer) {
        const result = await client.api.submitTurn(id, answer, signal)
        if (signal.aborted) return
        const latest = submitted(before, answer, result)
        if (latest) return apply(attempt, latest)
      } else {
        // Even a valid End summary cannot prove which answers won the transaction.
        await client.api.endSession(id, {}, signal)
      }
    } catch (e) {
      if (signal.aborted) return
      const code = codeOf(e)
      if (!['TURN_CONFLICT','TURN_ALREADY_ANSWERED','TURN_NOT_FOUND','SESSION_COMPLETED',
        'SESSION_FAILED_SYSTEM','SESSION_COMMIT_UNKNOWN'].includes(code)) {
        unresolved.delete(key)
        setError(message(code))
        return
      }
    }
    if (!signal.aborted) await check(attempt, signal)
  }

  async function write(action: 'submit' | 'end') {
    if (!session || !active || locked.current || !client.live() || current.current !== pending?.turn_id) return
    if (action === 'submit' && (!pending || !validAnswer(draft.text))) return
    locked.current = true
    setBusy(action)
    setError('')
    try {
      if (http) {
        if (unresolved.has(key)) return
        return await send({ before: session, draft, answer: action === 'submit' && pending
          ? { turn_id: pending.turn_id, student_answer: draft.text, input_mode: draft.voice ? 'VOICE' : 'CHAT' }
          : undefined })
      }
      if (action === 'end') {
        const summary = await client.api.endSession(id, {})
        if (!client.live()) return
        setSession({ ...session, ...summary, current_turn_id: null })
        // End returns only a summary. Another writer may have answered before End.
        try {
          const latest = await client.api.getSession(id)
          if (client.live()) setSession(latest)
        } catch {
          if (client.live()) setError('Phiên đã kết thúc. Không thể cập nhật lịch sử mới nhất.')
        }
      } else if (pending) {
        const result = await client.api.submitTurn(id, { turn_id: pending.turn_id,
          student_answer: draft.text, input_mode: draft.voice ? 'VOICE' : 'CHAT' })
        if (!client.live()) return
        const turns = session.turns.map(t => t.turn_id === pending.turn_id ? result.answered_turn : t)
        if (result.next_turn) turns.push(result.next_turn)
        setSession({ ...session, turns, status: result.status, current_turn_id: result.next_turn?.turn_id ?? null })
        setDraft(blank)
      }
    } catch (e) {
      if (!client.live()) return
      const code = codeOf(e)
      setError(message(code))
      if (['TURN_CONFLICT','TURN_ALREADY_ANSWERED','TURN_NOT_FOUND','SESSION_COMPLETED',
        'SESSION_FAILED_SYSTEM','SESSION_COMMIT_UNKNOWN','UNKNOWN_COMMIT'].includes(code)) {
        try {
          const latest = await client.api.getSession(id)
          if (!client.live()) return
          setSession(latest)
          if (pending && latest.current_turn_id !== pending.turn_id && draft.text) {
            const saved = latest.turns.find(t => t.turn_id === pending.turn_id)
            setPrevious(draft.text)
            setDraft(blank)
            if (saved?.student_answer === draft.text && saved.input_mode === (draft.voice ? 'VOICE' : 'CHAT'))
              setError('Đã xác nhận câu trả lời trong lịch sử. Không cần gửi lại.')
          }
        } catch {
          if (client.live()) {
            setBlocked(true)
            setError(message(code) + ' Không thể xác minh phiên. Hãy sao chép bản nháp rồi tải lại trang.')
          }
        }
      }
    } finally {
      locked.current = false
      if (client.live()) setBusy('')
    }
  }

  return { session, pending, active, busy, error, draft, previous, voice, write,
    recovery: http && blocked, retry,
    valid: validAnswer(draft.text),
    edit: (text: string) => setDraft(old => ({ text, voice: !!text && old.voice })) }
}

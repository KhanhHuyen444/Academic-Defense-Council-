import { useLayoutEffect, useRef, useState } from 'react'
import { ApiError, createApi, isHttpApiMode, type Transcript } from '@/services/api'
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
export function useDefense(id: string) {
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
  const [busy, setBusy] = useState<'' | 'submit' | 'end'>('')
  const [blocked, setBlocked] = useState(false)
  const [draft, setDraft] = useState(blank)
  const [previous, setPrevious] = useState('')
  const locked = useRef(false)
  const pending = session?.turns.find(t => t.turn_id === session.current_turn_id)
  const active = session?.status === 'ACTIVE' && !blocked && !busy
  const current = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { current.current = active ? pending?.turn_id : undefined }, [active, pending])

  useLayoutEffect(() => {
    client.activate(true)
    let stale = false
    // StrictMode can replay this effect after the request has already started.
    const read = uuid(id) ? client.load() : Promise.reject(new ApiError('INVALID_SESSION_ID'))
    void read.then(data => { if (!stale) setSession(data) },
      e => { if (!stale) setError(message(codeOf(e))) })
    return () => { stale = true; client.activate(false) }
  }, [client, id])

  function voice(text: string) {
    if (!client.live() || locked.current || !pending || current.current !== pending.turn_id || !text.trim()) return
    setDraft(old => ({ text: old.text ? old.text + '\n' + text : text, voice: true }))
  }

  async function write(action: 'submit' | 'end') {
    if (!session || !active || locked.current || !client.live()) return
    if (action === 'submit' && (!pending || !validAnswer(draft.text))) return
    locked.current = true
    setBusy(action)
    setError('')
    try {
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
    valid: validAnswer(draft.text),
    edit: (text: string) => setDraft(old => ({ text, voice: !!text && old.voice })) }
}

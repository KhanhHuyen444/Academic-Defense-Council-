import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRole } from '@/context/RoleContext'
import { ApiError } from '@/services/apiError'
import { createReviewApi, ReviewError, type LecturerDetail } from '@/services/reviewApi'

type SessionState =
  | { phase: 'loading' }
  | { phase: 'ready'; detail: LecturerDetail }
  | { phase: 'error'; message: string; retry: boolean }

function failure(error: unknown): SessionState {
  const fail = (message: string, retry = true): SessionState => ({ phase: 'error', message, retry })
  if (error instanceof ApiError) {
    if (error.status === 401) return fail('Không thể xác thực tài khoản. Vui lòng đăng nhập lại.', false)
    if (error.status === 403) return fail('Bạn không có quyền xem hồ sơ này.', false)
    if (error.status === 404) return fail('Không tìm thấy hồ sơ.', false)
  }
  if (error instanceof ReviewError) {
    switch (error.kind) {
      case 'timeout': return fail('Đã hết thời gian chờ tải hồ sơ.')
      case 'network': return fail('Không thể kết nối. Vui lòng kiểm tra mạng.')
      case 'id-mismatch': return fail('Hồ sơ trả về không khớp với phiên đã chọn.')
      case 'schema':
      case 'json': return fail('Dữ liệu hồ sơ không hợp lệ.')
    }
  }
  if (error instanceof ApiError && error.status === 503) return fail('Dịch vụ tạm thời không khả dụng.')
  return fail('Không thể tải hồ sơ phản biện.')
}

// The route keys the detail component by session ID, including its disclosure and focus state.
export function useLecturerSession(sessionId: string) {
  const { role } = useRole()
  const api = useMemo(() => createReviewApi(role), [role])
  const [state, setState] = useState<SessionState>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (role !== 'LECTURER' || api.mode !== 'http') return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const detail = await api.getSession(sessionId, signal)
        if (!signal.aborted) setState({ phase: 'ready', detail })
      } catch (error) {
        if (!signal.aborted) setState(failure(error))
      }
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, role, sessionId, attempt])

  function refresh() {
    setState({ phase: 'loading' })
    setAttempt(n => n + 1)
  }
  const accept = useCallback((detail: LecturerDetail) => {
    setState(current => current.phase === 'ready' &&
      detail.session_id.toLowerCase() === sessionId.toLowerCase() &&
      detail.review.revision >= current.detail.review.revision ? { phase: 'ready', detail } : current)
  }, [sessionId])
  return { state, refresh, api, accept }
}

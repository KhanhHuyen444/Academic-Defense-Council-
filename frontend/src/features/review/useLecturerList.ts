import { useEffect, useState } from 'react'
import { useRole } from '@/context/RoleContext'
import { ApiError } from '@/services/apiError'
import { createReviewApi, ReviewError, type LecturerSummary } from '@/services/reviewApi'

type ListState =
  | { phase: 'loading' }
  | { phase: 'ready'; rows: LecturerSummary[] }
  | { phase: 'error'; message: string; retry: boolean }

function failure(error: unknown): ListState {
  const message = (message: string, retry = true): ListState => ({ phase: 'error', message, retry })
  if (error instanceof ApiError) {
    if (error.status === 401) return message('Không thể xác thực tài khoản. Vui lòng đăng nhập lại.', false)
    if (error.status === 403) return message('Bạn không có quyền xem danh sách hồ sơ.', false)
    if (error.status === 404) return message('Không tìm thấy danh sách hồ sơ.')
    if (error instanceof ReviewError) {
      if (error.kind === 'timeout') return message('Đã hết thời gian chờ tải hồ sơ.')
      if (error.kind === 'network') return message('Không thể kết nối. Vui lòng kiểm tra mạng.')
      if (error.kind === 'schema' || error.kind === 'json') return message('Dữ liệu hồ sơ không hợp lệ.')
    }
    if (error.status === 503) return message('Dịch vụ tạm thời không khả dụng.')
  }
  return message('Không thể tải danh sách hồ sơ.')
}

// Mounted only for the HTTP list. Leaving the list discards the whole request scope.
export function useLecturerList() {
  const { role } = useRole()
  const [state, setState] = useState<ListState>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (role !== 'LECTURER') return
    const api = createReviewApi(role)
    if (api.mode !== 'http') return
    const controller = new AbortController()
    const { signal } = controller
    // StrictMode can tear down the first effect before dispatch.
    const timer = setTimeout(async () => {
      try {
        const { sessions } = await api.listSessions(signal)
        if (!signal.aborted) setState({ phase: 'ready', rows: sessions })
      } catch (error) {
        if (!signal.aborted) setState(failure(error))
      }
    }, 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [role, attempt])

  function refresh() {
    setState({ phase: 'loading' })
    setAttempt(n => n + 1)
  }
  return { state, refresh }
}

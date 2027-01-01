import { useEffect, useState } from 'react'
import type { createApi, SessionListItem } from '@/services/api'
import { uploadError } from './uploadErrors'

export const labels = {
  ACTIVE: 'Đang diễn ra',
  COMPLETED: 'Đã kết thúc',
  FAILED_SYSTEM: 'Lỗi hệ thống',
}

export function useRecentSessions(api: ReturnType<typeof createApi>) {
  const [sessions, setSessions] = useState<SessionListItem[]>()
  const [error, setError] = useState('')

  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    const timer = setTimeout(async () => {
      try {
        const list = await api.getRecentSessions()
        if (active) setSessions(list)
      } catch (e) {
        if (active) setError(uploadError(e, 'Không thể tải danh sách phiên gần đây.'))
      }
    }, 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, attempt])

  return { sessions, error, retry() {
    setError('')
    setAttempt(n => n + 1)
  }}
}

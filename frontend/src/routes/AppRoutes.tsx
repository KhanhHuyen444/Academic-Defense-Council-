import { HistoryPage } from '@/pages/HistoryPage'
import { Link, Route, Routes, useLocation } from 'react-router-dom'
import { EditorialPage } from '@/components/motion/EditorialMotion'
import { useRole } from '@/context/RoleContext'
import { DefensePage } from '@/pages/DefensePage'
import { LecturerPage } from '@/pages/LecturerPage'
import { lazy, Suspense } from 'react'
import { UploadPage } from '@/pages/UploadPage'
import { VoiceTestPage } from '@/pages/VoiceTestPage'
import { isHttpApiMode } from '@/services/api'

// The practice page initializes its catalogue at import time.
const ResultPage = lazy(isHttpApiMode()
  ? () => import('@/pages/HttpStudentResultPage')
  : async () => ({ default: (await import('@/pages/ResultPage')).ResultPage }))

function NotFound() {
  const { role } = useRole()
  return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <p className="text-xs font-semibold tracking-[0.14em] uppercase text-primary">404 · Không tìm thấy</p>
      <h1 className="mt-3 text-3xl font-bold tracking-tight">Không tìm thấy trang</h1>
      <p className="mt-3 text-sm leading-6 text-muted-foreground">
        Đường dẫn bạn truy cập không tồn tại hoặc đã được thay đổi.
      </p>
      <Link
        className="editorial-link mt-6 text-sm font-semibold text-primary"
        to={role === 'STUDENT' ? '/' : '/lecturer'}
      >
        Về trang chính
      </Link>
    </div>
  )
}

export function AppRoutes() {
  const location = useLocation()
  return (
    <EditorialPage key={location.pathname}>
      <Routes location={location}>
        <Route path="/" element={<UploadPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/defense/:sessionId" element={<DefensePage />} />
        <Route path="/result" element={<Suspense fallback={<p role="status">Đang tải kết quả…</p>}><ResultPage /></Suspense>} />
        <Route path="/lecturer" element={<LecturerPage />} />
        <Route path="/voice-test" element={<VoiceTestPage />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </EditorialPage>
  )
}

import { Link, Route, Routes } from 'react-router-dom'
import { useRole } from '@/context/RoleContext'
import { DefensePage } from '@/pages/DefensePage'
import { LecturerPage } from '@/pages/LecturerPage'
import { ResultPage } from '@/pages/ResultPage'
import { UploadPage } from '@/pages/UploadPage'
import { VoiceTestPage } from '@/pages/VoiceTestPage'

function NotFound() {
  const { role } = useRole()
  return (
    <div className="text-center">
      <h1 className="mb-4 text-2xl font-semibold">Không tìm thấy trang</h1>
      <Link className="underline underline-offset-4" to={role === 'STUDENT' ? '/' : '/lecturer'}>Về trang chính</Link>
    </div>
  )
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<UploadPage />} />
      <Route path="/defense/:sessionId" element={<DefensePage />} />
      <Route path="/result" element={<ResultPage />} />
      <Route path="/lecturer" element={<LecturerPage />} />
      <Route path="/voice-test" element={<VoiceTestPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

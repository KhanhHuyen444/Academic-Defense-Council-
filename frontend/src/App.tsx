import { MotionConfig } from 'motion/react'
import { Navbar } from '@/components/layout/Navbar'
import { AppRoutes } from '@/routes/AppRoutes'

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen overflow-x-clip bg-background text-foreground">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:bg-btn-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
        >
          Đến nội dung chính
        </a>
        <Navbar />
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-7xl px-5 py-8 sm:px-8 lg:py-12">
          <AppRoutes />
        </main>
      </div>
    </MotionConfig>
  )
}

import { Navbar } from '@/components/layout/Navbar'
import { AppRoutes } from '@/routes/AppRoutes'

export default function App() {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only">Đến nội dung chính</a>
      <Navbar />
      <main id="main" className="mx-auto max-w-7xl px-5 py-10 sm:px-8 lg:py-16">
        <AppRoutes />
      </main>
    </>
  )
}

import { useEffect, useState } from 'react'
import { Moon, Sun } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom'
import { DefenseLogo } from '@/components/brand/DefenseLogo'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { Button } from '@/components/ui/button'
import { useRole } from '@/context/RoleContext'
import { useTheme } from '@/context/ThemeContext'
import { cn } from '@/lib/utils'

const roles = [
  { value: 'STUDENT', label: 'Sinh viên', home: '/' },
  { value: 'LECTURER', label: 'Giảng viên', home: '/lecturer' },
] as const

type NavKey = 'home' | 'documents' | 'history' | 'lecturer' | 'result' | 'voice-test'

export function Navbar() {
  const { role, setRole } = useRole()
  const { theme, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const location = useLocation()
  const reduced = useReducedMotion()
  const [inDocumentsSection, setInDocumentsSection] = useState(false)

  useEffect(() => {
    if (role !== 'STUDENT' || location.pathname !== '/') return

    function updateSectionState() {
      if (window.location.hash === '#tai-lieu-luyen-tap') {
        setInDocumentsSection(true)
        return
      }
      const workspace = document.getElementById('tai-lieu-luyen-tap')
      if (!workspace) {
        setInDocumentsSection(false)
        return
      }
      const rect = workspace.getBoundingClientRect()
      setInDocumentsSection(window.scrollY > 120 && rect.top <= 240)
    }

    const frame = window.requestAnimationFrame(updateSectionState)
    window.addEventListener('scroll', updateSectionState, { passive: true })
    window.addEventListener('hashchange', updateSectionState)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', updateSectionState)
      window.removeEventListener('hashchange', updateSectionState)
    }
  }, [role, location.pathname, location.hash])

  const activeKey: NavKey | null = (() => {
    if (role === 'STUDENT' && matchPath('/history', location.pathname)) return 'history'
    if (location.pathname === '/result') return 'result'
    if (location.pathname === '/voice-test') return 'voice-test'
    if (role === 'LECTURER' && location.pathname === '/lecturer') return 'lecturer'
    if (role === 'STUDENT' && location.pathname === '/') {
      return inDocumentsSection || location.hash === '#tai-lieu-luyen-tap'
        ? 'documents'
        : 'home'
    }
    return null
  })()

  const navItems: { key: NavKey; to: string; label: string }[] =
    role === 'STUDENT'
      ? [
          { key: 'home', to: '/', label: 'Trang chủ' },
          { key: 'documents', to: '/#tai-lieu-luyen-tap', label: 'Tài liệu' },
          { key: 'history', to: '/history', label: 'Lịch sử' },
          { key: 'result', to: '/result', label: 'Kết quả' },
          { key: 'voice-test', to: '/voice-test', label: 'Kiểm tra mic' },
        ]
      : [
          { key: 'lecturer', to: '/lecturer', label: 'Hội đồng' },
          { key: 'result', to: '/result', label: 'Kết quả' },
          { key: 'voice-test', to: '/voice-test', label: 'Kiểm tra mic' },
        ]

  function handleNavClick(
    event: React.MouseEvent<HTMLAnchorElement>,
    item: { key: NavKey; to: string },
  ) {
    if (item.key === 'home' && location.pathname === '/') {
      event.preventDefault()
      if (location.hash) navigate('/', { replace: true })
      window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
      setInDocumentsSection(false)
      return
    }

    if (item.key === 'documents') {
      event.preventDefault()
      if (location.pathname !== '/') {
        navigate('/#tai-lieu-luyen-tap')
        setTimeout(() => {
          document
            .getElementById('tai-lieu-luyen-tap')
            ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
        }, 80)
      } else {
        navigate('/#tai-lieu-luyen-tap', { replace: true })
        setInDocumentsSection(true)
        document
          .getElementById('tai-lieu-luyen-tap')
          ?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
      }
    }
  }

  const isDark = theme === 'dark'

  return (
    <motion.header
      initial={reduced ? false : { opacity: 0, y: -14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : 0.45, ease: EDITORIAL_EASE }}
      className="sticky top-0 z-40 border-b border-foreground/10 bg-[#FAF7F2]/78 backdrop-blur-md backdrop-saturate-150 transition-colors duration-250 dark:border-white/10 dark:bg-[#191315]/78"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center sm:justify-between gap-x-4 gap-y-2 px-5 sm:px-8">
        <Link
          to={role === 'STUDENT' ? '/' : '/lecturer'}
          onClick={e => {
            if (role === 'STUDENT' && location.pathname === '/') {
              e.preventDefault()
              if (location.hash) navigate('/', { replace: true })
              window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
              setInDocumentsSection(false)
            }
          }}
          className="group flex items-center gap-3 py-2 focus-visible:outline-offset-2 sm:py-2"
        >
          <DefenseLogo className="transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:-translate-y-0.5" />
          <div className="leading-snug">
            <span className="block text-[15px] font-bold tracking-[-0.02em] text-foreground sm:text-base">
              Hội đồng phản biện ảo
            </span>
            <span className="hidden text-xs font-medium tracking-normal text-burgundy sm:block">
              Không gian luyện tập học thuật
            </span>
          </div>
        </Link>

        <nav
          aria-label="Điều hướng chính"
          className={cn(
            'order-last flex w-full flex-wrap justify-center gap-x-3 gap-y-1 border-t border-border/70 sm:gap-7 lg:order-none lg:w-auto lg:border-t-0',
            role === 'STUDENT' && 'max-[360px]:gap-x-1.5 lg:max-xl:gap-x-5',
          )}
        >
          {navItems.map(item => {
            const isActive = activeKey === item.key
            return (
              <Link
                key={item.key}
                to={item.to}
                aria-current={isActive ? 'page' : undefined}
                onClick={e => handleNavClick(e, item)}
                className={cn(
                  'relative whitespace-nowrap py-3 text-xs tracking-tight transition-colors duration-200 sm:py-3.5 sm:text-sm lg:py-6',
                  isActive
                    ? 'font-semibold text-primary'
                    : 'font-medium text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{item.label}</span>
                {isActive && (
                  <motion.span
                    layoutId="navbar-active-underline"
                    transition={{ duration: reduced ? 0 : 0.28, ease: EDITORIAL_EASE }}
                    className="absolute right-0 bottom-0 left-0 h-[2px] bg-primary"
                  />
                )}
              </Link>
            )
          })}
        </nav>

        <div className="flex items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? 'Chuyển sang nền sáng' : 'Chuyển sang nền tối'}
            title={isDark ? 'Nền sáng' : 'Nền tối'}
            className="inline-flex min-h-9 min-w-9 justify-center cursor-pointer items-center gap-1.5 rounded-sm border border-border bg-background/80 px-2 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-border-strong hover:bg-muted sm:px-2.5"
          >
            {isDark ? (
              <Sun size={14} aria-hidden="true" className="text-primary" />
            ) : (
              <Moon size={14} aria-hidden="true" className="text-burgundy" />
            )}
            <span className="hidden md:inline">{isDark ? 'Nền sáng' : 'Nền tối'}</span>
          </button>

          <div
            role="group"
            aria-label="Vai trò dùng thử"
            className="flex items-center rounded-sm border border-border bg-background p-0.5"
          >
            {roles.map(({ value, label, home }) => {
              const active = role === value
              return (
                <Button
                  key={value}
                  aria-pressed={active}
                  onClick={() => {
                    setRole(value)
                    navigate(home)
                  }}
                  className={cn(
                    'relative min-h-8 overflow-hidden rounded-[2px] px-2.5 py-1.5 text-xs font-medium sm:px-3.5 sm:text-xs',
                    active
                      ? 'bg-transparent text-background enabled:hover:bg-transparent'
                      : 'bg-transparent text-muted-foreground enabled:hover:bg-muted enabled:hover:text-foreground',
                  )}
                >
                  {active && (
                    <motion.span
                      layoutId="navbar-role-pill"
                      transition={{ duration: reduced ? 0 : 0.24, ease: EDITORIAL_EASE }}
                      className="absolute inset-0 rounded-[2px] bg-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">{label}</span>
                </Button>
              )
            })}
          </div>
        </div>
      </div>
    </motion.header>
  )
}

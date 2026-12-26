import { BookOpen, ChartColumn, GraduationCap, Landmark, Mic, Presentation } from 'lucide-react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useRole } from '@/context/RoleContext'
import { cn } from '@/lib/utils'
import type { UserRole } from '@/types/contract'

const roles = [
  { value: 'STUDENT', label: 'Sinh viên', icon: GraduationCap, home: '/' },
  { value: 'LECTURER', label: 'Giảng viên', icon: Presentation, home: '/lecturer' },
] as const

function links(role: UserRole) {
  return [
    role === 'STUDENT'
      ? { to: '/', label: 'Tài liệu', icon: BookOpen }
      : { to: '/lecturer', label: 'Hội đồng', icon: Presentation },
    { to: '/result', label: 'Kết quả', icon: ChartColumn },
    { to: '/voice-test', label: 'Kiểm tra mic', icon: Mic },
  ]
}

export function Navbar() {
  const { role, setRole } = useRole()
  const navigate = useNavigate()
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-5 px-4 sm:px-8">
        <Link to={role === 'STUDENT' ? '/' : '/lecturer'} className="mx-auto flex items-center gap-3 py-4 font-semibold tracking-tight sm:mx-0">
          <span className="rounded-lg bg-primary p-2 text-white"><Landmark size={22} aria-hidden /></span>
          Hội đồng phản biện
        </Link>
        <nav aria-label="Điều hướng chính" className="order-last flex w-full justify-center gap-4 sm:gap-7 lg:order-none lg:w-auto">
          {links(role).map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end className={({ isActive }) => cn(
              'flex items-center gap-2 border-b-2 py-4 text-sm font-medium lg:py-6',
              isActive ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-primary',
            )}>
              <Icon size={17} className="hidden sm:block" aria-hidden />{label}
            </NavLink>
          ))}
        </nav>
        <div role="group" aria-label="Vai trò dùng thử" className="mx-auto flex rounded-lg bg-muted p-1 sm:mx-0">
          {roles.map(({ value, label, icon: Icon, home }) => (
            <Button key={value} aria-pressed={role === value}
              onClick={() => { setRole(value); navigate(home) }}
              className={cn('px-3 py-2 text-xs sm:text-sm', role !== value &&
                'bg-transparent text-muted-foreground enabled:hover:bg-slate-200')}>
              <Icon size={17} aria-hidden />{label}
            </Button>
          ))}
        </div>
      </div>
    </header>
  )
}

import { createContext, useContext, useState, type ReactNode } from 'react'
import type { UserRole } from '@/types/contract'

const storageKey = 'adc.demo.role'
const RoleContext = createContext<{ role: UserRole; setRole: (role: UserRole) => void } | null>(null)

function initialRole(): UserRole {
  try {
    return localStorage.getItem(storageKey) === 'LECTURER' ? 'LECTURER' : 'STUDENT'
  } catch {
    return 'STUDENT'
  }
}

export function RoleProvider({ children }: { children: ReactNode }) {
  const [role, update] = useState<UserRole>(initialRole)
  function setRole(next: UserRole) {
    update(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      // Keep the in-memory selection when browser storage is disabled.
    }
  }
  return <RoleContext.Provider value={{ role, setRole }}>{children}</RoleContext.Provider>
}

export function useRole() {
  const context = useContext(RoleContext)
  if (!context) throw new Error('Thiếu RoleProvider')
  return context
}

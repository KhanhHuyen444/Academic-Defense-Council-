import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'

export type ThemeMode = 'light' | 'dark'

const storageKey = 'adc.demo.theme'

const ThemeContext = createContext<{
  theme: ThemeMode
  setTheme: (theme: ThemeMode) => void
  toggleTheme: () => void
} | null>(null)

function applyDomTheme(theme: ThemeMode) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.dataset.theme = theme
  root.style.colorScheme = theme
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = getComputedStyle(root).getPropertyValue('--adc-bg').trim()
}

function initialTheme(): ThemeMode {
  return typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
    ? 'dark' : 'light'
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(initialTheme)

  useLayoutEffect(() => {
    applyDomTheme(theme)
  }, [theme])

  function setTheme(next: ThemeMode) {
    setThemeState(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      // Giữ lựa chọn trong bộ nhớ nếu trình duyệt khóa localStorage.
    }
  }

  function toggleTheme() {
    setTheme(theme === 'dark' ? 'light' : 'dark')
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('Thiếu ThemeProvider')
  return context
}

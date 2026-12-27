import { useEffect, useState } from 'react'
import { useReducedMotion } from 'motion/react'
import { cn } from '@/lib/utils'

interface HeroAmbientMeshProps {
  paused?: boolean
}

/**
 * Lớp nền chuyển động độc lập phía sau Hero Section:
 * sử dụng các sắc độ burgundy, crimson, hồng nhạt và trắng ngà chuyển động hữu cơ (17–24s),
 * tự động thích ứng theo biến màu nền sáng / nền tối.
 */
export function HeroAmbientMesh({ paused = false }: HeroAmbientMeshProps) {
  const reduced = useReducedMotion()
  const [tabHidden, setTabHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  )

  useEffect(() => {
    function onVisibility() {
      setTabHidden(document.hidden)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  const isPaused = Boolean(reduced) || paused || tabHidden

  return (
    <div
      aria-hidden="true"
      data-ambient-mesh
      data-paused={isPaused ? 'true' : 'false'}
      className={cn(
        'pointer-events-none absolute -inset-x-5 -top-12 -bottom-2 z-0 overflow-hidden sm:-inset-x-8',
        isPaused && 'ambient-mesh-paused',
      )}
    >
      <div
        className="ambient-mesh-blob ambient-mesh-rose absolute -top-16 left-[2%] h-[28rem] w-[34rem] rounded-full sm:h-[34rem] sm:w-[44rem]"
        style={{ backgroundColor: 'var(--adc-mesh-rose)' }}
      />

      <div
        className="ambient-mesh-blob ambient-mesh-crimson absolute top-[8%] -left-[8%] h-[24rem] w-[30rem] rounded-full sm:h-[32rem] sm:w-[38rem]"
        style={{ backgroundColor: 'var(--adc-mesh-crimson)' }}
      />

      <div
        className="ambient-mesh-blob ambient-mesh-burgundy absolute -bottom-20 left-[14%] h-[22rem] w-[28rem] rounded-full sm:h-[28rem] sm:w-[36rem]"
        style={{ backgroundColor: 'var(--adc-mesh-burgundy)' }}
      />

      <div
        className="ambient-mesh-blob ambient-mesh-ivory absolute top-[4%] right-[8%] h-[24rem] w-[30rem] rounded-full sm:h-[30rem] sm:w-[38rem]"
        style={{ backgroundColor: 'var(--adc-mesh-ivory)' }}
      />

      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, var(--adc-mesh-fade) 0%, var(--adc-mesh-fade-clear) 14%, var(--adc-mesh-fade-clear) 82%, var(--adc-mesh-fade) 100%)',
        }}
      />
    </div>
  )
}

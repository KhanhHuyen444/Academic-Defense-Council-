import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { BookOpen, FlaskConical, Pause, Play, Scale } from 'lucide-react'
import { AnimatePresence, motion, useMotionValue, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { COUNCIL_EXPERTS, type ExpertIconKey } from '@/config/councilExperts'
import { cn } from '@/lib/utils'

const CYCLE_DURATION_MS = 7500

const EXPERT_ICONS: Record<ExpertIconKey, typeof BookOpen> = {
  research: BookOpen,
  method: FlaskConical,
  critical: Scale,
}

export function AnimatedDefensePreview() {
  const reduced = useReducedMotion()
  const [activeIndex, setActiveIndex] = useState(0)
  const [userPaused, setUserPaused] = useState(false)
  const [isHovered, setIsHovered] = useState(false)
  const [isFocused, setIsFocused] = useState(false)
  const [isTabHidden, setIsTabHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  )

  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null)
  const elapsedRef = useRef(0)
  const progress = useMotionValue(0)

  const isRunning = !reduced && !userPaused && !isHovered && !isFocused && !isTabHidden

  useEffect(() => {
    function handleVisibility() {
      setIsTabHidden(document.hidden)
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  useEffect(() => {
    if (!isRunning) return

    let frameId = 0
    let lastTick = performance.now()

    function step(now: number) {
      const delta = Math.min(now - lastTick, 250)
      lastTick = now
      elapsedRef.current += delta

      if (elapsedRef.current >= CYCLE_DURATION_MS) {
        elapsedRef.current = 0
        progress.set(0)
        setActiveIndex(prev => (prev + 1) % COUNCIL_EXPERTS.length)
        return
      }

      progress.set(elapsedRef.current / CYCLE_DURATION_MS)
      frameId = window.requestAnimationFrame(step)
    }

    frameId = window.requestAnimationFrame(step)
    return () => window.cancelAnimationFrame(frameId)
  }, [isRunning, activeIndex, progress])

  const expert = COUNCIL_EXPERTS[activeIndex]
  const ActiveIcon = EXPERT_ICONS[expert.iconKey]

  function selectExpert(nextIndex: number) {
    elapsedRef.current = 0
    progress.set(0)
    setActiveIndex(nextIndex)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % COUNCIL_EXPERTS.length
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + COUNCIL_EXPERTS.length) % COUNCIL_EXPERTS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = COUNCIL_EXPERTS.length - 1

    if (nextIndex !== null) {
      event.preventDefault()
      selectExpert(nextIndex)
      tabRefs.current[nextIndex]?.focus()
    }
  }

  function handleToggleAutoplay() {
    setUserPaused(prev => {
      const nextPaused = !prev
      if (!nextPaused) {
        // Khi người dùng bấm "Tiếp tục", gỡ focus khỏi nút để autoplay chạy lại ngay lập tức
        setIsFocused(false)
        toggleBtnRef.current?.blur()
      }
      return nextPaused
    })
  }

  const showPausedLabel = userPaused || Boolean(reduced)

  return (
    <motion.section
      aria-label="Minh họa câu hỏi hội đồng phản biện"
      initial={reduced ? false : { opacity: 0, x: 48 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: reduced ? 0 : 0.72, delay: reduced ? 0 : 0.2, ease: EDITORIAL_EASE }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocusCapture={e => {
        if (e.target !== toggleBtnRef.current) setIsFocused(true)
      }}
      onBlurCapture={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setIsFocused(false)
        }
      }}
      className="mx-auto max-w-lg rounded-sm border border-white/20 bg-[#701B29]/88 text-white shadow-[0_18px_42px_-20px_rgba(64,12,22,0.45)] backdrop-blur-md dark:border-white/15 dark:bg-[#4A121C]/88 dark:shadow-[0_18px_42px_-20px_rgba(0,0,0,0.65)] lg:max-w-none"
    >
      {/* Dòng hướng dẫn và nút tạm dừng / tiếp tục nhỏ gọn */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 px-6 py-3.5 sm:px-8">
        <p className="text-xs font-medium tracking-[0.02em] text-[#F5E3E6]">
          Chọn chuyên gia để xem câu hỏi mẫu
        </p>
        {!reduced && (
          <button
            ref={toggleBtnRef}
            type="button"
            aria-pressed={userPaused}
            onClick={handleToggleAutoplay}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-white/25 bg-[#5E1421]/65 px-2.5 py-1 text-[11px] font-medium text-[#F5E3E6] transition-colors duration-200 hover:border-white/50 hover:bg-[#8D293B] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            {showPausedLabel ? (
              <>
                <Play size={11} aria-hidden="true" />
                <span>Tiếp tục</span>
              </>
            ) : (
              <>
                <Pause size={11} aria-hidden="true" />
                <span>Tạm dừng</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Ba tab chuyên gia với nền #8D293B và thanh underline chuyển động mượt */}
      <div
        role="tablist"
        aria-label="Chuyên gia phản biện"
        className="grid grid-cols-1 border-b border-white/15 bg-[#651624]/55 sm:grid-cols-3"
      >
        {COUNCIL_EXPERTS.map((item, idx) => {
          const isSelected = idx === activeIndex
          const TabIcon = EXPERT_ICONS[item.iconKey]
          return (
            <button
              key={item.id}
              ref={el => {
                tabRefs.current[idx] = el
              }}
              role="tab"
              type="button"
              id={`preview-tab-${item.id}`}
              aria-selected={isSelected}
              aria-controls={`preview-panel-${item.id}`}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => selectExpert(idx)}
              onKeyDown={e => handleKeyDown(e, idx)}
              className={cn(
                'relative flex min-h-[4.75rem] cursor-pointer items-center px-5 py-3 text-left text-[13px] leading-snug transition-colors duration-250 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white sm:px-4 sm:py-3.5',
                idx > 0 && 'border-t border-white/15 sm:border-t-0 sm:border-l',
                isSelected
                  ? 'font-semibold text-[#FCFBF8]'
                  : 'font-normal text-[#F5E3E6] hover:bg-[#7D2232]/75 hover:text-[#FCFBF8]',
              )}
            >
              {isSelected && (
                <motion.span
                  layoutId="defense-preview-active-bg"
                  transition={{ duration: reduced ? 0 : 0.28, ease: EDITORIAL_EASE }}
                  className="absolute inset-0 bg-[#8D293B]/92"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10 flex items-start gap-2.5">
                <TabIcon
                  size={15}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={cn('mt-0.5 shrink-0', isSelected ? 'text-[#FCFBF8]' : 'text-[#F5E3E6]/90')}
                />
                <span>{item.name}</span>
              </span>
              {isSelected && (
                <motion.span
                  layoutId="defense-preview-agent-rule"
                  transition={{ duration: reduced ? 0 : 0.28, ease: EDITORIAL_EASE }}
                  className="absolute right-0 bottom-0 left-0 z-20 h-[3px] bg-[#FCFBF8]"
                  aria-hidden="true"
                />
              )}
            </button>
          )
        })}
      </div>

      {/* Thanh tiến trình thời gian mảnh (chu kỳ 7,5 giây) */}
      <div
        aria-hidden="true"
        className="h-[2px] w-full overflow-hidden bg-white/15"
      >
        <motion.div
          style={{ scaleX: reduced ? 1 : progress }}
          className="h-full w-full origin-left bg-white/85"
        />
      </div>

      {/* Vùng câu hỏi chính: fade-out + slide-up câu hỏi cũ, fade-in + slide-up câu hỏi mới */}
      <div className="flex min-h-[15.5rem] items-center overflow-hidden px-6 py-9 sm:min-h-[16.5rem] sm:px-8 sm:py-11">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={expert.id}
            role="tabpanel"
            id={`preview-panel-${expert.id}`}
            aria-labelledby={`preview-tab-${expert.id}`}
            initial={reduced ? false : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 1 } : { opacity: 0, y: -14 }}
            transition={{ duration: reduced ? 0 : 0.28, ease: EDITORIAL_EASE }}
            className="w-full"
          >
            <div className="mb-4">
              <span className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--adc-speaking-border)] bg-[var(--adc-speaking-bg)] px-2.5 py-1 text-[11px] font-semibold tracking-[0.02em] text-[var(--adc-speaking-fg)]">
                <ActiveIcon size={13} strokeWidth={1.85} aria-hidden="true" />
                <span>Câu hỏi minh họa</span>
              </span>
            </div>
            <blockquote className="text-lg font-medium leading-[1.62] tracking-[-0.01em] text-[#FCFBF8] sm:text-[1.3125rem] sm:leading-[1.58]">
              “{expert.sampleQuestion}”
            </blockquote>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Ghi chú minh họa */}
      <div className="border-t border-white/15 bg-[#5A121E]/70 px-6 py-3.5 sm:px-8">
        <p className="text-xs leading-relaxed text-[#F5E3E6]">
          Đây là câu hỏi minh họa, chưa phải phiên phản biện thật
        </p>
      </div>
    </motion.section>
  )
}

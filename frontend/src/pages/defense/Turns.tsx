import { useLayoutEffect, useRef } from 'react'
import { BookOpen, FlaskConical, Scale } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { COUNCIL_EXPERT_BY_ROLE, type ExpertIconKey } from '@/config/councilExperts'
import { cn } from '@/lib/utils'
import type { DefenseTurn } from '@/types/contract'

const strategies = { OPENING: 'Mở đầu', CLARIFY: 'Làm rõ', PROBE: 'Đào sâu', MOVE_ON: 'Chuyển hướng' }

const EXPERT_ICONS: Record<ExpertIconKey, typeof BookOpen> = {
  research: BookOpen,
  method: FlaskConical,
  critical: Scale,
}

export function History({ turns, current }: { turns: DefenseTurn[]; current?: string }) {
  const reduced = useReducedMotion()
  const list = useRef<HTMLOListElement>(null)

  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const follow = () => {
      const last = el.lastElementChild
      el.scrollTop = el.scrollHeight - Math.max(el.clientHeight, current && last ? last.clientHeight + 24 : 0)
    }
    follow()
    let height = el.clientHeight
    const observer = new ResizeObserver(() => {
      if (el.scrollHeight - height - el.scrollTop < 80) follow()
      height = el.clientHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [current, turns.length])

  return (
    <ol
      ref={list}
      aria-label="Lịch sử hỏi đáp"
      tabIndex={0}
      className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-1 py-3 [scrollbar-width:thin]"
    >
      {turns.map(t => {
        const asking = current === t.turn_id
        const expert = COUNCIL_EXPERT_BY_ROLE[t.agent_role]
        const Icon = EXPERT_ICONS[expert.iconKey]
        const accent = `var(${expert.accentVar})`
        const soft = `var(${expert.softVar})`
        return (
          <li key={t.turn_id} className="space-y-3.5">
            <motion.article
              initial={reduced ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: reduced ? 0 : 0.25, ease: EDITORIAL_EASE }}
              style={{
                borderLeftColor: accent,
                ...(asking ? { backgroundColor: soft } : undefined),
              }}
              className={cn(
                'expert-message w-fit max-w-[96%] rounded-sm border border-border px-4 py-3 sm:max-w-[90%] sm:px-5',
                asking
                  ? 'border-l-4 py-4 sm:min-w-[min(100%,30rem)] sm:py-5'
                  : 'border-l-2 bg-card/90 sm:py-3.5',
              )}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span style={{ color: accent }} className="editorial-numeric font-bold">
                  Câu {t.turn_index}
                </span>
                <span
                  style={{ color: accent }}
                  className="inline-flex items-center gap-1.5 font-semibold"
                >
                  <Icon size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>{expert.name}</span>
                </span>
                <span className="rounded-sm border border-border bg-card/80 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                  {strategies[t.strategy]}
                </span>
                {asking && (
                  <span
                    style={{ color: accent, borderColor: accent }}
                    className="rounded-sm border bg-card px-1.5 py-0.5 text-[11px] font-semibold"
                  >
                    Câu hỏi hiện tại
                  </span>
                )}
                <time className="editorial-numeric ml-auto" dateTime={t.created_at}>
                  {new Date(t.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
                </time>
              </div>
              <p
                id={asking ? 'current-question' : undefined}
                aria-live={asking ? 'polite' : undefined}
                className={cn(
                  'editorial-prose whitespace-pre-wrap text-foreground',
                  asking
                    ? 'mt-3 text-lg font-semibold leading-relaxed sm:text-xl'
                    : 'mt-2 text-[15px] font-medium leading-relaxed sm:text-base',
                )}
              >
                {t.raw_ai_question.replace(/^\[DEMO\] /, '')}
              </p>
              {t.evidence_chunks.map(chunk => (
                <details key={chunk.chunk_id} className="mt-2.5 text-sm text-muted-foreground">
                  <summary className="cursor-pointer">
                    Trích dẫn nguồn · <span className="editorial-numeric">Trang {chunk.page_number}</span>
                  </summary>
                  <blockquote className="editorial-prose mt-1.5 border-l-2 border-primary/40 pl-3 text-sm">
                    {chunk.snippet}
                  </blockquote>
                </details>
              ))}
            </motion.article>

            {t.student_answer !== undefined ? (
              <motion.div
                initial={reduced ? false : { opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: reduced ? 0 : 0.2 }}
                className="ml-auto w-fit max-w-[88%] rounded-sm border border-border border-r-2 border-r-burgundy/60 bg-muted/85 px-4 py-3 sm:px-5"
              >
                <strong className="text-xs font-semibold text-burgundy">
                  Sinh viên{t.input_mode === 'VOICE' && ' · Giọng nói'}
                </strong>
                <p className="editorial-prose mt-1 whitespace-pre-wrap text-sm leading-relaxed text-foreground sm:text-[15px]">
                  {t.student_answer}
                </p>
              </motion.div>
            ) : (
              !asking && <p className="text-sm text-muted-foreground">Chưa trả lời</p>
            )}
          </li>
        )
      })}
    </ol>
  )
}

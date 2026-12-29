import { BookOpen, FlaskConical, Scale } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { COUNCIL_EXPERTS, type ExpertIconKey } from '@/config/councilExperts'
import { cn } from '@/lib/utils'
import type { AgentRole } from '@/types/contract'

const EXPERT_ICONS: Record<ExpertIconKey, typeof BookOpen> = {
  research: BookOpen,
  method: FlaskConical,
  critical: Scale,
}

const SHORT_LABELS: Record<AgentRole, string> = {
  RESEARCH_AGENT: 'Nội dung',
  METHOD_AGENT: 'Phương pháp',
  CRITICAL_REVIEWER: 'Lập luận',
}

export function Council({ role }: { role?: AgentRole }) {
  const reduced = useReducedMotion()
  return (
    <ul aria-label="Hội đồng phản biện" className="council-desk grid grid-cols-3 gap-1.5 md:grid-cols-1 md:gap-3">
      {COUNCIL_EXPERTS.map(expert => {
        const current = role === expert.id
        const Icon = EXPERT_ICONS[expert.iconKey]
        const accent = `var(${expert.accentVar})`
        const soft = `var(${expert.softVar})`
        return (
          <motion.li
            key={expert.id}
            layout={!reduced}
            data-agent={expert.id}
            aria-current={current}
            initial={false}
            animate={
              reduced
                ? undefined
                : {
                    scale: current ? 1 : 0.97,
                    opacity: current ? 1 : 0.82,
                  }
            }
            transition={{ duration: reduced ? 0 : 0.26, ease: EDITORIAL_EASE }}
            style={
              current
                ? {
                    borderColor: accent,
                    borderLeftColor: accent,
                    backgroundColor: soft,
                  }
                : undefined
            }
            className={cn(
              'flex flex-col items-center rounded-sm border text-center md:flex-row md:items-start md:text-left',
              current
                ? 'border-l-2 px-2 py-2.5 shadow-xs md:gap-3.5 md:px-3.5 md:py-4'
                : 'border-border bg-card/60 px-1.5 py-2 text-muted-foreground md:gap-3 md:px-3 md:py-2.5',
            )}
          >
            <span
              aria-hidden="true"
              className="expert-emblem"
              style={
                current
                  ? {
                      color: accent,
                      backgroundColor: 'var(--adc-card)',
                      borderColor: accent,
                    }
                  : { color: accent }
              }
            >
              <Icon size={current ? 20 : 16} strokeWidth={1.75} />
            </span>

            <div className="mt-1.5 min-w-0 flex-1 md:mt-0">
              <span
                style={current ? { color: accent } : undefined}
                className={cn(
                  'block leading-snug',
                  current ? 'text-xs font-bold sm:text-sm' : 'text-[11px] font-medium text-foreground/80 sm:text-xs',
                )}
              >
                <span aria-hidden="true" className="lg:hidden">
                  {SHORT_LABELS[expert.id]}
                </span>
                <span className="sr-only lg:not-sr-only">{expert.name}</span>
              </span>

              {role && (
                <span
                  style={current ? { color: accent } : undefined}
                  className={cn(
                    'mt-1 inline-block text-[10px] sm:text-[11px]',
                    current ? 'font-semibold' : 'text-muted-foreground',
                  )}
                >
                  {current ? 'Đang đặt câu hỏi' : 'Đang theo dõi'}
                </span>
              )}
            </div>
          </motion.li>
        )
      })}
    </ul>
  )
}

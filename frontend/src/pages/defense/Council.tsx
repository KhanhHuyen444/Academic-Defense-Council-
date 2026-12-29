import { BookOpen, MessagesSquare, Microscope } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { COUNCIL_EXPERTS } from '@/config/councilExperts'
import type { AgentRole } from '@/types/contract'

const seats = {
  RESEARCH_AGENT: { title: 'Nội dung', icon: BookOpen },
  METHOD_AGENT: { title: 'Phương pháp', icon: Microscope },
  CRITICAL_REVIEWER: { title: 'Lập luận', icon: MessagesSquare },
}

export function Council({ role }: { role?: AgentRole }) {
  const reduced = useReducedMotion()
  return <ul aria-label="Hội đồng phản biện" className="council-desk grid grid-cols-3 md:grid-cols-1 md:gap-4">
    {COUNCIL_EXPERTS.map(({ id, name }) => {
      const current = role === id
      const { title, icon: Icon } = seats[id]
      return <li key={id} data-agent={id} aria-current={current} className="flex flex-col items-center text-center md:flex-row md:gap-4 md:py-3 md:text-left text-muted-foreground aria-[current=true]:text-burgundy">
        <motion.span aria-hidden="true" className="expert-emblem" initial={false}
          animate={{ y: current ? -3 : 0, scale: current ? 1.08 : 1 }}
          transition={{ duration: reduced ? 0 : .26, ease: EDITORIAL_EASE }}>
          <Icon className="size-1/2" strokeWidth={1.65}/>
        </motion.span>
        <div className="mt-1 md:mt-0">
        <span className="block text-xs font-semibold sm:text-sm">
          <span aria-hidden="true" className="lg:hidden">{title}</span>
          <span className="sr-only lg:not-sr-only">{name}</span>
        </span>
        {role && <span className="mt-1 block text-[10px] sm:text-xs">
          {current ? 'Đang đặt câu hỏi' : 'Đang theo dõi'}
        </span>}
        </div>
      </li>
    })}
  </ul>
}

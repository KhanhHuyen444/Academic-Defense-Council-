import { useLayoutEffect, useRef } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { COUNCIL_EXPERT_BY_ROLE } from '@/config/councilExperts'
import type { DefenseTurn } from '@/types/contract'

const strategies = { OPENING: 'Mở đầu', CLARIFY: 'Làm rõ', PROBE: 'Đào sâu', MOVE_ON: 'Chuyển hướng' }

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

  return <ol ref={list} aria-label="Lịch sử hỏi đáp" tabIndex={0}
    className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-1 py-3 [scrollbar-width:thin]">
    {turns.map(t => {
      const asking = current === t.turn_id
      return <li key={t.turn_id} className="space-y-4">
        <motion.article initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: .25, ease: EDITORIAL_EASE }}
          className="expert-message w-fit max-w-[96%] rounded-2xl rounded-tl-sm bg-card/85 px-4 py-3 sm:max-w-[88%] sm:px-5 sm:py-4">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="font-semibold text-primary">Câu {t.turn_index}</span>
            <span className="font-semibold text-burgundy">{COUNCIL_EXPERT_BY_ROLE[t.agent_role].name}</span>
            <span>{strategies[t.strategy]}</span>
            <time className="ml-auto tabular-nums" dateTime={t.created_at}>{new Date(t.created_at).toLocaleTimeString('vi-VN', {hour:'2-digit',minute:'2-digit'})}</time>
          </div>
          <p id={asking ? 'current-question' : undefined} aria-live={asking ? 'polite' : undefined}
            className="mt-2 whitespace-pre-wrap font-medium leading-relaxed sm:text-lg">{t.raw_ai_question.replace(/^\[DEMO\] /, '')}</p>
          {t.evidence_chunks.map(chunk => <details key={chunk.chunk_id} className="mt-2 text-sm text-muted-foreground">
            <summary className="cursor-pointer">Trích dẫn nguồn · Trang {chunk.page_number}</summary>
            <blockquote className="mt-1 border-l-2 border-primary/40 pl-3">{chunk.snippet}</blockquote>
          </details>)}
        </motion.article>
        {t.student_answer !== undefined ? <motion.div initial={reduced ? false : {opacity:0,y:5}}
          animate={{opacity:1,y:0}} transition={{duration:.2}}
          className="ml-auto w-fit max-w-[88%] rounded-2xl rounded-tr-sm bg-muted px-4 py-3 sm:px-5">
          <strong className="text-xs text-burgundy">Sinh viên{t.input_mode === 'VOICE' && ' · Giọng nói'}</strong>
          <p className="mt-1 whitespace-pre-wrap leading-relaxed">{t.student_answer}</p>
        </motion.div> : !asking && <p className="text-sm text-muted-foreground">Chưa trả lời</p>}
      </li>
    })}
  </ol>
}

import type { ReactNode } from 'react'
import { motion, useReducedMotion, type HTMLMotionProps } from 'motion/react'

export const EDITORIAL_EASE = [0.22, 1, 0.36, 1] as const

export function EditorialPage({ children, className }: { children: ReactNode; className?: string }) {
  const reduced = useReducedMotion()
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0 : 0.42, ease: EDITORIAL_EASE }}
      className={className}
    >
      {children}
    </motion.div>
  )
}

export function MaskedLine({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode
  delay?: number
  className?: string
}) {
  const reduced = useReducedMotion()
  return (
    <span className="block overflow-hidden pb-1">
      <motion.span
        initial={reduced ? false : { y: '110%', opacity: 0 }}
        animate={{ y: '0%', opacity: 1 }}
        transition={{
          duration: reduced ? 0 : 0.68,
          delay: reduced ? 0 : delay,
          ease: EDITORIAL_EASE,
        }}
        className={className ? `block ${className}` : 'block'}
      >
        {children}
      </motion.span>
    </span>
  )
}

export function HeroFadeUp({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode
  delay?: number
  className?: string
}) {
  const reduced = useReducedMotion()
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 22 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: reduced ? 0 : 0.56,
        delay: reduced ? 0 : delay,
        ease: EDITORIAL_EASE,
      }}
      className={className}
    >
      {children}
    </motion.div>
  )
}

interface ScrollRevealProps extends HTMLMotionProps<'section'> {
  children: ReactNode
  delay?: number
}

export function ScrollReveal({ children, className, delay = 0, ...props }: ScrollRevealProps) {
  const reduced = useReducedMotion()
  return (
    <motion.section
      initial={reduced ? false : { opacity: 0, y: 36 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.12 }}
      transition={{
        duration: reduced ? 0 : 0.64,
        ease: EDITORIAL_EASE,
        delay: reduced ? 0 : delay,
      }}
      className={className}
      {...props}
    >
      {children}
    </motion.section>
  )
}

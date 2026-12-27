import { motion, useReducedMotion, type HTMLMotionProps } from 'motion/react'
import { EDITORIAL_EASE } from '@/components/motion/EditorialMotion'
import { cn } from '@/lib/utils'

export function Button({
  className,
  type = 'button',
  disabled,
  ...props
}: HTMLMotionProps<'button'>) {
  const reduced = useReducedMotion()
  const interactive = !disabled && !reduced

  return (
    <motion.button
      data-slot="button"
      type={type}
      disabled={disabled}
      whileHover={interactive ? { y: -1.5 } : undefined}
      whileTap={interactive ? { scale: 0.975, y: 0 } : undefined}
      transition={{ duration: 0.2, ease: EDITORIAL_EASE }}
      className={cn(
        'group inline-flex items-center justify-center gap-2 rounded-sm bg-btn-primary px-4 py-2.5 text-sm font-medium tracking-tight text-primary-foreground transition-[background-color,border-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] enabled:hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-55',
        className,
      )}
      {...props}
    />
  )
}

import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      className={cn(
        'block w-full min-w-0 rounded-sm border border-input bg-background px-3.5 py-2.5 text-base text-foreground transition-colors placeholder:text-muted-foreground hover:border-muted-foreground focus:border-ring disabled:cursor-not-allowed disabled:bg-muted aria-invalid:border-destructive md:text-sm',
        className,
      )}
      {...props}
    />
  )
}

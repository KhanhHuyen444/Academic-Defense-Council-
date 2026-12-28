import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'block w-full min-w-0 rounded-sm border border-input bg-background px-3.5 py-2.5 text-base text-foreground transition-colors placeholder:text-muted-foreground hover:border-muted-foreground focus:border-ring disabled:cursor-not-allowed disabled:bg-muted aria-invalid:border-destructive md:text-sm resize-y',
        className,
      )}
      {...props}
    />
  )
}

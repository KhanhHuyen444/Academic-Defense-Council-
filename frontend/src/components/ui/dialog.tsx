import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function Dialog({ className, ...props }: ComponentProps<'dialog'>) {
  return (
    <dialog
      data-slot="dialog"
      className={cn(
        'm-auto w-[90%] max-w-md rounded-sm border border-border bg-card p-5 text-card-foreground shadow-dialog backdrop:bg-black/50 sm:p-6',
        className,
      )}
      {...props}
    />
  )
}

import {
  CircleAlert,
  LoaderCircle,
  Mic,
  MicOff,
  Radio,
  Volume2,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { VOICE_STATE_META, type VoiceState } from './speechVi'

const STATE_ICONS: Record<VoiceState, typeof Mic> = {
  idle: Mic,
  listening: Radio,
  thinking: LoaderCircle,
  speaking: Volume2,
  muted: MicOff,
  error: CircleAlert,
}

export interface VoiceStateBadgeProps {
  state: VoiceState
  label?: string
  className?: string
}

export function VoiceStateBadge({ state, label, className }: VoiceStateBadgeProps) {
  const meta = VOICE_STATE_META[state]
  const Icon = STATE_ICONS[state]

  return (
    <span
      role="status"
      aria-live="polite"
      data-voice-state={state}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 text-xs font-semibold leading-none whitespace-nowrap',
        className,
      )}
      style={{
        color: `var(${meta.colorVar})`,
        backgroundColor: `var(${meta.softVar})`,
        borderColor: `color-mix(in srgb, var(${meta.colorVar}) 32%, transparent)`,
      }}
    >
      <Icon
        size={13}
        strokeWidth={2}
        aria-hidden="true"
        className={meta.indicatorClass}
      />
      <span>{label ?? meta.label}</span>
    </span>
  )
}

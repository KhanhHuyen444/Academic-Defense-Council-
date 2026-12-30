import { Mic, Square, Volume2 } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import {
  NO_VI_VOICE_MESSAGE,
  UNSUPPORTED_TTS_MESSAGE,
  cancelSpeech,
  speakVietnamese,
  subscribeVietnameseVoice,
  type VoiceState,
} from './speechVi'
import { VoiceStateBadge } from './VoiceStateBadge'

export interface VoiceBarProps {
  disabled?: boolean
  latestAiText?: string
  onTranscriptReady: (text: string) => void
}

/**
 * Thanh điều khiển giọng nói trong phòng phản biện.
 * Giữ nguyên VoiceBarProps và mic mô phỏng, bổ sung phát câu hỏi tiếng Việt (vi-VN nghiêm ngặt)
 * cùng badge trạng thái giọng nói đơn nhất theo Design System D4.2.1.
 */
export const VoiceBar: React.FC<VoiceBarProps> = ({
  disabled = false,
  latestAiText,
  onTranscriptReady,
}) => {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [ttsNotice, setTtsNotice] = useState<string | null>(null)
  const [hasViVoice, setHasViVoice] = useState(false)
  const [ttsSupported, setTtsSupported] = useState(false)
  const resetKey = `${latestAiText ?? ''}::${disabled ? '1' : '0'}`
  const [prevResetKey, setPrevResetKey] = useState(resetKey)

  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey)
    if (voiceState === 'speaking') setVoiceState('idle')
    if (ttsNotice !== null) setTtsNotice(null)
  }

  useEffect(() => {
    return subscribeVietnameseVoice((voice, supported) => {
      setHasViVoice(Boolean(voice))
      setTtsSupported(supported)
    })
  }, [])

  useEffect(() => {
    const stopAll = () => {
      cancelSpeech()
    }
    window.addEventListener('pagehide', stopAll)
    return () => {
      window.removeEventListener('pagehide', stopAll)
      cancelSpeech()
    }
  }, [])

  useEffect(() => {
    cancelSpeech()
  }, [resetKey])

  const handleMockSpeak = () => {
    // Chống chồng tiếng: dừng phát câu hỏi ngay khi bắt đầu nhập bằng mic.
    cancelSpeech()
    setVoiceState('idle')
    setTtsNotice(null)
    onTranscriptReady('[Voice Mock] Em xin trình bày về mục tiêu và phương pháp của đề tài.')
  }

  const handleToggleReadQuestion = () => {
    if (!latestAiText?.trim()) return

    if (voiceState === 'speaking') {
      cancelSpeech()
      setVoiceState('idle')
      return
    }

    setTtsNotice(null)
    let failed = false
    let ended = false
    const result = speakVietnamese(latestAiText, {
      onStart: () => setVoiceState('speaking'),
      onEnd: () => {
        ended = true
        setVoiceState('idle')
      },
      onError: message => {
        failed = true
        setVoiceState('error')
        setTtsNotice(message)
      },
    })

    if (!result.ok) {
      setVoiceState('idle')
      setTtsNotice(result.reason === 'UNSUPPORTED' ? UNSUPPORTED_TTS_MESSAGE : NO_VI_VOICE_MESSAGE)
    } else if (!failed && !ended) {
      setVoiceState('speaking')
    }
  }

  const showQuestionReader = Boolean(latestAiText?.trim())
  const isSpeaking = voiceState === 'speaking'

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={handleMockSpeak}
        aria-label="Mic mô phỏng"
        title={latestAiText ? 'Mic mô phỏng · Thêm lời nói mẫu vào bản nháp' : 'Mic mô phỏng'}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-card text-burgundy transition-colors enabled:hover:border-primary enabled:hover:bg-muted enabled:hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Mic aria-hidden="true" size={19} strokeWidth={1.8} />
      </button>

      {showQuestionReader && (
        <button
          type="button"
          disabled={disabled}
          onClick={handleToggleReadQuestion}
          aria-label={isSpeaking ? 'Dừng đọc câu hỏi' : 'Nghe câu hỏi'}
          title={
            !ttsSupported
              ? UNSUPPORTED_TTS_MESSAGE
              : !hasViVoice
                ? NO_VI_VOICE_MESSAGE
                : isSpeaking
                  ? 'Dừng phát câu hỏi hiện tại'
                  : 'Đọc câu hỏi hiện tại bằng giọng tiếng Việt (vi-VN)'
          }
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-sm border border-border-strong bg-card px-3 text-xs font-semibold text-foreground transition-colors enabled:hover:border-primary enabled:hover:bg-muted enabled:hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSpeaking ? (
            <Square aria-hidden="true" size={14} strokeWidth={2} />
          ) : (
            <Volume2 aria-hidden="true" size={16} strokeWidth={1.8} />
          )}
          <span className="hidden sm:inline">{isSpeaking ? 'Dừng phát' : 'Nghe câu hỏi'}</span>
        </button>
      )}

      {(voiceState !== 'idle' || showQuestionReader) && (
        <VoiceStateBadge state={voiceState} />
      )}

      {ttsNotice && (
        <p
          role="status"
          className="w-full rounded-sm border-l-2 border-status-warning bg-status-warning-soft px-3 py-1.5 text-xs leading-relaxed text-status-warning"
        >
          {ttsNotice}
        </p>
      )}
    </div>
  )
}

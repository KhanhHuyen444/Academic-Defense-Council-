import { Mic, Square, Volume2 } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import {
  NO_VI_VOICE_MESSAGE,
  UNSUPPORTED_TTS_MESSAGE,
  cancelSpeech,
  speakVietnamese,
  subscribeVietnameseVoice,
  type VoiceState,
} from './speechVi'
import {
  UNSUPPORTED_STT_MESSAGE,
  createWebSpeechRecognizer,
  type SpeechRecognizerAdapter,
} from './sttVi'
import { VoiceStateBadge } from './VoiceStateBadge'

export interface VoiceBarProps {
  disabled?: boolean
  latestAiText?: string
  onTranscriptReady: (text: string) => void
  autoRead?: boolean
  autoReadTriggerKey?: string
  interruptSignal?: number
}

interface BarNotice {
  tone: 'warning' | 'danger'
  text: string
}

/**
 * Thanh điều khiển giọng nói trong phòng phản biện:
 * - Chế độ 1: STT vi-VN → bản nháp chỉnh sửa trước khi gửi.
 * - Hỗ trợ Auto-read TTS vi-VN nghiêm ngặt và Ngắt lời tự nhiên (Barge-in) khi sinh viên gõ phím hoặc bấm Mic.
 */
export const VoiceBar: React.FC<VoiceBarProps> = ({
  disabled = false,
  latestAiText,
  onTranscriptReady,
  autoRead = false,
  autoReadTriggerKey,
  interruptSignal = 0,
}) => {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [interimText, setInterimText] = useState('')
  const [notice, setNotice] = useState<BarNotice | null>(null)
  const [hasViVoice, setHasViVoice] = useState(false)
  const [ttsSupported, setTtsSupported] = useState(false)

  const recognizerRef = useRef<SpeechRecognizerAdapter | null>(null)
  const onTranscriptReadyRef = useRef(onTranscriptReady)
  const voiceStateRef = useRef<VoiceState>('idle')
  const lastAutoReadKeyRef = useRef<string | null>(null)
  const prevInterruptRef = useRef(interruptSignal)

  useEffect(() => {
    onTranscriptReadyRef.current = onTranscriptReady
  }, [onTranscriptReady])

  const getRecognizer = () => {
    if (!recognizerRef.current) {
      recognizerRef.current = createWebSpeechRecognizer('vi-VN')
    }
    return recognizerRef.current
  }

  const resetKey = `${latestAiText ?? ''}::${disabled ? '1' : '0'}`
  const [prevResetKey, setPrevResetKey] = useState(resetKey)
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey)
    if (voiceState !== 'idle') setVoiceState('idle')
    if (interimText !== '') setInterimText('')
    if (notice !== null) setNotice(null)
  }

  const [prevAutoRead, setPrevAutoRead] = useState(autoRead)
  if (prevAutoRead !== autoRead) {
    setPrevAutoRead(autoRead)
    if (!autoRead && voiceState === 'speaking') {
      setVoiceState('idle')
    }
  }

  const [prevInterruptState, setPrevInterruptState] = useState(interruptSignal)
  if (prevInterruptState !== interruptSignal) {
    setPrevInterruptState(interruptSignal)
    if (voiceState === 'speaking') {
      setVoiceState('idle')
    }
  }

  useEffect(() => {
    return subscribeVietnameseVoice((voice, supported) => {
      setHasViVoice(Boolean(voice))
      setTtsSupported(supported)
    })
  }, [])

  useEffect(() => {
    const stopAll = () => {
      recognizerRef.current?.abort()
      cancelSpeech()
    }
    window.addEventListener('pagehide', stopAll)
    return () => {
      window.removeEventListener('pagehide', stopAll)
      stopAll()
    }
  }, [])

  useEffect(() => {
    recognizerRef.current?.abort()
    cancelSpeech()
  }, [resetKey])

  // Barge-in khi sinh viên bắt đầu gõ phím / chỉnh sửa câu trả lời (chạy trước khi đồng bộ voiceStateRef).
  useEffect(() => {
    if (prevInterruptRef.current !== interruptSignal) {
      prevInterruptRef.current = interruptSignal
      if (voiceStateRef.current === 'speaking') {
        cancelSpeech()
        voiceStateRef.current = 'idle'
      }
    }
  }, [interruptSignal])

  // Tự động đọc câu hỏi mới khi công tắc "Tự đọc" đang bật.
  const effectiveAutoReadKey = autoReadTriggerKey ?? latestAiText ?? ''
  useEffect(() => {
    if (!autoRead) {
      lastAutoReadKeyRef.current = null
      if (voiceStateRef.current === 'speaking') {
        cancelSpeech()
        voiceStateRef.current = 'idle'
      }
      return
    }

    if (disabled || !latestAiText?.trim()) return
    if (lastAutoReadKeyRef.current === effectiveAutoReadKey) return
    if (voiceStateRef.current === 'listening' || voiceStateRef.current === 'speaking') return

    lastAutoReadKeyRef.current = effectiveAutoReadKey
    let failed = false
    let ended = false
    const result = speakVietnamese(latestAiText, {
      onStart: () => {
        voiceStateRef.current = 'speaking'
        setVoiceState('speaking')
      },
      onEnd: () => {
        ended = true
        voiceStateRef.current = 'idle'
        setVoiceState('idle')
      },
      onError: message => {
        failed = true
        voiceStateRef.current = 'error'
        setVoiceState('error')
        setNotice({ tone: 'danger', text: message })
      },
    })

    if (!result.ok) {
      const warningText =
        result.reason === 'UNSUPPORTED' ? UNSUPPORTED_TTS_MESSAGE : NO_VI_VOICE_MESSAGE
      queueMicrotask(() => {
        setVoiceState('idle')
        setNotice({ tone: 'warning', text: warningText })
      })
    } else if (!failed && !ended) {
      queueMicrotask(() => {
        if (!failed && !ended) {
          voiceStateRef.current = 'speaking'
          setVoiceState('speaking')
        }
      })
    }
  }, [autoRead, effectiveAutoReadKey, disabled, latestAiText])

  // Đồng bộ voiceStateRef sau cùng để các effect barge-in/autoRead luôn thấy trạng thái trước đó.
  useEffect(() => {
    voiceStateRef.current = voiceState
  }, [voiceState])

  const handleToggleMic = () => {
    if (disabled) return

    const recognizer = getRecognizer()

    if (voiceState === 'listening') {
      recognizer.stop()
      setInterimText('')
      setVoiceState('idle')
      return
    }

    // Chống chồng tiếng 2 chiều (Barge-in): dừng phát TTS ngay khi bấm Mic.
    cancelSpeech()
    setInterimText('')
    setNotice(null)

    if (!recognizer.isSupported()) {
      setVoiceState('idle')
      setNotice({ tone: 'warning', text: UNSUPPORTED_STT_MESSAGE })
      return
    }

    let failed = false
    let ended = false
    const started = recognizer.start({
      onStart: () => {
        setVoiceState('listening')
      },
      onInterim: text => {
        setInterimText(text)
      },
      onFinal: finalText => {
        setInterimText('')
        onTranscriptReadyRef.current(finalText)
      },
      onError: (code, message) => {
        failed = true
        setInterimText('')
        if (code === 'unsupported') {
          setVoiceState('idle')
          setNotice({ tone: 'warning', text: message })
          return
        }
        setVoiceState('error')
        setNotice({ tone: 'danger', text: message })
      },
      onEnd: () => {
        ended = true
        setInterimText('')
        setVoiceState(prev => (prev === 'listening' ? 'idle' : prev))
      },
    })

    if (started && !failed && !ended) {
      setVoiceState('listening')
    }
  }

  const handleToggleReadQuestion = () => {
    if (disabled || !latestAiText?.trim()) return

    if (voiceState === 'speaking') {
      cancelSpeech()
      setVoiceState('idle')
      return
    }

    // Chống chồng tiếng 2 chiều: abort() STT đang nghe để tránh onError/onFinal trễ ghi đè trạng thái speaking.
    if (voiceState === 'listening') {
      recognizerRef.current?.abort()
      setInterimText('')
    }

    setNotice(null)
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
        setNotice({ tone: 'danger', text: message })
      },
    })

    if (!result.ok) {
      setVoiceState('idle')
      setNotice({
        tone: 'warning',
        text: result.reason === 'UNSUPPORTED' ? UNSUPPORTED_TTS_MESSAGE : NO_VI_VOICE_MESSAGE,
      })
    } else if (!failed && !ended) {
      setVoiceState('speaking')
    }
  }

  const showQuestionReader = Boolean(latestAiText?.trim())
  const isListening = voiceState === 'listening'
  const isSpeaking = voiceState === 'speaking'
  const readButtonLabel = isSpeaking ? 'Dừng phát' : autoRead ? 'Nghe lại' : 'Nghe câu hỏi'

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={handleToggleMic}
        aria-label={isListening ? 'Dừng ghi âm' : 'Nhập bằng giọng nói'}
        aria-pressed={isListening}
        title={
          isListening
            ? 'Dừng nhận diện giọng nói'
            : 'Nói tiếng Việt (vi-VN) để chuyển thành văn bản trước khi gửi'
        }
        className={
          isListening
            ? 'inline-flex size-11 shrink-0 items-center justify-center rounded-sm border border-primary bg-primary text-primary-foreground transition-colors enabled:hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50'
            : 'inline-flex size-11 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-card text-burgundy transition-colors enabled:hover:border-primary enabled:hover:bg-muted enabled:hover:text-primary disabled:cursor-not-allowed disabled:opacity-50'
        }
      >
        {isListening ? (
          <Square aria-hidden="true" size={16} strokeWidth={2} />
        ) : (
          <Mic aria-hidden="true" size={19} strokeWidth={1.8} />
        )}
      </button>

      {showQuestionReader && (
        <button
          type="button"
          disabled={disabled}
          onClick={handleToggleReadQuestion}
          aria-label={isSpeaking ? 'Dừng đọc câu hỏi' : readButtonLabel}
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
          <span className="hidden sm:inline">{readButtonLabel}</span>
        </button>
      )}

      {voiceState !== 'idle' && (
        <VoiceStateBadge state={voiceState} />
      )}

      {isListening && interimText && (
        <p
          aria-live="polite"
          data-voice-interim
          className="w-full rounded-sm border-l-2 border-primary/60 bg-muted/45 px-3 py-1.5 text-xs italic leading-relaxed text-muted-foreground"
        >
          Đang nghe: “{interimText}”
        </p>
      )}

      {notice && (
        <p
          role={notice.tone === 'danger' ? 'alert' : 'status'}
          className={
            notice.tone === 'danger'
              ? 'w-full rounded-sm border-l-2 border-status-danger bg-status-danger-soft px-3 py-1.5 text-xs font-medium leading-relaxed text-status-danger'
              : 'w-full rounded-sm border-l-2 border-status-warning bg-status-warning-soft px-3 py-1.5 text-xs leading-relaxed text-status-warning'
          }
        >
          {notice.text}
        </p>
      )}
    </div>
  )
}

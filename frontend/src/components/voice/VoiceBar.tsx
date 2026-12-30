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
  const autoReadTimerRef = useRef<number | null>(null)
  const prevInterruptRef = useRef(interruptSignal)

  const clearAutoReadTimer = () => {
    if (autoReadTimerRef.current !== null) {
      window.clearTimeout(autoReadTimerRef.current)
      autoReadTimerRef.current = null
    }
  }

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
      clearAutoReadTimer()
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
    clearAutoReadTimer()
    recognizerRef.current?.abort()
    cancelSpeech()
    voiceStateRef.current = 'idle'
  }, [resetKey])

  const effectiveAutoReadKey = autoReadTriggerKey ?? latestAiText ?? ''

  // Barge-in khi sinh viên bắt đầu gõ phím / chỉnh sửa câu trả lời (chạy trước khi đồng bộ voiceStateRef).
  useEffect(() => {
    if (prevInterruptRef.current !== interruptSignal) {
      prevInterruptRef.current = interruptSignal
      if (autoReadTimerRef.current !== null) {
        clearAutoReadTimer()
        lastAutoReadKeyRef.current = effectiveAutoReadKey
      }
      if (voiceStateRef.current === 'speaking') {
        cancelSpeech()
        voiceStateRef.current = 'idle'
      }
    }
  }, [interruptSignal, effectiveAutoReadKey])

  // Tự động đọc câu hỏi mới khi công tắc "Tự đọc" đang bật (trì hoãn 100ms để tránh Chrome/Edge hủy utterance sau cancel()).
  useEffect(() => {
    clearAutoReadTimer()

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

    const timerId = window.setTimeout(() => {
      if (autoReadTimerRef.current === timerId) {
        autoReadTimerRef.current = null
      }
      if (disabled || !autoRead || !latestAiText?.trim()) return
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
        setVoiceState('idle')
        setNotice({
          tone: 'warning',
          text: result.reason === 'UNSUPPORTED' ? UNSUPPORTED_TTS_MESSAGE : NO_VI_VOICE_MESSAGE,
        })
      } else if (!failed && !ended) {
        voiceStateRef.current = 'speaking'
        setVoiceState('speaking')
      }
    }, 100)

    autoReadTimerRef.current = timerId
    return () => {
      window.clearTimeout(timerId)
      if (autoReadTimerRef.current === timerId) {
        autoReadTimerRef.current = null
      }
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

    // Chống chồng tiếng 2 chiều (Barge-in): hủy lịch tự đọc (nếu đang chờ 100ms) và dừng phát TTS ngay khi bấm Mic.
    clearAutoReadTimer()
    lastAutoReadKeyRef.current = effectiveAutoReadKey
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

    clearAutoReadTimer()
    lastAutoReadKeyRef.current = effectiveAutoReadKey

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
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
      {isListening && interimText && (
        <p
          aria-live="polite"
          data-voice-interim
          title={interimText}
          className="mr-auto min-w-0 max-w-full truncate rounded-sm border-l-2 border-primary/60 bg-muted/45 px-2.5 py-1.5 text-xs italic leading-snug text-muted-foreground"
        >
          Đang nghe: “{interimText}”
        </p>
      )}

      <div className="flex shrink-0 items-center gap-2">
        {voiceState !== 'idle' && (
          <VoiceStateBadge state={voiceState} />
        )}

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
      </div>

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

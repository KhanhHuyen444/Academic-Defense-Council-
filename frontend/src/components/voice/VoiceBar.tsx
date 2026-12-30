import { Mic, Square, Volume2 } from 'lucide-react'
import React, { useCallback, useEffect, useRef, useState } from 'react'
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

const AUTO_READ_DELAY_MS = 100
const AUTO_MIC_DELAY_MS = 250
const SILENCE_TIMEOUT_MS = 2000

export interface VoiceBarProps {
  disabled?: boolean
  latestAiText?: string
  onTranscriptReady: (text: string) => void
  handsFree?: boolean
  autoRead?: boolean
  autoReadTriggerKey?: string
  interruptSignal?: number
  canAutoSubmit?: boolean
  onAutoSubmit?: () => void
}

interface BarNotice {
  tone: 'warning' | 'danger'
  text: string
}

/**
 * Thanh điều khiển giọng nói trong phòng phản biện:
 * - Chế độ 1: STT vi-VN → bản nháp chỉnh sửa trước khi gửi + TTS vi-VN nghiêm ngặt.
 * - Chế độ 2 (Vấn đáp tự động): tự đọc câu hỏi (100ms) → tự mở Mic (250ms) → im lặng 2 giây tự chốt chữ & tự gửi (có Barge-in).
 */
export const VoiceBar: React.FC<VoiceBarProps> = ({
  disabled = false,
  latestAiText,
  onTranscriptReady,
  handsFree = false,
  autoRead = false,
  autoReadTriggerKey,
  interruptSignal = 0,
  canAutoSubmit = false,
  onAutoSubmit,
}) => {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [interimText, setInterimText] = useState('')
  const [pendingAutoSubmit, setPendingAutoSubmit] = useState(false)
  const [notice, setNotice] = useState<BarNotice | null>(null)
  const [hasViVoice, setHasViVoice] = useState(false)
  const [ttsSupported, setTtsSupported] = useState(false)

  const recognizerRef = useRef<SpeechRecognizerAdapter | null>(null)
  const onTranscriptReadyRef = useRef(onTranscriptReady)
  const onAutoSubmitRef = useRef(onAutoSubmit)
  const voiceStateRef = useRef<VoiceState>('idle')
  const handsFreeRef = useRef(handsFree)
  const disabledRef = useRef(disabled)
  const lastAutoReadKeyRef = useRef<string | null>(null)
  const prevInterruptRef = useRef(interruptSignal)

  const autoReadTimerRef = useRef<number | null>(null)
  const autoMicTimerRef = useRef<number | null>(null)
  const silenceTimerRef = useRef<number | null>(null)

  const ttsInterruptedRef = useRef(false)
  const sttUserStoppedRef = useRef(false)
  const hasSpokenInSessionRef = useRef(false)
  const latestInterimRef = useRef('')
  const flushedInterimRef = useRef(false)
  const autoSubmitDispatchedRef = useRef(false)

  const clearAutoReadTimer = useCallback(() => {
    if (autoReadTimerRef.current !== null) {
      window.clearTimeout(autoReadTimerRef.current)
      autoReadTimerRef.current = null
    }
  }, [])

  const clearAutoMicTimer = useCallback(() => {
    if (autoMicTimerRef.current !== null) {
      window.clearTimeout(autoMicTimerRef.current)
      autoMicTimerRef.current = null
    }
  }, [])

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current)
      silenceTimerRef.current = null
    }
  }, [])

  const clearAllTimers = useCallback(() => {
    clearAutoReadTimer()
    clearAutoMicTimer()
    clearSilenceTimer()
  }, [clearAutoReadTimer, clearAutoMicTimer, clearSilenceTimer])

  useEffect(() => {
    onTranscriptReadyRef.current = onTranscriptReady
  }, [onTranscriptReady])

  useEffect(() => {
    onAutoSubmitRef.current = onAutoSubmit
  }, [onAutoSubmit])

  useEffect(() => {
    handsFreeRef.current = handsFree
  }, [handsFree])

  useEffect(() => {
    disabledRef.current = disabled
  }, [disabled])

  const getRecognizer = () => {
    if (!recognizerRef.current) {
      recognizerRef.current = createWebSpeechRecognizer('vi-VN')
    }
    return recognizerRef.current
  }

  const flushPendingInterim = () => {
    if (flushedInterimRef.current) return
    const pendingText = latestInterimRef.current.trim()
    latestInterimRef.current = ''
    if (pendingText) {
      flushedInterimRef.current = true
      onTranscriptReadyRef.current(pendingText)
    }
  }

  const startListeningSession = (forHandsFree: boolean) => {
    if (disabledRef.current) return

    const recognizer = getRecognizer()
    clearAllTimers()
    setPendingAutoSubmit(false)
    autoSubmitDispatchedRef.current = false
    setInterimText('')
    setNotice(null)

    if (!recognizer.isSupported()) {
      voiceStateRef.current = 'idle'
      setVoiceState('idle')
      setNotice({ tone: 'warning', text: UNSUPPORTED_STT_MESSAGE })
      return
    }

    sttUserStoppedRef.current = false
    hasSpokenInSessionRef.current = false
    latestInterimRef.current = ''
    flushedInterimRef.current = false

    const armSilenceTimer = () => {
      clearSilenceTimer()
      if (!forHandsFree || !handsFreeRef.current) return
      silenceTimerRef.current = window.setTimeout(() => {
        silenceTimerRef.current = null
        if (!handsFreeRef.current || disabledRef.current || sttUserStoppedRef.current) return
        if (!hasSpokenInSessionRef.current) return

        // Đủ 2 giây im lặng: chốt chữ còn kẹt ở interim, đánh dấu đã dừng để onEnd không bắn trùng, rồi kích hoạt tự gửi qua effect.
        flushPendingInterim()
        setInterimText('')
        sttUserStoppedRef.current = true
        recognizerRef.current?.stop()
        voiceStateRef.current = 'idle'
        setVoiceState('idle')
        autoSubmitDispatchedRef.current = false
        setPendingAutoSubmit(true)
      }, SILENCE_TIMEOUT_MS)
    }

    let failed = false
    let ended = false
    const started = recognizer.start({
      onStart: () => {
        voiceStateRef.current = 'listening'
        setVoiceState('listening')
      },
      onInterim: text => {
        if (flushedInterimRef.current) return
        setInterimText(text)
        const trimmed = text.trim()
        if (trimmed) {
          latestInterimRef.current = trimmed
          hasSpokenInSessionRef.current = true
          if (forHandsFree && handsFreeRef.current) {
            armSilenceTimer()
          }
        }
      },
      onFinal: finalText => {
        if (flushedInterimRef.current) return
        setInterimText('')
        latestInterimRef.current = ''
        const trimmed = finalText.trim()
        if (trimmed) {
          hasSpokenInSessionRef.current = true
          onTranscriptReadyRef.current(trimmed)
          if (forHandsFree && handsFreeRef.current) {
            armSilenceTimer()
          }
        }
      },
      onError: (code, message) => {
        failed = true
        clearSilenceTimer()
        latestInterimRef.current = ''
        setInterimText('')
        if (code === 'unsupported') {
          voiceStateRef.current = 'idle'
          setVoiceState('idle')
          setNotice({ tone: 'warning', text: message })
          return
        }
        voiceStateRef.current = 'error'
        setVoiceState('error')
        setNotice({ tone: 'danger', text: message })
      },
      onEnd: () => {
        ended = true
        clearSilenceTimer()
        setInterimText('')
        const shouldAutoSubmit =
          forHandsFree &&
          !failed &&
          !sttUserStoppedRef.current &&
          handsFreeRef.current &&
          !disabledRef.current &&
          hasSpokenInSessionRef.current

        if (voiceStateRef.current === 'listening') {
          voiceStateRef.current = 'idle'
          setVoiceState('idle')
        }

        if (shouldAutoSubmit) {
          flushPendingInterim()
          autoSubmitDispatchedRef.current = false
          setPendingAutoSubmit(true)
        }
      },
    })

    if (started && !failed && !ended) {
      voiceStateRef.current = 'listening'
      setVoiceState('listening')
    }
  }

  const startListeningSessionRef = useRef(startListeningSession)
  useEffect(() => {
    startListeningSessionRef.current = startListeningSession
  })

  const resetKey = `${latestAiText ?? ''}::${disabled ? '1' : '0'}`
  const [prevResetKey, setPrevResetKey] = useState(resetKey)
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey)
    if (voiceState !== 'idle') setVoiceState('idle')
    if (interimText !== '') setInterimText('')
    if (pendingAutoSubmit) setPendingAutoSubmit(false)
    if (notice !== null) setNotice(null)
  }

  const [prevAutoRead, setPrevAutoRead] = useState(autoRead)
  if (prevAutoRead !== autoRead) {
    setPrevAutoRead(autoRead)
    if (!autoRead) {
      if (voiceState === 'speaking' || voiceState === 'listening') setVoiceState('idle')
      if (interimText !== '') setInterimText('')
      if (pendingAutoSubmit) setPendingAutoSubmit(false)
    }
  }

  const [prevInterruptState, setPrevInterruptState] = useState(interruptSignal)
  if (prevInterruptState !== interruptSignal) {
    setPrevInterruptState(interruptSignal)
    if (voiceState === 'speaking') setVoiceState('idle')
    if (pendingAutoSubmit) setPendingAutoSubmit(false)
  }

  useEffect(() => {
    return subscribeVietnameseVoice((voice, supported) => {
      setHasViVoice(Boolean(voice))
      setTtsSupported(supported)
    })
  }, [])

  useEffect(() => {
    const stopAll = () => {
      clearAllTimers()
      ttsInterruptedRef.current = true
      sttUserStoppedRef.current = true
      latestInterimRef.current = ''
      recognizerRef.current?.abort()
      cancelSpeech()
    }
    window.addEventListener('pagehide', stopAll)
    return () => {
      window.removeEventListener('pagehide', stopAll)
      stopAll()
    }
  }, [clearAllTimers])

  useEffect(() => {
    clearAllTimers()
    ttsInterruptedRef.current = true
    sttUserStoppedRef.current = true
    latestInterimRef.current = ''
    flushedInterimRef.current = false
    autoSubmitDispatchedRef.current = false
    recognizerRef.current?.abort()
    cancelSpeech()
    voiceStateRef.current = 'idle'
  }, [resetKey, clearAllTimers])

  const trimmedAiText = latestAiText?.trim() ?? ''
  const effectiveAutoReadKey = autoReadTriggerKey
    ? `${autoReadTriggerKey}::${trimmedAiText}`
    : trimmedAiText

  // Barge-in khi sinh viên bắt đầu gõ phím / chỉnh sửa câu trả lời (chạy trước khi đồng bộ voiceStateRef).
  useEffect(() => {
    if (prevInterruptRef.current !== interruptSignal) {
      prevInterruptRef.current = interruptSignal
      if (autoReadTimerRef.current !== null) {
        lastAutoReadKeyRef.current = effectiveAutoReadKey
      }
      clearAllTimers()
      sttUserStoppedRef.current = true
      autoSubmitDispatchedRef.current = true
      if (voiceStateRef.current === 'speaking') {
        ttsInterruptedRef.current = true
        cancelSpeech()
        voiceStateRef.current = 'idle'
      }
    }
  }, [interruptSignal, effectiveAutoReadKey, clearAllTimers])

  // Thực thi tự gửi sau khi React đã commit draft.text mới (tránh stale-closure khi gọi cùng tick với onTranscriptReady).
  useEffect(() => {
    if (!pendingAutoSubmit || !handsFree || disabled || !canAutoSubmit) return
    if (autoSubmitDispatchedRef.current) return
    autoSubmitDispatchedRef.current = true
    queueMicrotask(() => setPendingAutoSubmit(false))
    onAutoSubmitRef.current?.()
  }, [pendingAutoSubmit, canAutoSubmit, disabled, handsFree])

  // Tự động đọc câu hỏi mới khi bật Vấn đáp tự động (trì hoãn 100ms để tránh Chrome/Edge hủy utterance sau cancel()).
  useEffect(() => {
    clearAutoReadTimer()

    if (!autoRead) {
      clearAllTimers()
      lastAutoReadKeyRef.current = null
      latestInterimRef.current = ''
      if (voiceStateRef.current === 'speaking') {
        ttsInterruptedRef.current = true
        cancelSpeech()
        voiceStateRef.current = 'idle'
      }
      if (voiceStateRef.current === 'listening') {
        sttUserStoppedRef.current = true
        recognizerRef.current?.abort()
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
      if (disabledRef.current || !autoRead || !latestAiText?.trim()) return
      if (lastAutoReadKeyRef.current === effectiveAutoReadKey) return
      if (voiceStateRef.current === 'listening' || voiceStateRef.current === 'speaking') return

      lastAutoReadKeyRef.current = effectiveAutoReadKey
      ttsInterruptedRef.current = false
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

          // Bước 2: Sau khi đọc xong tự nhiên ở chế độ Vấn đáp tự động, chờ 250ms hết vọng loa rồi tự mở Mic.
          if (!ttsInterruptedRef.current && !failed && handsFreeRef.current && !disabledRef.current) {
            clearAutoMicTimer()
            const micTimerId = window.setTimeout(() => {
              if (autoMicTimerRef.current === micTimerId) {
                autoMicTimerRef.current = null
              }
              if (!handsFreeRef.current || disabledRef.current) return
              if (voiceStateRef.current === 'listening' || voiceStateRef.current === 'speaking') return
              startListeningSessionRef.current(true)
            }, AUTO_MIC_DELAY_MS)
            autoMicTimerRef.current = micTimerId
          }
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
    }, AUTO_READ_DELAY_MS)

    autoReadTimerRef.current = timerId
    return () => {
      window.clearTimeout(timerId)
      if (autoReadTimerRef.current === timerId) {
        autoReadTimerRef.current = null
      }
    }
  }, [autoRead, effectiveAutoReadKey, disabled, latestAiText, clearAllTimers, clearAutoMicTimer, clearAutoReadTimer])

  // Đồng bộ voiceStateRef sau cùng để các effect barge-in/autoRead luôn thấy trạng thái trước đó.
  useEffect(() => {
    voiceStateRef.current = voiceState
  }, [voiceState])

  const handleToggleMic = () => {
    if (disabled) return

    clearAllTimers()
    setPendingAutoSubmit(false)
    autoSubmitDispatchedRef.current = true
    lastAutoReadKeyRef.current = effectiveAutoReadKey

    if (voiceState === 'listening') {
      sttUserStoppedRef.current = true
      // Nếu sinh viên bấm dừng tay khi đang nói, chốt nốt interim vào khung trả lời để sửa/gửi tay (không tự gửi).
      flushPendingInterim()
      recognizerRef.current?.stop()
      setInterimText('')
      voiceStateRef.current = 'idle'
      setVoiceState('idle')
      return
    }

    // Chống chồng tiếng 2 chiều (Barge-in): hủy TTS ngay khi bấm Mic.
    ttsInterruptedRef.current = true
    cancelSpeech()
    startListeningSession(false)
  }

  const handleToggleReadQuestion = () => {
    if (disabled || !latestAiText?.trim()) return

    clearAllTimers()
    setPendingAutoSubmit(false)
    autoSubmitDispatchedRef.current = true
    lastAutoReadKeyRef.current = effectiveAutoReadKey

    if (voiceState === 'speaking') {
      ttsInterruptedRef.current = true
      cancelSpeech()
      voiceStateRef.current = 'idle'
      setVoiceState('idle')
      return
    }

    // Chống chồng tiếng 2 chiều: abort() STT đang nghe để tránh onError/onFinal trễ ghi đè trạng thái speaking.
    if (voiceState === 'listening') {
      sttUserStoppedRef.current = true
      latestInterimRef.current = ''
      recognizerRef.current?.abort()
      setInterimText('')
    }

    setNotice(null)
    ttsInterruptedRef.current = false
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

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
}

interface BarNotice {
  tone: 'warning' | 'danger'
  text: string
}

/**
 * Thanh điều khiển giọng nói trong phòng phản biện (Chế độ 1: STT vi-VN → bản nháp chỉnh sửa trước khi gửi).
 * Giữ nguyên VoiceBarProps, chống chồng tiếng 2 chiều giữa Mic (STT) và Loa (TTS vi-VN nghiêm ngặt).
 */
export const VoiceBar: React.FC<VoiceBarProps> = ({
  disabled = false,
  latestAiText,
  onTranscriptReady,
}) => {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [interimText, setInterimText] = useState('')
  const [notice, setNotice] = useState<BarNotice | null>(null)
  const [hasViVoice, setHasViVoice] = useState(false)
  const [ttsSupported, setTtsSupported] = useState(false)

  const recognizerRef = useRef<SpeechRecognizerAdapter | null>(null)
  const onTranscriptReadyRef = useRef(onTranscriptReady)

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

  const handleToggleMic = () => {
    if (disabled) return

    const recognizer = getRecognizer()

    if (voiceState === 'listening') {
      recognizer.stop()
      setInterimText('')
      setVoiceState('idle')
      return
    }

    // Chống chồng tiếng 2 chiều: dừng phát TTS ngay khi bắt đầu thu giọng nói.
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

    // Chống chồng tiếng 2 chiều: dừng STT nếu đang nghe trước khi phát câu hỏi.
    if (voiceState === 'listening') {
      recognizerRef.current?.stop()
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

export type SttErrorCode =
  | 'not-allowed'
  | 'service-not-allowed'
  | 'no-speech'
  | 'audio-capture'
  | 'network'
  | 'aborted'
  | 'unsupported'
  | 'unknown'

export interface SpeechRecognizerCallbacks {
  onStart?: () => void
  onInterim?: (text: string) => void
  onFinal?: (text: string) => void
  onEnd?: () => void
  onError?: (code: SttErrorCode, vietnameseMessage: string) => void
}

/**
 * Tầng Adapter nhận diện giọng nói tách rời hoàn toàn khỏi UI.
 * Có thể thay thế bằng Whisper / Backend STT sau này mà không cần sửa VoiceBar.
 */
export interface SpeechRecognizerAdapter {
  isSupported(): boolean
  start(callbacks: SpeechRecognizerCallbacks): boolean
  stop(): void
  abort(): void
}

interface BrowserSpeechRecognitionAlternative {
  readonly transcript: string
}

interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean
  readonly length: number
  readonly [index: number]: BrowserSpeechRecognitionAlternative
}

interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number
  readonly results: {
    readonly length: number
    readonly [index: number]: BrowserSpeechRecognitionResult
  }
}

interface BrowserSpeechRecognitionErrorEvent {
  readonly error?: string
}

interface BrowserSpeechRecognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  onstart: (() => void) | null
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition

interface WindowWithSpeechRecognition extends Window {
  SpeechRecognition?: BrowserSpeechRecognitionCtor
  webkitSpeechRecognition?: BrowserSpeechRecognitionCtor
}

export const UNSUPPORTED_STT_MESSAGE =
  'Trình duyệt hiện tại chưa hỗ trợ nhận diện giọng nói tiếng Việt (Web Speech API). Vui lòng dùng Chrome/Edge hoặc nhập câu trả lời bằng văn bản.'

export function mapSttErrorToVietnamese(rawCode?: string): {
  code: SttErrorCode
  message: string
} {
  switch (rawCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return {
        code: rawCode,
        message:
          'Trình duyệt chưa được cấp quyền sử dụng micro. Hãy bấm biểu tượng ổ khóa bên trái thanh địa chỉ → chọn Cho phép Micrô rồi thử lại.',
      }
    case 'no-speech':
      return {
        code: 'no-speech',
        message: 'Chưa nghe thấy giọng nói. Hãy nói rõ hơn vào micro hoặc thử lại.',
      }
    case 'audio-capture':
      return {
        code: 'audio-capture',
        message:
          'Không tìm thấy thiết bị micro khả dụng. Vui lòng kiểm tra kết nối micro rồi thử lại.',
      }
    case 'network':
      return {
        code: 'network',
        message:
          'Lỗi kết nối dịch vụ nhận diện giọng nói. Vui lòng kiểm tra mạng hoặc nhập văn bản trực tiếp.',
      }
    case 'aborted':
      return {
        code: 'aborted',
        message: '',
      }
    case 'unsupported':
      return {
        code: 'unsupported',
        message: UNSUPPORTED_STT_MESSAGE,
      }
    default:
      return {
        code: 'unknown',
        message:
          'Không thể nhận diện giọng nói lúc này. Bạn có thể thử lại hoặc nhập văn bản trực tiếp.',
      }
  }
}

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const win = window as WindowWithSpeechRecognition
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null
}

export function isSttSupported(): boolean {
  return getSpeechRecognitionCtor() !== null
}

export function createWebSpeechRecognizer(lang = 'vi-VN'): SpeechRecognizerAdapter {
  let active: BrowserSpeechRecognition | null = null
  let intentionalStop = false

  const clearInstance = (instance: BrowserSpeechRecognition) => {
    instance.onstart = null
    instance.onresult = null
    instance.onerror = null
    instance.onend = null
    if (active === instance) {
      active = null
    }
  }

  return {
    isSupported() {
      return isSttSupported()
    },

    start(callbacks) {
      const Ctor = getSpeechRecognitionCtor()
      if (!Ctor) {
        callbacks.onError?.('unsupported', UNSUPPORTED_STT_MESSAGE)
        return false
      }

      if (active) {
        this.abort()
      }

      intentionalStop = false
      const recognition = new Ctor()
      recognition.lang = lang
      recognition.interimResults = true
      recognition.continuous = true
      active = recognition

      recognition.onstart = () => {
        if (active !== recognition) return
        callbacks.onStart?.()
      }

      recognition.onresult = event => {
        if (active !== recognition) return
        const finalParts: string[] = []
        const interimParts: string[] = []

        const startIdx = Math.max(0, event.resultIndex ?? 0)
        for (let i = startIdx; i < event.results.length; i++) {
          const result = event.results[i]
          const transcript = result?.[0]?.transcript ?? ''
          if (!transcript) continue
          if (result.isFinal) {
            finalParts.push(transcript.trim())
          } else {
            interimParts.push(transcript.trim())
          }
        }

        const interimText = interimParts.filter(Boolean).join(' ').trim()
        callbacks.onInterim?.(interimText)

        const finalText = finalParts.filter(Boolean).join(' ').trim()
        if (finalText) {
          callbacks.onFinal?.(finalText)
        }
      }

      recognition.onerror = event => {
        if (active !== recognition) return
        if (event.error === 'aborted' && intentionalStop) {
          return
        }
        const mapped = mapSttErrorToVietnamese(event.error)
        if (mapped.code === 'aborted' && !mapped.message) return
        callbacks.onError?.(mapped.code, mapped.message)
      }

      recognition.onend = () => {
        const wasCurrent = active === recognition
        clearInstance(recognition)
        if (wasCurrent) {
          callbacks.onEnd?.()
        }
      }

      try {
        recognition.start()
        return true
      } catch {
        clearInstance(recognition)
        const mapped = mapSttErrorToVietnamese('unknown')
        callbacks.onError?.(mapped.code, mapped.message)
        return false
      }
    },

    stop() {
      if (!active) return
      intentionalStop = true
      try {
        active.stop()
      } catch {
        // Ignore invalid state errors on stop.
      }
    },

    abort() {
      if (!active) return
      intentionalStop = true
      const instance = active
      clearInstance(instance)
      try {
        instance.abort()
      } catch {
        // Ignore invalid state errors on abort.
      }
    },
  }
}

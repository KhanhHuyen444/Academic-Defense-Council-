export type VoiceState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'error'

export interface VoiceStateMeta {
  label: string
  colorVar: string
  softVar: string
  indicatorClass?: string
}

export const VOICE_STATE_META: Record<VoiceState, VoiceStateMeta> = {
  idle: {
    label: 'Sẵn sàng',
    colorVar: '--adc-voice-idle',
    softVar: '--adc-voice-idle-soft',
  },
  listening: {
    label: 'Đang thu âm',
    colorVar: '--adc-voice-listening',
    softVar: '--adc-voice-listening-soft',
    indicatorClass: 'voice-indicator-listening',
  },
  thinking: {
    label: 'Đang xử lý',
    colorVar: '--adc-voice-thinking',
    softVar: '--adc-voice-thinking-soft',
    indicatorClass: 'voice-indicator-thinking',
  },
  speaking: {
    label: 'Đang phát',
    colorVar: '--adc-voice-speaking',
    softVar: '--adc-voice-speaking-soft',
    indicatorClass: 'voice-indicator-speaking',
  },
  muted: {
    label: 'Đã tắt tiếng',
    colorVar: '--adc-voice-muted',
    softVar: '--adc-voice-muted-soft',
  },
  error: {
    label: 'Lỗi thiết bị',
    colorVar: '--adc-voice-error',
    softVar: '--adc-voice-error-soft',
  },
}

export const NO_VI_VOICE_MESSAGE =
  'Thiết bị hoặc trình duyệt hiện chưa có giọng đọc tiếng Việt (vi-VN). Hệ thống không đọc bằng giọng tiếng Anh hay giọng mặc định khác.'

export const UNSUPPORTED_TTS_MESSAGE =
  'Trình duyệt hiện tại không hỗ trợ phát giọng nói (Web Speech Synthesis).'

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  )
}

export function findVietnameseVoice(
  voices?: readonly SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  if (!isSpeechSynthesisSupported() && !voices) return null
  const list = voices ?? window.speechSynthesis.getVoices()
  if (!list || list.length === 0) return null

  const viVoices = list.filter(v => v.lang.toLowerCase().startsWith('vi'))
  if (viVoices.length === 0) return null

  const exactViVn = viVoices.find(v => v.lang.toLowerCase() === 'vi-vn')
  return exactViVn ?? viVoices[0]
}

export function subscribeVietnameseVoice(
  onChange: (voice: SpeechSynthesisVoice | null, supported: boolean) => void,
): () => void {
  if (!isSpeechSynthesisSupported()) {
    onChange(null, false)
    return () => {}
  }

  const synth = window.speechSynthesis
  const update = () => {
    onChange(findVietnameseVoice(synth.getVoices()), true)
  }

  update()

  if (typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', update)
    return () => {
      synth.removeEventListener('voiceschanged', update)
    }
  }

  const prevHandler = synth.onvoiceschanged
  synth.onvoiceschanged = update
  return () => {
    if (synth.onvoiceschanged === update) {
      synth.onvoiceschanged = prevHandler ?? null
    }
  }
}

let activeUtterance: SpeechSynthesisUtterance | null = null
let speakSeq = 0

export function cancelSpeech(): void {
  speakSeq += 1
  activeUtterance = null
  if (isSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel()
  }
}

export type SpeakResult =
  | { ok: true }
  | { ok: false; reason: 'UNSUPPORTED' | 'NO_VI_VOICE' }

export function speakVietnamese(
  rawText: string,
  handlers: {
    onStart?: () => void
    onEnd?: () => void
    onError?: (message: string) => void
  } = {},
): SpeakResult {
  if (!isSpeechSynthesisSupported()) {
    return { ok: false, reason: 'UNSUPPORTED' }
  }

  const voice = findVietnameseVoice()
  if (!voice) {
    return { ok: false, reason: 'NO_VI_VOICE' }
  }

  const text = rawText.replace(/^\[DEMO\]\s*/, '').trim()
  if (!text) {
    handlers.onEnd?.()
    return { ok: true }
  }

  const synth = window.speechSynthesis
  const seq = ++speakSeq
  activeUtterance = null
  synth.cancel()

  const utterance = new window.SpeechSynthesisUtterance(text)
  utterance.voice = voice
  utterance.lang = voice.lang || 'vi-VN'
  utterance.rate = 0.98
  activeUtterance = utterance

  let settled = false

  utterance.onstart = () => {
    if (seq !== speakSeq) return
    handlers.onStart?.()
  }
  utterance.onend = () => {
    if (seq !== speakSeq || settled) return
    settled = true
    if (activeUtterance === utterance) {
      activeUtterance = null
    }
    handlers.onEnd?.()
  }
  utterance.onerror = event => {
    if (seq !== speakSeq || settled) return
    settled = true
    if (activeUtterance === utterance) {
      activeUtterance = null
    }
    if (event.error === 'canceled' || event.error === 'interrupted') {
      return
    }
    handlers.onError?.('Không thể phát giọng đọc tiếng Việt lúc này. Vui lòng thử lại.')
  }

  synth.speak(utterance)
  return { ok: true }
}

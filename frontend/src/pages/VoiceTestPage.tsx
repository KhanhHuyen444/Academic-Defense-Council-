import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  BookOpen,
  CircleAlert,
  Mic,
  RotateCcw,
  ShieldCheck,
  Square,
  Volume2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { COUNCIL_EXPERTS } from '@/config/councilExperts'
import {
  NO_VI_VOICE_MESSAGE,
  UNSUPPORTED_TTS_MESSAGE,
  cancelSpeech,
  speakVietnamese,
  subscribeVietnameseVoice,
  type VoiceState,
} from '@/components/voice/speechVi'
import { VoiceStateBadge } from '@/components/voice/VoiceStateBadge'
import { HeroAmbientMesh } from './home/HeroAmbientMesh'

const MAX_RECORD_MS = 5000
const SAMPLE_EXPERT = COUNCIL_EXPERTS[0]

interface MicErrorInfo {
  title: string
  detail: string
  guide: string
}

function formatSeconds(ms: number): string {
  const clamped = Math.max(0, Math.min(MAX_RECORD_MS, ms))
  const totalSec = Math.floor(clamped / 1000)
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0')
  const secs = String(totalSec % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

function classifyMicError(error: unknown): MicErrorInfo {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name)
      : ''

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      title: 'Trình duyệt chưa được cấp quyền sử dụng micrô',
      detail: 'Bạn đã từ chối quyền truy cập micrô hoặc trang đang bị chặn quyền âm thanh.',
      guide:
        'Nhấp vào biểu tượng ổ khóa hoặc cài đặt trang ở bên trái thanh địa chỉ trình duyệt → mục Micrô → chọn "Cho phép", sau đó bấm "Thử lại".',
    }
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      title: 'Không tìm thấy thiết bị micrô',
      detail: 'Hệ thống không phát hiện micrô khả dụng trên thiết bị của bạn.',
      guide:
        'Kiểm tra lại kết nối tai nghe/micrô hoặc chọn đúng thiết bị đầu vào trong phần Cài đặt âm thanh của hệ điều hành, rồi bấm "Thử lại".',
    }
  }

  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      title: 'Micrô đang bận hoặc không thể khởi động',
      detail: 'Thiết bị thu âm có thể đang được một ứng dụng khác sử dụng.',
      guide:
        'Đóng các cuộc họp trực tuyến hoặc ứng dụng đang dùng micrô khác, sau đó bấm "Thử lại".',
    }
  }

  return {
    title: 'Không thể khởi động micrô',
    detail: 'Trình duyệt hiện tại không hỗ trợ hoặc gặp sự cố khi mở thiết bị thu âm.',
    guide:
      'Hãy dùng trình duyệt Chrome/Edge phiên bản mới, kiểm tra quyền Micrô trên thanh địa chỉ rồi bấm "Thử lại".',
  }
}

export function VoiceTestPage() {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [micError, setMicError] = useState<MicErrorInfo | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [meterLevel, setMeterLevel] = useState(0)
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null)

  const [viVoice, setViVoice] = useState<SpeechSynthesisVoice | null>(null)
  const [ttsSupported, setTtsSupported] = useState(false)
  const [isSpeakingSample, setIsSpeakingSample] = useState(false)
  const [speakerWarning, setSpeakerWarning] = useState<string | null>(null)

  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const audioCtxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const rafRef = useRef<number | null>(null)
  const timerIntervalRef = useRef<number | null>(null)
  const autoStopTimeoutRef = useRef<number | null>(null)
  const recordingUrlRef = useRef<string | null>(null)
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null)
  const startingMicRef = useRef(false)
  const isSpeakingSampleRef = useRef(false)
  const mountedRef = useRef(true)

  const revokeRecordingUrl = useCallback(() => {
    if (recordingUrlRef.current) {
      URL.revokeObjectURL(recordingUrlRef.current)
      recordingUrlRef.current = null
    }
    setRecordingUrl(null)
  }, [])

  const stopRecordingHardware = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = null
    }
    if (autoStopTimeoutRef.current !== null) {
      window.clearTimeout(autoStopTimeoutRef.current)
      autoStopTimeoutRef.current = null
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop()
      }
      streamRef.current = null
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
    analyserRef.current = null
    setMeterLevel(0)
  }, [])

  const stopPlayback = useCallback(() => {
    const el = playbackAudioRef.current
    if (el && !el.paused) {
      el.pause()
      el.currentTime = 0
    }
  }, [])

  const stopSpeaker = useCallback(() => {
    isSpeakingSampleRef.current = false
    cancelSpeech()
    setIsSpeakingSample(false)
  }, [])

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      setVoiceState('thinking')
      try {
        rec.stop()
      } catch {
        stopRecordingHardware()
        setVoiceState('idle')
      }
    } else {
      stopRecordingHardware()
      setVoiceState(prev => (prev === 'listening' ? 'idle' : prev))
    }
  }, [stopRecordingHardware])

  const cleanupAllResources = useCallback(() => {
    startingMicRef.current = false
    isSpeakingSampleRef.current = false
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.onstop = null
      recorderRef.current.ondataavailable = null
      try {
        recorderRef.current.stop()
      } catch {
        // Ignore stop errors during teardown.
      }
    }
    recorderRef.current = null
    chunksRef.current = []
    stopRecordingHardware()
    if (playbackAudioRef.current) {
      playbackAudioRef.current.pause()
    }
    if (recordingUrlRef.current) {
      URL.revokeObjectURL(recordingUrlRef.current)
      recordingUrlRef.current = null
    }
    cancelSpeech()
  }, [stopRecordingHardware])

  useEffect(() => {
    mountedRef.current = true
    const unsub = subscribeVietnameseVoice((voice, supported) => {
      setViVoice(voice)
      setTtsSupported(supported)
    })

    window.addEventListener('pagehide', cleanupAllResources)
    return () => {
      mountedRef.current = false
      unsub()
      window.removeEventListener('pagehide', cleanupAllResources)
      cleanupAllResources()
    }
  }, [cleanupAllResources])

  const startRecording = async () => {
    if (
      startingMicRef.current ||
      streamRef.current !== null ||
      voiceState === 'listening' ||
      voiceState === 'thinking'
    ) {
      return
    }

    // Chống chồng tiếng: dừng loa và bản nghe lại trước khi bật mic.
    stopSpeaker()
    stopPlayback()
    setMicError(null)
    setSpeakerWarning(null)
    revokeRecordingUrl()
    setElapsedMs(0)

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setMicError(classifyMicError(new Error('Unsupported')))
      setVoiceState('error')
      return
    }

    startingMicRef.current = true
    setVoiceState('thinking')

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mountedRef.current) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      streamRef.current = stream

      // Khởi tạo AnalyserNode để đo mức âm lượng học thuật.
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (AudioCtx) {
        const ctx = new AudioCtx()
        audioCtxRef.current = ctx
        const source = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        source.connect(analyser)
        analyserRef.current = analyser

        const buffer = new Uint8Array(analyser.fftSize)
        const sampleMeter = () => {
          if (!analyserRef.current || !mountedRef.current) return
          analyserRef.current.getByteTimeDomainData(buffer)
          let sumSq = 0
          for (let i = 0; i < buffer.length; i++) {
            const normalized = (buffer[i] - 128) / 128
            sumSq += normalized * normalized
          }
          const rms = Math.sqrt(sumSq / buffer.length)
          const pct = Math.min(100, Math.round(rms * 280))
          setMeterLevel(pct)
          rafRef.current = window.requestAnimationFrame(sampleMeter)
        }
        rafRef.current = window.requestAnimationFrame(sampleMeter)
      }

      // Khởi tạo MediaRecorder để ghi thử tối đa 5 giây trong RAM.
      chunksRef.current = []
      if (typeof window.MediaRecorder !== 'undefined') {
        const recorder = new window.MediaRecorder(stream)
        recorderRef.current = recorder

        recorder.ondataavailable = event => {
          if (event.data && event.data.size > 0) {
            chunksRef.current.push(event.data)
          }
        }

        recorder.onstop = () => {
          stopRecordingHardware()
          recorderRef.current = null
          if (!mountedRef.current) return
          if (chunksRef.current.length > 0) {
            const blob = new Blob(chunksRef.current, {
              type: recorder.mimeType || 'audio/webm',
            })
            chunksRef.current = []
            const url = URL.createObjectURL(blob)
            recordingUrlRef.current = url
            setRecordingUrl(url)
          }
          setVoiceState('idle')
        }

        recorder.start()
      }

      const startedAt = Date.now()
      setVoiceState('listening')

      timerIntervalRef.current = window.setInterval(() => {
        const diff = Date.now() - startedAt
        setElapsedMs(Math.min(MAX_RECORD_MS, diff))
      }, 100)

      autoStopTimeoutRef.current = window.setTimeout(() => {
        setElapsedMs(MAX_RECORD_MS)
        stopRecording()
      }, MAX_RECORD_MS)
    } catch (error) {
      stopRecordingHardware()
      if (!mountedRef.current) return
      setMicError(classifyMicError(error))
      setVoiceState('error')
    } finally {
      startingMicRef.current = false
    }
  }

  const handleToggleSampleSpeech = () => {
    if (isSpeakingSample) {
      stopSpeaker()
      setVoiceState('idle')
      return
    }

    // Chống chồng tiếng: dừng mic hoặc bản ghi đang phát trước khi đọc câu hỏi mẫu.
    if (voiceState === 'listening') stopRecording()
    isSpeakingSampleRef.current = true
    stopPlayback()
    setSpeakerWarning(null)

    let failed = false
    let ended = false
    const result = speakVietnamese(SAMPLE_EXPERT.sampleQuestion, {
      onStart: () => {
        isSpeakingSampleRef.current = true
        setIsSpeakingSample(true)
        setVoiceState('speaking')
      },
      onEnd: () => {
        ended = true
        isSpeakingSampleRef.current = false
        setIsSpeakingSample(false)
        setVoiceState('idle')
      },
      onError: message => {
        failed = true
        isSpeakingSampleRef.current = false
        setIsSpeakingSample(false)
        setSpeakerWarning(message)
        setVoiceState('error')
      },
    })

    if (!result.ok) {
      isSpeakingSampleRef.current = false
      setIsSpeakingSample(false)
      setVoiceState('idle')
      setSpeakerWarning(
        result.reason === 'UNSUPPORTED' ? UNSUPPORTED_TTS_MESSAGE : NO_VI_VOICE_MESSAGE,
      )
    } else if (!failed && !ended) {
      setIsSpeakingSample(true)
      setVoiceState('speaking')
    }
  }

  const isRecording = voiceState === 'listening'
  const isBusy = voiceState === 'thinking'

  return (
    <div className="relative isolate mx-auto min-w-0 max-w-6xl [overflow-wrap:anywhere]">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[36rem] overflow-hidden"
      >
        <HeroAmbientMesh />
      </div>

      <header className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
        <div className="flex min-w-0 items-center gap-4 sm:gap-5">
          <svg
            aria-hidden="true"
            viewBox="0 0 64 72"
            fill="none"
            className="h-16 w-14 shrink-0 text-primary sm:h-[4.75rem] sm:w-16"
          >
            {/* Subtle acoustic waves */}
            <path
              d="M11 22c-3.2 4.6-3.2 11.4 0 16M53 22c3.2 4.6 3.2 11.4 0 16"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              opacity="0.4"
            />
            <path
              d="M6.5 17.5c-4.4 6.8-4.4 18.2 0 25M57.5 17.5c4.4 6.8 4.4 18.2 0 25"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              opacity="0.22"
            />
            {/* Microphone capsule */}
            <rect
              x="21"
              y="7"
              width="22"
              height="34"
              rx="11"
              fill="currentColor"
              fillOpacity="0.1"
              stroke="currentColor"
              strokeWidth="2.2"
            />
            {/* Acoustic grille lines */}
            <path
              d="M26 16h12M25 22h14M26 28h12"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              opacity="0.65"
            />
            {/* U-cradle */}
            <path
              d="M15 30v2c0 9.4 7.6 17 17 17s17-7.6 17-17v-2"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            {/* Stem & podium base */}
            <path
              d="M32 49v13M21 62h22"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
          </svg>
          <div className="min-w-0">
            <p className="flex items-center gap-3 text-[11px] font-bold tracking-[0.15em] text-primary">
              <span className="h-px w-8 bg-primary" />
              KIỂM TRA THIẾT BỊ TRƯỚC BẢO VỆ
              <span className="h-px w-8 bg-primary" />
            </p>
            <h1 className="mt-1.5 text-[26px] leading-snug font-bold tracking-tight sm:text-[32px]">
              Kiểm tra micrô
            </h1>
            <p className="mt-1 max-w-[58ch] text-[15px] leading-6 text-muted-foreground">
              Kiểm tra nhanh khả năng thu âm và giọng đọc tiếng Việt của hội đồng trước khi bắt đầu phiên phản biện.
            </p>
          </div>
        </div>

        {voiceState !== 'idle' && <VoiceStateBadge state={voiceState} />}
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Cột 1: Kiểm tra Micrô */}
        <Card className="flex flex-col border-t-2 border-t-primary p-5 shadow-elevated sm:p-7">
          <div className="flex items-start justify-between gap-3 lg:min-h-[6.5rem]">
            <div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-burgundy uppercase">
                Thiết bị đầu vào
              </p>
              <h2 className="mt-1 text-xl font-bold tracking-tight">Kiểm tra Micrô</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                Ghi thử tối đa 5 giây để kiểm tra mức âm lượng và nghe lại độ rõ của giọng nói.
              </p>
            </div>
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/60 text-primary">
              <Mic size={19} strokeWidth={1.8} aria-hidden="true" />
            </span>
          </div>

          {/* Thanh đo mức âm lượng học thuật & đồng hồ 5 giây */}
          <div className="mt-5 flex flex-col justify-center rounded-sm border border-border bg-muted/35 p-4 lg:min-h-[8.5rem]">
            <div className="flex items-center justify-between gap-3 text-xs font-medium text-muted-foreground">
              <span>Mức tín hiệu đầu vào</span>
              <span className="editorial-numeric font-semibold text-foreground">
                {formatSeconds(elapsedMs)} / 00:05
              </span>
            </div>
            <div
              role="meter"
              aria-label="Mức âm lượng micrô"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={meterLevel}
              className="mt-2.5 h-2.5 w-full overflow-hidden rounded-sm border border-border bg-card"
            >
              <div
                className="h-full bg-primary transition-[width] duration-75"
                style={{ width: `${meterLevel}%` }}
              />
            </div>
            <p className="editorial-numeric mt-2 text-xs text-muted-foreground">
              {isRecording
                ? `Đang thu âm (${meterLevel}%) — hãy nói bình thường vào micrô.`
                : recordingUrl
                  ? 'Đã hoàn tất bản ghi thử. Bạn có thể bấm nghe lại bên dưới.'
                  : 'Bấm nút bên dưới để bắt đầu kiểm tra trong 5 giây.'}
            </p>
          </div>

          {/* Nút điều khiển ghi thử */}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {!isRecording ? (
              <Button
                type="button"
                disabled={isBusy}
                onClick={startRecording}
                className="min-h-11 rounded-sm"
              >
                <Mic size={16} aria-hidden="true" />
                {recordingUrl ? 'Ghi thử lại (5 giây)' : 'Bắt đầu ghi thử (5 giây)'}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={stopRecording}
                className="min-h-11 rounded-sm bg-burgundy text-primary-foreground enabled:hover:bg-primary"
              >
                <Square size={15} aria-hidden="true" />
                Dừng ghi
              </Button>
            )}
          </div>

          {/* Khung nghe lại bản ghi thử tạm trong RAM */}
          {recordingUrl && (
            <div className="mt-4 rounded-sm border border-border bg-muted/30 p-3.5">
              <p className="text-xs font-semibold text-foreground">Bản ghi thử tạm thời</p>
              <audio
                ref={playbackAudioRef}
                src={recordingUrl}
                controls
                onPlay={() => {
                  stopSpeaker()
                  setVoiceState('speaking')
                }}
                onPause={() => {
                  setVoiceState(prev =>
                    prev === 'speaking' && !isSpeakingSampleRef.current ? 'idle' : prev,
                  )
                }}
                onEnded={() => {
                  setVoiceState('idle')
                }}
                className="mt-2 h-10 w-full"
              />
            </div>
          )}

          {/* Thông báo lỗi quyền mic / thiếu thiết bị */}
          {micError && (
            <div
              role="alert"
              className="mt-4 rounded-sm border border-status-danger/30 border-l-2 border-l-status-danger bg-status-danger-soft p-4 text-sm text-status-danger"
            >
              <div className="flex items-start gap-2.5">
                <CircleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{micError.title}</p>
                  <p className="mt-1 text-[13px] leading-relaxed">{micError.detail}</p>
                  <p className="mt-2 text-[13px] leading-relaxed text-foreground">
                    <strong>Hướng dẫn khắc phục:</strong> {micError.guide}
                  </p>
                  <Button
                    type="button"
                    disabled={isBusy}
                    onClick={startRecording}
                    className="mt-3 min-h-10 rounded-sm border border-status-danger/40 bg-card text-status-danger enabled:hover:bg-status-danger-soft"
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    Thử lại
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Ghi chú quyền riêng tư */}
          <p className="mt-auto flex items-start gap-2 border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-burgundy" aria-hidden="true" />
            <span>
              Bản ghi thử chỉ giữ tạm trong bộ nhớ trình duyệt (RAM) để nghe lại ngay tại chỗ, không lưu vào bộ nhớ cục bộ và không gửi lên máy chủ.
            </span>
          </p>
        </Card>

        {/* Cột 2: Kiểm tra Loa & Giọng đọc Hội đồng */}
        <Card className="flex flex-col border-t-2 border-t-primary p-5 shadow-elevated sm:p-7">
          <div className="flex items-start justify-between gap-3 lg:min-h-[6.5rem]">
            <div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-burgundy uppercase">
                Thiết bị đầu ra
              </p>
              <h2 className="mt-1 text-xl font-bold tracking-tight">
                Kiểm tra Loa &amp; Giọng đọc Hội đồng
              </h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                Nghe thử câu hỏi mẫu bằng giọng đọc tiếng Việt (vi-VN) của hệ thống.
              </p>
            </div>
            <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/60 text-primary">
              <Volume2 size={19} strokeWidth={1.8} aria-hidden="true" />
            </span>
          </div>

          <blockquote className="mt-5 flex flex-col justify-center rounded-sm border border-border border-l-2 border-l-primary bg-muted/35 p-4 lg:min-h-[8.5rem]">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-primary">
              <BookOpen size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>{SAMPLE_EXPERT.name}</span>
            </p>
            <p className="editorial-prose mt-2 text-[15px] font-medium text-foreground">
              “{SAMPLE_EXPERT.sampleQuestion}”
            </p>
          </blockquote>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              onClick={handleToggleSampleSpeech}
              className="min-h-11 rounded-sm"
            >
              {isSpeakingSample ? (
                <>
                  <Square size={15} aria-hidden="true" />
                  Dừng phát
                </>
              ) : (
                <>
                  <Volume2 size={16} aria-hidden="true" />
                  Nghe thử câu hỏi mẫu
                </>
              )}
            </Button>
          </div>

          {viVoice ? (
            <p className="mt-4 rounded-sm border-l-2 border-status-info bg-status-info-soft px-3.5 py-2.5 text-xs leading-relaxed text-status-info">
              Giọng tiếng Việt khả dụng: <strong>{viVoice.name}</strong> ({viVoice.lang}).
            </p>
          ) : (
            <div
              role="status"
              className="mt-4 rounded-sm border border-status-warning/30 border-l-2 border-l-status-warning bg-status-warning-soft px-3.5 py-3 text-xs leading-relaxed text-status-warning"
            >
              <p className="font-semibold">
                {ttsSupported ? 'Chưa tìm thấy giọng đọc tiếng Việt (vi-VN)' : 'Trình duyệt không hỗ trợ phát giọng nói'}
              </p>
              <p className="mt-1">
                {ttsSupported ? NO_VI_VOICE_MESSAGE : UNSUPPORTED_TTS_MESSAGE}
              </p>
            </div>
          )}

          {speakerWarning && viVoice && (
            <p
              role="status"
              className="mt-3 rounded-sm border-l-2 border-status-warning bg-status-warning-soft px-3.5 py-2.5 text-xs leading-relaxed text-status-warning"
            >
              {speakerWarning}
            </p>
          )}

          <p className="mt-auto border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
            Khi bạn bắt đầu ghi micrô, giọng đọc câu hỏi sẽ tự động dừng để tránh chồng tiếng giữa loa và micrô.
          </p>
        </Card>
      </div>

      <div className="mt-6 flex items-center justify-end">
        <Link
          to="/"
          className="editorial-link text-sm font-semibold text-primary"
        >
          Về trang tải tài liệu
          <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </div>
  )
}

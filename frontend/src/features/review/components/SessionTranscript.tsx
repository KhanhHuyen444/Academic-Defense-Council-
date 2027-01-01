import { useId, useState } from 'react'
import { BookOpen, ChevronDown, FlaskConical, Scale } from 'lucide-react'
import { COUNCIL_EXPERT_BY_ROLE, type ExpertIconKey } from '@/config/councilExperts'
import type { QuestionStrategy } from '@/types/contract'
import type { ReviewCitation, ReviewTurn } from '../review.types'
import styles from '../review.module.css'

const EXPERT_ICONS: Record<ExpertIconKey, typeof BookOpen> = {
  research: BookOpen,
  method: FlaskConical,
  critical: Scale,
}

const INPUT_MODE_LABELS: Record<string, string> = {
  CHAT: 'Văn bản',
  VOICE: 'Giọng nói',
}

const strategies: Record<QuestionStrategy, string> = {
  OPENING: 'Mở đầu',
  CLARIFY: 'Làm rõ',
  PROBE: 'Đào sâu',
  MOVE_ON: 'Chuyển ý',
}

interface Note {
  id: string
  number: number
  chunk: ReviewCitation
}

// Number the complete transcript before applying any disclosure state.
function orderedTurns(turns: readonly ReviewTurn[], prefix: string) {
  let number = 0
  return [...turns].sort((a, b) => a.turn_index - b.turn_index).map(turn => {
    const id = prefix + '-' + turn.turn_id
    const notes = (turn.evidence_chunks ?? []).map((chunk, occurrence) => ({
      id: id + '-' + chunk.chunk_id + '-' + occurrence,
      number: ++number,
      chunk,
    }))
    return { turn, id, notes }
  })
}

function focusTarget(id: string) {
  const target = document.getElementById(id)
  if (!target) return
  target.focus({ preventScroll: true })
  const rect = target.getBoundingClientRect()
  const top = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0
  if (rect.top < top || rect.bottom > window.innerHeight) {
    target.scrollIntoView({ block: rect.height > window.innerHeight - top ? 'start' : 'nearest' })
  }
}

function CitationNote({ note }: { note: Note }) {
  const { id, number, chunk } = note
  return (
    <li className={styles.note} id={'note-' + id} tabIndex={-1} aria-label={'Chú thích ' + number}>
      <strong className="font-semibold text-burgundy">
        [{number}] {chunk.page_number != null && 'Trang ' + chunk.page_number}
      </strong>
      {chunk.snippet && <blockquote className="mt-2 whitespace-pre-wrap">{chunk.snippet}</blockquote>}
      {chunk.chunk_id && <p className="mt-2 text-xs leading-5">Mã đoạn trích · {chunk.chunk_id}</p>}
      <button type="button" aria-label={'Quay lại câu hỏi từ chú thích ' + number}
        onClick={() => focusTarget('ref-' + id)}>
        ↑ Quay lại câu hỏi
      </button>
    </li>
  )
}

interface TurnProps {
  preserveText: boolean
  id: string
  turn: ReviewTurn
  notes: Note[]
  expanded: boolean
  onToggle: () => void
}

function TranscriptTurn({ id, turn, notes, expanded, onToggle, preserveText }: TurnProps) {
  const expertConfig = COUNCIL_EXPERT_BY_ROLE[turn.agent_role]
  const expert = expertConfig?.name ?? 'Chuyên gia hội đồng'
  const ExpertIcon = expertConfig ? EXPERT_ICONS[expertConfig.iconKey] : null
  const accent = expertConfig ? `var(${expertConfig.accentVar})` : undefined
  const strategy = Object.hasOwn(strategies, turn.strategy) ? strategies[turn.strategy] : null
  const question = preserveText ? turn.raw_ai_question : turn.raw_ai_question.replace(/^\[DEMO\]\s*/, '')
  const answer = preserveText ? turn.student_answer : turn.student_answer?.replace(/^\[DEMO\]\s*/, '')
  const rawMode = turn.input_mode
  const modeLabel = rawMode ? (INPUT_MODE_LABELS[rawMode] ?? rawMode) : null
  return (
    <li className={styles.turn} data-turn-index={turn.turn_index} data-turn-id={turn.turn_id}>
      <h3>
        <button type="button" className={styles.turnToggle} aria-expanded={expanded}
          aria-controls={id} onClick={onToggle}>
          <span className={styles.number} style={accent ? { color: accent } : undefined}>
            <span className="sr-only">Lượt </span>{String(turn.turn_index).padStart(2, '0')}
          </span>
          <span className={styles.expert} style={accent ? { color: accent } : undefined}>
            <span className="inline-flex items-center gap-1.5 !border-0 !p-0 !text-[inherit] !font-semibold">
              {ExpertIcon && <ExpertIcon size={15} strokeWidth={1.8} aria-hidden />}
              {expert}
            </span>
            {strategy && <span>{strategy}</span>}
          </span>
          <ChevronDown size={18} aria-hidden />
        </button>
      </h3>
      {!expanded && <p className={styles.summary}>{question}</p>}
      <div id={id} hidden={!expanded}>
        <div className={styles.reading} data-notes={notes.length > 0}>
          <div>
            <p className={styles.questionLabel}>Câu hỏi</p>
            <p className={styles.question}>
              {question}
              {notes.map(({ id, number }) => (
                <sup key={id}>
                  <button id={'ref-' + id} type="button" aria-label={'Xem chú thích ' + number}
                    aria-controls={'note-' + id} onClick={() => focusTarget('note-' + id)}>
                    [{number}]
                  </button>
                </sup>
              ))}
            </p>
            <p className={styles.answerLabel}>
              Câu trả lời của sinh viên{modeLabel ? ` · ${modeLabel}` : ''}
            </p>
            <p className={styles.answer}>
              {answer?.trim() ? answer : <em className="text-muted-foreground">Chưa có câu trả lời.</em>}
            </p>
          </div>
          {notes.length > 0 && (
            <ol aria-label={'Chú thích lượt ' + turn.turn_index}>
              {notes.map(note => <CitationNote key={note.id} note={note} />)}
            </ol>
          )}
        </div>
      </div>
    </li>
  )
}

export function SessionTranscript({ turns, sessionId }: { turns: readonly ReviewTurn[]; sessionId?: string }) {
  const instance = useId()
  const prefix = sessionId ? instance + '-' + sessionId : instance
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const entries = orderedTurns(turns, prefix)
  const allOpen = entries.every(({ id }) => !closed.has(id))

  function toggle(id: string) {
    setClosed(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <section className={styles.transcript} data-session-id={sessionId} aria-labelledby={prefix + '-title'}>
      <div className={styles.transcriptHeader}>
        <div>
          <p className={styles.stepLabel}>Bước 1 · Biên bản phản biện</p>
          <h2 id={prefix + '-title'}>Biên bản hỏi – đáp <span>({turns.length} lượt)</span></h2>
        </div>
        {turns.length > 0 && (
          <button type="button" aria-controls={prefix + '-list'}
            onClick={() => setClosed(allOpen ? new Set(entries.map(entry => entry.id)) : new Set())}>
            {allOpen ? 'Thu gọn tất cả' : 'Mở rộng tất cả'}
          </button>
        )}
      </div>
      {turns.length ? (
        <ol id={prefix + '-list'}>
          {entries.map(entry => <TranscriptTurn key={entry.turn.turn_id} {...entry} preserveText={!!sessionId}
            expanded={!closed.has(entry.id)} onToggle={() => toggle(entry.id)} />)}
        </ol>
      ) : <p className="mt-5 text-muted-foreground">Chưa có lượt phản biện.</p>}
    </section>
  )
}

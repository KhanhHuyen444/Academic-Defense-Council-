import type { Answer, SessionSummary, Transcript, TurnResult } from '@/types/api'
import { transcript, uuid } from './reviewApi.validation'

type Draft = { text: string; voice: boolean }
export function afterSubmit(current: Draft, sent: Draft): Draft {
  // Draft updates are immutable, including an edit back to the same text.
  return current === sent ? { text: '', voice: false } : current
}

export function sameId(a: string, b: string) {
  return uuid(a) && uuid(b) && a.toLowerCase() === b.toLowerCase()
}

export function validHistory(data: Transcript, id: string) {
  if (!sameId(data.session_id, id) || !uuid(data.thesis_id) || !transcript(data.turns)) return false
  const last = data.turns[data.turns.length - 1]
  if (data.status === 'ACTIVE') return data.ended_at === null && last.student_answer === undefined &&
    !!data.current_turn_id && sameId(last.turn_id, data.current_turn_id)
  return data.current_turn_id === null && (data.status === 'FAILED_SYSTEM' ||
    (data.status === 'COMPLETED' && !!data.ended_at))
}

export function sameSession(before: Transcript, after: SessionSummary) {
  return sameId(before.session_id, after.session_id) && sameId(before.thesis_id, after.thesis_id) &&
    before.condition === after.condition && Date.parse(before.started_at) === Date.parse(after.started_at)
}

// Earlier answers are immutable. The last pending question may have been answered by another tab.
export function extendsHistory(before: Transcript, after: Transcript) {
  return validHistory(after, before.session_id) && sameSession(before, after) &&
    before.turns.every((turn, i) => {
      const next = after.turns[i]
      return next && sameId(next.turn_id, turn.turn_id) && next.turn_index === turn.turn_index &&
        next.raw_ai_question === turn.raw_ai_question && next.agent_role === turn.agent_role &&
        next.strategy === turn.strategy && Date.parse(next.created_at) === Date.parse(turn.created_at) &&
        (turn.student_answer === undefined ||
          (next.student_answer === turn.student_answer && next.input_mode === turn.input_mode))
    })
}

export function savedAnswer(before: Transcript, latest: Transcript, sent: Answer) {
  const pending = before.turns[before.turns.length - 1]
  const saved = latest.turns[pending.turn_index - 1]
  return !!before.current_turn_id && sameId(before.current_turn_id, sent.turn_id) && saved &&
    sameId(saved.turn_id, sent.turn_id) && saved.turn_index === pending.turn_index &&
    saved.student_answer === sent.student_answer && saved.input_mode === sent.input_mode
}

export function submitted(before: Transcript, sent: Answer, result: TurnResult): Transcript | null {
  // A terminal response lacks ended_at. Read the authoritative transcript in that case.
  if (result.status !== 'ACTIVE' || !result.next_turn || !sameId(result.session_id, before.session_id)) return null
  const latest = { ...before, current_turn_id: result.next_turn.turn_id,
    turns: [...before.turns.slice(0, -1), result.answered_turn, result.next_turn] }
  return extendsHistory(before, latest) && savedAnswer(before, latest, sent) ? latest : null
}

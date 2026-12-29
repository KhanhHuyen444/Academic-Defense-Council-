import type { Answer } from '@/types/api'
import { ApiError } from './apiError'

const key = 'adc.demo.api'
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export interface Doc {
  id: string
  processing: number
  finish: number
  failed: boolean
  total_pages?: number | null // Absent on documents uploaded before page counting.
}
export interface Turn {
  id: string
  created: string
  answer?: Pick<Answer, 'student_answer' | 'input_mode'>
}
export interface Session {
  id: string
  doc: string
  ended: string | null
  turns: Turn[]
}
interface Data { version: 1; docs: Doc[]; sessions: Session[] }

export function uuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000'
}

export function validAnswer(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 20_000 &&
    !/[\0\uD800-\uDFFF]/u.test(value) && [...value].length <= 10_000
}

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
}

function time(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}

function valid(value: unknown): value is Data {
  if (!record(value, ['version','docs','sessions']) || value.version !== 1 ||
    !Array.isArray(value.docs) || !Array.isArray(value.sessions)) return false
  const ids = new Set<string>()
  function unique(id: unknown): id is string {
    if (!uuid(id) || id !== id.toLowerCase() || ids.has(id)) return false
    ids.add(id)
    return true
  }
  for (const doc of value.docs) {
    const keys = ['id','processing','finish','failed']
    if (doc && Object.hasOwn(doc, 'total_pages')) {
      keys.push('total_pages')
      const count = doc.total_pages
      if (count !== null && (!Number.isSafeInteger(count) || count <= 0)) return false
    }
    if (!record(doc, keys) || !unique(doc.id) ||
      typeof doc.failed !== 'boolean' || typeof doc.processing !== 'number' || typeof doc.finish !== 'number' ||
      !Number.isSafeInteger(doc.processing) || !Number.isSafeInteger(doc.finish) ||
      doc.processing < 0 || doc.finish < doc.processing) return false
  }
  const documents = new Set(ids)
  for (const session of value.sessions) {
    if (!record(session, ['id','doc','ended','turns']) || !unique(session.id) ||
        !uuid(session.doc) || !documents.has(session.doc) || !Array.isArray(session.turns) ||
        !session.turns.length || !(session.ended === null || time(session.ended))) return false
    let previous = ''
    for (const [i, turn] of session.turns.entries()) {
      const pending = i === session.turns.length - 1
      if (!record(turn, pending ? ['id','created'] : ['id','created','answer']) ||
          !unique(turn.id) || !time(turn.created) || turn.created < previous) return false
      previous = turn.created
      if (!pending) {
        const a = turn.answer
        if (!record(a, ['student_answer','input_mode']) || !validAnswer(a.student_answer) ||
            !['CHAT','VOICE'].some(mode => mode === a.input_mode)) return false
      }
    }
    if (session.ended !== null && session.ended < previous) return false
  }
  return true
}

// Reject incompatible data without overwriting it. Only an explicit reset deletes our key.
export function mockStorage(target?: Store) {
  const store = () => target ?? globalThis.sessionStorage
  return {
    read(): Data {
      const raw = store().getItem(key)
      if (raw === null) return { version: 1, docs: [], sessions: [] }
      const data: unknown = JSON.parse(raw)
      if (!valid(data)) throw new ApiError('INTERNAL_ERROR')
      return data
    },
    save(data: Data) {
      if (!valid(data)) throw new ApiError('INTERNAL_ERROR')
      store().setItem(key, JSON.stringify(data))
    },
    reset() { store().removeItem(key) },
  }
}

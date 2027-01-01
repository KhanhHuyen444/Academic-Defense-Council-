import { isHttpApiMode } from '@/services/api'

function titlePrefix() {
  return isHttpApiMode() ? 'adc.http.thesis.title.' : 'adc.demo.thesis.title.'
}

function selectionStorageKey() {
  return isHttpApiMode() ? 'adc.http.upload.thesis_id.selection' : 'adc.demo.upload.thesis_id.selection'
}

export function rememberTitle(id: string, title?: string) {
  try {
    if (title?.trim()) sessionStorage.setItem(titlePrefix() + id, title.trim())
  } catch { /* Optional metadata must never block session navigation. */ }
}

export function thesisTitle(id?: string) {
  try {
    if (!id) return
    const saved = sessionStorage.getItem(titlePrefix() + id)
    if (saved) return saved
    const item = JSON.parse(sessionStorage.getItem(selectionStorageKey()) ?? 'null')
    if (id && item?.id === id && typeof item.title === 'string') return item.title.trim()
  } catch { /* Storage can be unavailable on a direct visit. */ }
}

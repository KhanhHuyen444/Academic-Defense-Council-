const prefix = 'adc.demo.thesis.title.'

export function rememberTitle(id: string, title?: string) {
  try {
    if (title?.trim()) sessionStorage.setItem(prefix + id, title.trim())
  } catch { /* Optional metadata must never block session navigation. */ }
}

export function thesisTitle(id?: string) {
  try {
    if (!id) return
    const saved = sessionStorage.getItem(prefix + id)
    if (saved) return saved
    const item = JSON.parse(sessionStorage.getItem('adc.demo.upload.thesis_id.selection') ?? 'null')
    if (id && item?.id === id && typeof item.title === 'string') return item.title.trim()
  } catch { /* Storage can be unavailable on a direct visit. */ }
}

import { ApiError } from './apiError'

export async function validateUpload(file: File, title: string) {
  if (!(file instanceof File)) throw new ApiError('FILE_REQUIRED')
  const bytes = new TextEncoder()
  const name = file.name
  if (!name || name.trim() !== name || bytes.encode(name).length > 255 ||
      /[<>:"/\\|?*\u202a-\u202e\u2066-\u2069\ufffd\p{Cc}]|%2f|%5c|%00/iu.test(name) ||
      /^(?:\.|(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *\.)/i.test(name)) throw new ApiError('INVALID_FILE_NAME')
  if (!name.toLowerCase().endsWith('.pdf') || file.type !== 'application/pdf') throw new ApiError('UNSUPPORTED_MEDIA_TYPE')
  if (file.size > 20 * 1024 * 1024) throw new ApiError('FILE_TOO_LARGE')
  if (title === undefined) throw new ApiError('TITLE_REQUIRED')
  if (typeof title !== 'string' || bytes.encode(title).length > 4096 ||
      !title.trim() || [...title.trim()].length > 255 ||
      /[\p{Cc}]/u.test(title.trim())) throw new ApiError('INVALID_TITLE')
  if (await file.slice(0, 5).text() !== '%PDF-') throw new ApiError('INVALID_PDF')
}

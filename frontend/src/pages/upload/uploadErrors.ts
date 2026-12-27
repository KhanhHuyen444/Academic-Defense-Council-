import { ApiError, type ApiErrorCode } from '@/services/api'

const messages: Partial<Record<ApiErrorCode, string>> = {
  FILE_REQUIRED: 'Hãy chọn một tệp PDF.',
  FILE_TOO_LARGE: 'Dung lượng tệp vượt quá 20 MiB. Hãy chọn tệp nhỏ hơn.',
  INVALID_FILE_NAME: 'Tên tệp không hợp lệ. Hãy đổi tên rồi chọn lại.',
  UNSUPPORTED_MEDIA_TYPE: 'Hãy chọn tệp có đuôi .pdf và định dạng PDF.',
  INVALID_PDF: 'Tệp PDF rỗng hoặc không hợp lệ. Hãy chọn tệp khác.',
  INVALID_TITLE: 'Nhập tiêu đề từ 1 đến 255 ký tự, không chứa ký tự điều khiển.',
  TITLE_REQUIRED: 'Hãy nhập tiêu đề luận văn.',
  INVALID_UUID: 'Mã tài liệu đã lưu không hợp lệ. Hãy chọn tài liệu khác.',
  DOCUMENT_NOT_FOUND: 'Không tìm thấy tài liệu trong thẻ này. Hãy chọn lại tệp PDF.',
  DOCUMENT_NOT_READY: 'Tài liệu chưa sẵn sàng. Hãy kiểm tra lại trạng thái.',
  INVALID_USER: 'Không xác định được người dùng thử.',
  NOT_AUTHORIZED: 'Chỉ sinh viên có thể thực hiện thao tác này.',
  INTERNAL_ERROR: 'Không thể đọc hoặc lưu dữ liệu DEMO. Hãy kiểm tra bộ nhớ của trình duyệt.',
}

export function uploadError(error: unknown, fallback: string) {
  return error instanceof ApiError ? messages[error.error.code] ?? fallback : fallback
}

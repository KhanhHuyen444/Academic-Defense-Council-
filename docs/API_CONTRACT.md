# API CONTRACT & QUY ƯỚC DỮ LIỆU CHUNG (PROTOTYPE V2)

> Khóa chung giữa 4 thành viên từ Ngày 1. Không tự ý đổi tên trường JSON nếu chưa báo trên nhóm.

## 1. Bộ định danh chuẩn (UUID string)
- `user_id`: Người dùng (`STUDENT` | `LECTURER`)
- `thesis_id`: Khóa luận / báo cáo PDF đã upload
- `chunk_id`: Đoạn văn bản trích xuất từ PDF (gắn `page_number`)
- `session_id`: Một phiên phản biện (gắn `condition`: `"A" | "B" | "C"`, demo mặc định `"C"`)
- `turn_id`: Một lượt hỏi–đáp trong phiên
- `call_id`: Một lần gọi LLM thực tế (phục vụ Technical Logging)

## 2. Phân quyền sở hữu bảng Database (Chống xung đột Prisma ↔ pgvector)
- **Backend (Node.js / Prisma — Quyên):** Toàn quyền quản lý các bảng nghiệp vụ: `users`, `documents`, `defense_sessions`, `defense_turns`, `assessments`, `hitl_reviews`, `technical_logs`.
- **AI Service (Python / SQL — Bình):** Toàn quyền đọc/ghi bảng `document_chunks` (chứa cột `embedding vector(384)`). Prisma không quản lý bảng này.

## 3. Cấu trúc `DomainContext` (Bình trích xuất → Huyền nạp prompt)
```json
{
  "thesis_id": "uuid",
  "field": "Hệ thống thông tin quản lý",
  "topic": "Hệ thống quản lý tồn kho ứng dụng dự báo nhu cầu",
  "technologies": ["PostgreSQL", "FastAPI", "React", "XGBoost"],
  "methodology": "Design Science Research kết hợp thực nghiệm đối chứng",
  "key_objectives": ["Giảm sai lệch dữ liệu tồn kho", "Tự động cảnh báo đặt hàng"],
  "summary": "Tóm tắt 3-5 câu về nội dung cốt lõi khóa luận"
}
```

### 3.1. Quy tắc tương thích DomainContext (R01–R09)

Khi có object, JSON truyền giữa các dịch vụ phải chứa đủ bảy khóa dưới đây. Không trường con nào nhận `null`.

| Khóa | Kiểu | Quy tắc |
|---|---|---|
| `thesis_id` | string | UUID khác nil, khớp Document ID khi so sánh không phân biệt hoa thường |
| `field` | string | Cho phép chuỗi rỗng ở tầng cấu trúc |
| `topic` | string | Cho phép chuỗi rỗng ở tầng cấu trúc |
| `technologies` | string[] | Cho phép [] |
| `methodology` | string | Cho phép chuỗi rỗng |
| `key_objectives` | string[] | Cho phép [] |
| `summary` | string | Cho phép chuỗi rỗng |

AI Service dùng serialization mặc định của Pydantic và FastAPI response model để xuất đủ khóa, kể cả giá trị mặc định. Không dùng `exclude_unset`, `exclude_defaults` hay các cờ tương ứng của response model nếu làm mất khóa. Với response bắt buộc có khóa nullable, không loại bỏ khóa bằng `exclude_none`. Các yêu cầu này cũng áp dụng khi object được lồng vào response.

Backend nhận khóa bổ sung nhưng chỉ xuất bảy khóa trên. Không ép kiểu, sửa nguồn, điền default hoặc thay dữ liệu lỗi bằng null. Thiếu khóa, sai kiểu hoặc sai UUID gây `INVALID_DOCUMENT_METADATA` nội bộ (HTTP 500 theo mục 6). Việc đúng cấu trúc không xác nhận chất lượng nội dung hoặc tự chuyển tài liệu sang READY.

## 4. Endpoints giữa Backend ↔ AI Service (FastAPI `:8000`)

### 4.1. Document Ingestion (Bình) — `POST /rag/ingest`
**Request:**
```json
{
  "thesis_id": "uuid",
  "file_path": "/abs/or/shared/path/thesis.pdf"
}
```
**Response:**
```json
{
  "thesis_id": "uuid",
  "status": "READY",
  "total_pages": 64,
  "total_chunks": 128,
  "domain_context": { "...": "DomainContext object" }
}
```

### 4.2. Document Retrieval (Bình → Huyền) — `POST /rag/retrieve`
**Request:**
```json
{
  "thesis_id": "uuid",
  "query": "phương pháp xác minh số lượng tồn kho thực tế",
  "top_k": 4
}
```
**Response:**
```json
{
  "thesis_id": "uuid",
  "chunks": [
    {
      "chunk_id": "uuid",
      "page_number": 24,
      "content": "Nội dung đoạn trích dẫn...",
      "score": 0.87
    }
  ]
}
```

### 4.3. Khởi tạo phiên phản biện (Huyền) — `POST /defense/start`
**Request:**
```json
{
  "session_id": "uuid",
  "thesis_id": "uuid",
  "condition": "C",
  "max_followups_per_topic": 3,
  "domain_context": { "...": "DomainContext object" }
}
```
**Response:**
```json
{
  "session_id": "uuid",
  "turn_id": "uuid",
  "turn_index": 1,
  "agent_role": "RESEARCH_AGENT",
  "strategy": "OPENING",
  "raw_ai_question": "Mục tiêu nghiên cứu cốt lõi của đề tài là gì?",
  "evidence_chunks": [{ "chunk_id": "uuid", "page_number": 5, "snippet": "..." }],
  "tech_log": {
    "call_id": "uuid",
    "model_name": "gemini-2.5-flash-lite",
    "input_tokens": 620,
    "output_tokens": 45,
    "latency_ms": 1120
  }
}
```

### 4.4. Xử lý câu trả lời & sinh câu hỏi thích ứng (Huyền) — `POST /defense/respond`
**Request:**
```json
{
  "session_id": "uuid",
  "thesis_id": "uuid",
  "turn_id": "uuid",
  "student_answer": "Nâng cao độ chính xác của dữ liệu tồn kho.",
  "input_mode": "CHAT"
}
```
**Response:**
```json
{
  "session_id": "uuid",
  "next_turn_id": "uuid",
  "turn_index": 2,
  "should_end_session": false,
  "answer_assessment": "M2_PARTIAL",
  "strategy": "CLARIFY",
  "agent_role": "RESEARCH_AGENT",
  "raw_ai_question": "Em định nghĩa độ chính xác của dữ liệu tồn kho như thế nào?",
  "evidence_chunks": [{ "chunk_id": "uuid", "page_number": 12, "snippet": "..." }],
  "tech_log": {
    "call_id": "uuid",
    "model_name": "gemini-2.5-flash-lite",
    "input_tokens": 980,
    "output_tokens": 72,
    "latency_ms": 1450
  }
}
```

### 4.5. AI Assessment theo Rubric 3 (Tuyền) — `POST /assessment/evaluate`
**Request:**
```json
{
  "session_id": "uuid",
  "thesis_id": "uuid",
  "transcript": [
    { "turn_index": 1, "agent_role": "RESEARCH_AGENT", "question": "...", "answer": "..." }
  ]
}
```
**Response (AI pre-HITL — khóa cứng, không ghi đè):**
```json
{
  "session_id": "uuid",
  "scorer_type": "AI_PRE_HITL",
  "dimensions": {
    "D1": { "score": 3, "evidence_turns": [1, 2], "rationale": "..." },
    "D2": { "score": 3, "evidence_turns": [2, 3], "rationale": "..." },
    "D3": { "score": 2, "evidence_turns": [3], "rationale": "..." },
    "D4": { "score": 4, "evidence_turns": [2, 3], "rationale": "..." },
    "D5": { "score": "NE-O", "evidence_turns": [], "rationale": "Chưa có lượt hỏi về giới hạn nghiên cứu." }
  },
  "overall_feedback": "Nhận xét tổng quan cho sinh viên..."
}
```

## 5. Nguyên tắc HITL tách 3 bộ điểm (Backend Quyên & UI Tuyền)
1. `AI_PRE_HITL`: Lưu khóa cứng sau khi kết thúc phiên.
2. `LECTURER_INDEPENDENT`: Giảng viên chấm khi chưa được xem `AI_PRE_HITL`. API chỉ trả `AI_PRE_HITL` về giao diện Giảng viên sau khi đã lưu xong `LECTURER_INDEPENDENT` (`independent_locked = true`).
3. `FINAL_POST_HITL`: Điểm cuối sau khi giảng viên đối chiếu, hiệu chỉnh (bắt buộc có `override_reason`) và phê duyệt.

## 6. Document API giữa Frontend và Backend (prototype, R10–R19)

### 6.1. Quyền và HTTP

- Hai endpoint yêu cầu xác thực và role `STUDENT`. Xác thực và phân quyền trước khi nhận file. Danh tính thiếu hoặc không hợp lệ trả 401. LECTURER hoặc role không hợp lệ trả 403. Backend dùng danh tính đã xác thực và đối chiếu user trong DB. Không cấp quyền từ body.
- Khi `AUTH_DEMO_BYPASS=true`, header `x-demo-role` nhận STUDENT (mặc định khi thiếu header) hoặc LECTURER. Mọi client dùng chung danh tính demo theo role và có thể đổi role. Chỉ dùng cho prototype, không xác thực được người tham gia thật.
- Client dùng `Accept: application/json`. Response JSON thành công và lỗi đều dùng `Cache-Control: no-store`. Không công bố đường dẫn, danh tính nội bộ, thông tin lưu trữ hay dữ liệu chẩn đoán.
- Quy tắc lỗi mới chỉ áp dụng cho Document API. Giữ hành vi của `/api/health` và `/api/me`.

### 6.2. POST /api/documents/upload

Gửi `Content-Type: multipart/form-data` có boundary. Với FormData để trình duyệt tạo boundary. Hai phần bắt buộc, mỗi tên đúng một lần, không thêm trường khác.

| Field | Quy tắc |
|---|---|
| `file` | Một file tối đa 20 MiB (20.971.520 byte), đuôi .pdf không phân biệt hoa thường, MIME application/pdf, năm byte đầu là `%PDF-` |
| `title` | Chuỗi 1–255 điểm mã Unicode sau trim, không chứa ký tự điều khiển ASCII |

Giới hạn một file, một trường văn bản, hai part, 4.096 byte cho trường văn bản, 32 byte cho tên field, không lồng field. Tên file tối đa 255 byte, không có đường dẫn, khoảng trắng đầu cuối, tên thiết bị dành riêng hay ký tự không an toàn. Backend tự đặt tên vật lý. Kiểm tra chữ ký chỉ sàng lọc định dạng sơ bộ.

HTTP **201 Created** sau khi lưu PDF và metadata. Chỉ trả UUID string và DocumentStatus. Trạng thái khởi tạo là UPLOADED.

```json
{"thesis_id":"00000000-0000-4000-8000-000000000001","status":"UPLOADED"}
```

### 6.3. GET /api/documents/:thesisId/status

Không sử dụng body. `thesisId` là UUID string dạng hex 8-4-4-4-12, không phân biệt hoa thường, khác nil, không giới hạn phiên bản. Sai định dạng trả 400. Truy vấn theo cả Document ID và ID sinh viên. Không tìm thấy hoặc thuộc sinh viên khác đều trả cùng lỗi 404.

HTTP **200 OK** luôn có đủ bốn khóa.

```json
{
  "thesis_id": "00000000-0000-4000-8000-000000000001",
  "status": "UPLOADED",
  "total_pages": null,
  "domain_context": null
}
```

`thesis_id` là UUID của tài liệu. `total_pages` là số nguyên dương an toàn trong JavaScript hoặc null. `domain_context` là object theo mục 3 hoặc null. Dùng null khi chưa có metadata. Thiếu khóa hoặc undefined là lỗi nội bộ. Đọc giá trị thực tế, không suy diễn metadata từ status.

`status` là chuỗi thuộc DocumentStatus gồm UPLOADED (đã lưu), PROCESSING (đang xử lý), READY (ingestion hoàn tất theo tiêu chí nghiệp vụ) và FAILED (xử lý thất bại). Prototype chưa áp đặt điều kiện liên trường giữa trạng thái và metadata.

### 6.4. Error Contract

Chỉ trả hai chuỗi trong object `error`. FE xử lý theo code và có thể bản địa hóa thông báo. Không trả lỗi gốc, stack trace, SQL hoặc metadata Prisma.

```json
{"error":{"code":"INVALID_UUID","message":"Invalid document identifier."}}
```

| HTTP | error.code | error.message |
|---|---|---|
| 400 | INVALID_UUID | Invalid document identifier. |
| 400 | FILE_REQUIRED | A PDF file is required. |
| 400 | TITLE_REQUIRED | A title is required. |
| 400 | INVALID_TITLE | Invalid title. |
| 400 | INVALID_FILE_NAME | Invalid file name. |
| 400 | UNEXPECTED_FIELD | Unexpected form field. |
| 400 | TOO_MANY_FILES | Only one file is allowed. |
| 400 | INVALID_MULTIPART | Invalid multipart request. |
| 401 | INVALID_USER | Authentication required. |
| 403 | NOT_AUTHORIZED | Access denied. |
| 404 | DOCUMENT_NOT_FOUND | Document not found. |
| 409 | DOCUMENT_EXISTS | Document already exists. |
| 413 | FILE_TOO_LARGE | File exceeds the upload limit. |
| 415 | UNSUPPORTED_MEDIA_TYPE | Expected a multipart PDF upload. |
| 422 | INVALID_PDF | Invalid PDF. |
| 500 | INTERNAL_ERROR | Internal server error. |
| 500 | UNKNOWN_COMMIT | Upload outcome uncertain. Do not retry automatically. |
| 503 | SERVICE_UNAVAILABLE | Service temporarily unavailable. |

- Chỉ dùng 409 khi xác nhận xung đột file đích. P2002 chưa rõ nguyên nhân, lỗi storage khác, database, metadata và lỗi lạ trả 500 INTERNAL_ERROR. P2024 trực tiếp tại mapper trả 503. Ưu tiên phân loại của Service nếu đã có.
- Đối soát theo UUID khi ghi thất bại. Không xóa file khi gặp P2002 hoặc chưa xác minh quyền sở hữu thao tác ghi. Nếu compensation thất bại, giữ lỗi gốc và ghi nhận sự cố phụ nội bộ.
- Không tự động retry POST, kể cả khi timeout hoặc nhận 503. Với UNKNOWN_COMMIT, không gửi Retry-After, giữ file và đối soát vì DB có thể đã commit. Gửi lại có thể tạo tài liệu mới.
- GET chỉ retry có giới hạn và có khoảng chờ khi xác định lỗi tạm thời. Dừng polling khi không có quyền hoặc không tìm thấy tài liệu. Không polling vô hạn.

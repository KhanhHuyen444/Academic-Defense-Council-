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

#### Error Response Schema và HTTP Status / Error Codes (§4.1–4.2 — Backend ↔ AI Service)

Khi xử lý thất bại, `/rag/ingest` và `/rag/retrieve` trả về JSON lỗi kiểm soát (không lộ đường dẫn nội bộ, API key hay stack trace):

```json
{
  "error": {
    "code": "INVALID_PDF",
    "message": "Nội dung tệp không đúng chữ ký định dạng PDF."
  }
}
```

| HTTP | `error.code` | Ý nghĩa |
|---:|---|---|
| 400 | `INVALID_INPUT` | Request thiếu trường, `thesis_id` không phải UUID hợp lệ khác nil, `query` rỗng hoặc `top_k` ngoài `1..20` |
| 400 | `INVALID_FILE_PATH` | Đường dẫn tệp PDF không hợp lệ |
| 403 | `FORBIDDEN_FILE_PATH` | Đường dẫn tệp nằm ngoài thư mục dữ liệu được phép |
| 404 | `FILE_NOT_FOUND` | Không tìm thấy tệp PDF trong thư mục dữ liệu |
| 422 | `INVALID_PDF` | Tệp không phải `.pdf`, sai chữ ký `%PDF-`, bị hỏng hoặc không trích xuất được chunk |
| 422 | `RAG_EMPTY_CHUNKS` | Không tìm thấy chunk phù hợp khi truy vấn `/rag/retrieve` |
| 429 | `LLM_RATE_LIMIT` | Nhà cung cấp AI giới hạn tần suất khi trích xuất `DomainContext` |
| 500 | `EMBEDDING_ERROR` | Lỗi sinh vector embedding hoặc sai kích thước 384 |
| 500 | `INTERNAL_ERROR` | Lỗi xử lý nội bộ tại dịch vụ RAG |
| 502 | `INVALID_DOMAIN_CONTEXT` | `DomainContext` trích xuất từ LLM thiếu trường hoặc không khớp `thesis_id` |
| 502 | `RAG_THESIS_MISMATCH` | Kết quả retrieval trả sai `thesis_id` |
| 502 | `LLM_PROVIDER_ERROR` | Lỗi xử lý từ nhà cung cấp AI khi trích xuất `DomainContext` |
| 503 | `RAG_DB_ERROR` | Lỗi kết nối hoặc transaction `pgvector` (không ghi đè dữ liệu cũ khi lỗi) |
| 503 | `LLM_UNAVAILABLE` / `LLM_PROVIDER_MISCONFIGURED` | Dịch vụ hoặc cấu hình nhà cung cấp AI chưa sẵn sàng |
| 504 | `LLM_TIMEOUT` | Quá thời gian chờ phản hồi từ nhà cung cấp AI khi trích xuất `DomainContext` |

### 4.3. Khởi tạo phiên phản biện (Huyền) — `POST /defense/start`

> **Hợp đồng nội bộ Backend ↔ AI Service (Stateless AI Service).** Không áp dụng cho DTO Frontend ↔ Backend (§6, §7) và không làm thay đổi MOCK envelope v1 (§7.7).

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
  },
  "tech_logs": [
    {
      "call_id": "uuid",
      "model_name": "gemini-2.5-flash-lite",
      "input_tokens": 620,
      "output_tokens": 45,
      "latency_ms": 1120,
      "phase": "QUESTION_GENERATION",
      "attempt": 1,
      "status": "SUCCESS",
      "error_code": null,
      "agent_role": "RESEARCH_AGENT",
      "strategy": "OPENING"
    }
  ],
  "state_snapshot": {
    "schema_version": 1,
    "current_turn_id": "uuid",
    "state": { "...": "Python SharedState" }
  }
}
```

### 4.4. Xử lý câu trả lời & sinh câu hỏi thích ứng (Huyền) — `POST /defense/respond`

> **Hợp đồng nội bộ Backend ↔ AI Service (Stateless AI Service).** Backend gửi lại `state_snapshot` đã lưu từ lượt trước và lưu `state_snapshot` mới sau khi phản hồi thành công; `should_end_session` luôn là `false` trong giai đoạn demo (Manual End do Backend quản lý).
> Mapping `answer_assessment` từ phân loại nội bộ: `ADEQUATE -> M1_ADEQUATE`, `PARTIAL -> M2_PARTIAL`, `VAGUE -> M3_VAGUE`, `EVASIVE -> M4_EVASIVE`, `CONTRADICTORY -> M5_CONTRADICTORY`.

**Request:**
```json
{
  "session_id": "uuid",
  "thesis_id": "uuid",
  "turn_id": "uuid",
  "student_answer": "Nâng cao độ chính xác của dữ liệu tồn kho.",
  "input_mode": "CHAT",
  "state_snapshot": {
    "schema_version": 1,
    "current_turn_id": "uuid",
    "state": { "...": "Python SharedState từ lượt trước" }
  }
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
  },
  "tech_logs": [
    {
      "call_id": "uuid-classifier",
      "model_name": "gemini-2.5-flash-lite",
      "input_tokens": 710,
      "output_tokens": 54,
      "latency_ms": 820,
      "phase": "ANSWER_CLASSIFICATION",
      "attempt": 1,
      "status": "SUCCESS",
      "error_code": null,
      "agent_role": null,
      "strategy": null
    },
    {
      "call_id": "uuid",
      "model_name": "gemini-2.5-flash-lite",
      "input_tokens": 980,
      "output_tokens": 72,
      "latency_ms": 1450,
      "phase": "QUESTION_GENERATION",
      "attempt": 1,
      "status": "SUCCESS",
      "error_code": null,
      "agent_role": "RESEARCH_AGENT",
      "strategy": "CLARIFY"
    }
  ],
  "state_snapshot": {
    "schema_version": 1,
    "current_turn_id": "uuid",
    "state": { "...": "Python SharedState đã cập nhật" }
  }
}
```

#### Error Response Schema và HTTP Status / Error Codes (§4.3–4.4 — Backend ↔ AI Service)

Khi xử lý thất bại, `/defense/start` và `/defense/respond` trả về JSON lỗi kiểm soát (không lộ stack trace, API key hay prompt nội bộ) và vẫn bảo toàn `tech_logs` đã phát sinh trong request:

```json
{
  "error": {
    "code": "LLM_TIMEOUT",
    "message": "Yêu cầu tới mô hình AI bị quá thời gian phản hồi."
  },
  "tech_logs": []
}
```

| HTTP | `error.code` | Ý nghĩa |
|---:|---|---|
| 400 | `INVALID_INPUT` | Request thiếu trường, sai kiểu dữ liệu hoặc sai ràng buộc đầu vào (`condition != "C"`, `max_followups_per_topic` ngoài `1..3`) |
| 400 | `INVALID_STATE_SNAPSHOT` | `state_snapshot` thiếu, `schema_version != 1`, thiếu trường bắt buộc của `SharedState`/`DomainContext`/`TurnRecord` hoặc sai invariant lịch sử/RAG |
| 400 | `STATE_ID_MISMATCH` | `session_id` hoặc `thesis_id` trong request không khớp `state_snapshot` |
| 409 | `TURN_CONFLICT` | `turn_id` không khớp lượt đang chờ của `state_snapshot` |
| 409 | `TURN_ALREADY_ANSWERED` | Lượt hỏi đã có câu trả lời trước đó |
| 422 | `RAG_EMPTY_CHUNKS` | Không truy xuất được đoạn trích dẫn phù hợp trong `pgvector` |
| 429 | `LLM_RATE_LIMIT` | Nhà cung cấp AI giới hạn tần suất gọi |
| 500 | `INTERNAL_ERROR` | Lỗi xử lý nội bộ tại AI Service |
| 502 | `RAG_THESIS_MISMATCH` | Kết quả retrieval trả sai `thesis_id` |
| 502 | `INVALID_LLM_OUTPUT` | Output JSON từ LLM không đúng schema |
| 502 | `CITATION_VALIDATION_FAILED` | Câu hỏi LLM sinh ra có trích dẫn nguồn không hợp lệ |
| 502 | `LLM_PROVIDER_ERROR` | Lỗi xử lý chung từ nhà cung cấp AI |
| 503 | `RAG_RETRIEVAL_UNAVAILABLE` | Dịch vụ truy xuất RAG tạm thời không khả dụng |
| 503 | `LLM_UNAVAILABLE` | Dịch vụ mô hình AI tạm thời không khả dụng |
| 503 | `LLM_PROVIDER_MISCONFIGURED` | Cấu hình kết nối nhà cung cấp AI chưa hợp lệ |
| 504 | `LLM_TIMEOUT` | Quá thời gian chờ phản hồi từ mô hình AI |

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

## 7. Session API giữa Frontend và Backend (prototype kỹ thuật, G01–G12)

Phạm vi phê duyệt là phiên MOCK kết thúc thủ công. Các ví dụ minh họa cùng một phiên kỹ thuật theo thứ tự Create, Submit, Get, End. Điều kiện C dùng cho demo. Thiết kế thực nghiệm B–C chưa được phê duyệt. Mục này không sửa giao thức BE–AI ở §4, HITL ở §5 hoặc Document API ở §6.

### 7.1. Quyền, HTTP và validation

- Cả bốn endpoint yêu cầu STUDENT. Xác thực và kiểm tra quyền trước khi xử lý body. Khi `AUTH_DEMO_BYPASS=true`, header tùy chọn `x-demo-role` mặc định STUDENT khi thiếu. LECTURER hoặc role không hợp lệ trả 403. Danh tính thiếu hoặc không hợp lệ trả 401. Đối chiếu user và role trong DB. Danh tính dùng chung theo role chỉ dành cho demo.
- Backend lấy danh tính từ xác thực. Document và Session phải cùng thuộc người dùng hiện tại. Scope truy vấn theo owner, Turn theo Session được phép truy cập. Trả cùng 404 cho tài nguyên không tồn tại và ngoài phạm vi, theo loại tài nguyên đang tra cứu. Không nhận user, role, condition hay provider từ client.
- Client gửi `Accept: application/json`. POST gửi `Content-Type: application/json`, UTF-8. Chỉ nhận JSON object với đúng các khóa đã liệt kê, không có query parameter nghiệp vụ. Không ép kiểu. Client phải gửi khóa duy nhất. Express parser mặc định chưa bảo đảm phát hiện mọi khóa trùng trong JSON gốc. Không bổ sung parser tùy biến hoặc dependency cho việc này.
- Giới hạn JSON riêng cho Session là 128 KiB (131.072 byte), áp dụng trước validation trường, độc lập với giới hạn answer. Body lớn hơn trả 413 REQUEST_TOO_LARGE. Đặt parser Session trước global JSON parser, giữ nguyên Document API, /api/me và /api/health.
- UUID theo §1, dạng chuỗi 8-4-4-4-12 chữ số hex, khác nil, so sánh không phân biệt hoa thường. Mọi timestamp là chuỗi ISO 8601 UTC hậu tố Z.
- Thành công và lỗi đều trả JSON với `Cache-Control: no-store`. Chỉ xuất các khóa DTO đã quy định. Không lộ user, đường dẫn, state nội bộ, cấu hình provider, SQL, stack trace, điểm hoặc chẩn đoán nội bộ.

### 7.2. Kiểu dữ liệu chung

Mặc định mọi khóa trong request và response đều bắt buộc, không nhận null, trừ ngoại lệ ghi rõ. Các nhóm DTO dưới đây được trải trực tiếp vào object khi mô tả “cộng”, không bọc thêm khóa.

| DTO | Khóa | Kiểu và quy tắc |
|---|---|---|
| SessionSummary | session_id, thesis_id | UUID |
| SessionSummary | condition | A, B hoặc C. Backend gán C cho phiên demo mới, bất biến |
| SessionSummary | status | ACTIVE, COMPLETED hoặc FAILED_SYSTEM |
| SessionSummary | started_at, ended_at | Timestamp. Riêng ended_at bắt buộc có khóa nhưng nullable |
| DefenseTurn | turn_id, turn_index | UUID và số nguyên dương, chỉ số liên tục từ 1 trong một Session |
| DefenseTurn | agent_role | RESEARCH_AGENT, METHOD_AGENT hoặc CRITICAL_REVIEWER |
| DefenseTurn | strategy | OPENING, CLARIFY, PROBE hoặc MOVE_ON |
| DefenseTurn | raw_ai_question | String. Câu hỏi MOCK xác định được theo phiên bản và có nhãn [DEMO] |
| DefenseTurn | student_answer, input_mode | String và CHAT hoặc VOICE. Bắt buộc cả hai khi đã trả lời, bỏ cả hai khi chưa trả lời, không trả null |
| DefenseTurn | evidence_chunks | EvidenceChunk[], MOCK lưu và trả [] |
| DefenseTurn | created_at | Timestamp tạo câu hỏi, không biểu thị thời điểm trả lời |
| EvidenceChunk | chunk_id, page_number, snippet | UUID, số nguyên dương và string |
| EvidenceChunk | score | Number hữu hạn, tùy chọn, không nullable |

Một DefenseTurn lưu một câu hỏi và câu trả lời tương ứng. DB dùng studentAnswer null cho lượt chưa trả lời. Giá trị inputMode mặc định CHAT trong DB không chứng minh đã trả lời. Kiểm tra role tác nhân, strategy, mode và JSON evidence lúc chạy. Không tự thay evidence null hoặc sai cấu trúc bằng []. DomainContext nếu được trao đổi phải tuân thủ §3.1. MOCK không tạo DomainContext và các DTO Session không xuất trường này.

### 7.3. POST /api/sessions — Create

Request chỉ nhận thesis_id (UUID). MOCK chấp nhận UPLOADED hoặc READY, từ chối PROCESSING và FAILED với 409 DOCUMENT_NOT_READY. Không cập nhật Document thành READY. Có thể tạo nhiều phiên trên cùng Document.

```json
{
  "thesis_id": "20000000-0000-4000-8000-000000000001"
}
```

Backend sinh UUID cho Session và các Turn MOCK. Tạo và kiểm tra câu hỏi OPENING ngoài transaction ghi. Kiểm tra lại quyền, ownership và trạng thái Document trong transaction ngắn, ghi Session ACTIVE, Turn 1 và envelope cùng nhau. Chỉ trả 201 sau commit. Response là SessionSummary cộng current_turn (DefenseTurn chưa trả lời).

```json
{
  "session_id": "10000000-0000-4000-8000-000000000001",
  "thesis_id": "20000000-0000-4000-8000-000000000001",
  "condition": "C",
  "status": "ACTIVE",
  "started_at": "2026-12-26T08:00:00.000Z",
  "ended_at": null,
  "current_turn": {
    "turn_id": "30000000-0000-4000-8000-000000000001",
    "turn_index": 1,
    "agent_role": "RESEARCH_AGENT",
    "strategy": "OPENING",
    "raw_ai_question": "[DEMO] Câu hỏi kiểm thử mở đầu.",
    "evidence_chunks": [],
    "created_at": "2026-12-26T08:00:00.000Z"
  }
}
```

Lỗi riêng gồm INVALID_THESIS_ID, DOCUMENT_NOT_FOUND và DOCUMENT_NOT_READY. Áp dụng lỗi chung, provider và ghi dữ liệu ở §7.9. Gửi lại có thể tạo phiên mới.

### 7.4. POST /api/sessions/:sessionId/turns — Submit

Path sessionId là UUID. Request gồm turn_id (UUID hiện hành), student_answer (string) và input_mode (CHAT hoặc VOICE). VOICE stub chỉ phục vụ kiểm thử kỹ thuật.

```json
{
  "turn_id": "30000000-0000-4000-8000-000000000001",
  "student_answer": "Nội dung kiểm thử kỹ thuật.",
  "input_mode": "CHAT"
}
```

Kiểm tra answer còn nội dung sau trim và tối đa 10.000 Unicode code point trên chuỗi gốc sau giải mã JSON. Từ chối NUL và surrogate không ghép cặp. Giữ nguyên khoảng trắng, xuống dòng và Unicode, không truncate hoặc normalize. Sai quy tắc trả 400 INVALID_ANSWER khi body nằm trong giới hạn. Một code point ngoài BMP có thể chiếm 12 byte dưới dạng cặp JSON escape, nên 10.000 điểm mã có thể cần 120.000 byte trước phần bao JSON.

Chỉ nhận pending turn của Session ACTIVE. Ghi answer và mode vào đúng row, tạo Turn kế tiếp với index tăng một và cập nhật state theo §7.8. Thành công trả 200 với session_id (UUID), status (SessionStatus), answered_turn (DefenseTurn đã trả lời) và next_turn (DefenseTurn hoặc null). Khóa next_turn luôn có mặt. MOCK thành công luôn trả object và giữ ACTIVE. Null dành cho mở rộng terminal sau khi có phê duyệt AI, chưa được phát sinh trong MOCK.

```json
{
  "session_id": "10000000-0000-4000-8000-000000000001",
  "status": "ACTIVE",
  "answered_turn": {
    "turn_id": "30000000-0000-4000-8000-000000000001",
    "turn_index": 1,
    "agent_role": "RESEARCH_AGENT",
    "strategy": "OPENING",
    "raw_ai_question": "[DEMO] Câu hỏi kiểm thử mở đầu.",
    "evidence_chunks": [],
    "created_at": "2026-12-26T08:00:00.000Z",
    "student_answer": "Nội dung kiểm thử kỹ thuật.",
    "input_mode": "CHAT"
  },
  "next_turn": {
    "turn_id": "30000000-0000-4000-8000-000000000002",
    "turn_index": 2,
    "agent_role": "RESEARCH_AGENT",
    "strategy": "CLARIFY",
    "raw_ai_question": "[DEMO] Câu hỏi kiểm thử tiếp theo.",
    "evidence_chunks": [],
    "created_at": "2026-12-26T08:01:00.000Z"
  }
}
```

Sau kiểm tra quyền và Session, ưu tiên lỗi terminal trước xung đột Turn. Turn ngoài Session trả 404 TURN_NOT_FOUND. Turn đã trả lời trả 409 TURN_ALREADY_ANSWERED. Turn không còn hiện hành hoặc snapshot thay đổi trả 409 TURN_CONFLICT. FE giữ draft khi lỗi, GET đối soát khi xung đột hoặc chưa rõ kết quả. Xem lỗi validation, provider và persistence ở §7.9.

### 7.5. GET /api/sessions/:sessionId — Get

Path sessionId là UUID, không có body. Trả 200 với SessionSummary cộng current_turn_id (UUID bắt buộc, nullable) và turns (DefenseTurn[] theo turn_index tăng dần). ACTIVE trỏ đến đúng một pending turn cuối. Terminal trả current_turn_id null, giữ lượt chưa trả lời trong transcript. GET không gọi provider hoặc sửa dữ liệu.

```json
{
  "session_id": "10000000-0000-4000-8000-000000000001",
  "thesis_id": "20000000-0000-4000-8000-000000000001",
  "condition": "C",
  "status": "ACTIVE",
  "started_at": "2026-12-26T08:00:00.000Z",
  "ended_at": null,
  "current_turn_id": "30000000-0000-4000-8000-000000000002",
  "turns": [
    {
      "turn_id": "30000000-0000-4000-8000-000000000001",
      "turn_index": 1,
      "agent_role": "RESEARCH_AGENT",
      "strategy": "OPENING",
      "raw_ai_question": "[DEMO] Câu hỏi kiểm thử mở đầu.",
      "evidence_chunks": [],
      "created_at": "2026-12-26T08:00:00.000Z",
      "student_answer": "Nội dung kiểm thử kỹ thuật.",
      "input_mode": "CHAT"
    },
    {
      "turn_id": "30000000-0000-4000-8000-000000000002",
      "turn_index": 2,
      "agent_role": "RESEARCH_AGENT",
      "strategy": "CLARIFY",
      "raw_ai_question": "[DEMO] Câu hỏi kiểm thử tiếp theo.",
      "evidence_chunks": [],
      "created_at": "2026-12-26T08:01:00.000Z"
    }
  ]
}
```

Đọc Session và transcript trên cùng snapshot bằng một câu truy vấn nhất quán hoặc transaction đọc REPEATABLE READ. Nhiều câu truy vấn ở READ COMMITTED mặc định có thể thấy các thời điểm khác nhau. Áp dụng lỗi quyền, INVALID_SESSION_ID, SESSION_NOT_FOUND và lỗi nội bộ ở §7.9.

### 7.6. POST /api/sessions/:sessionId/end — Manual End

Path sessionId là UUID. Bắt buộc gửi object rỗng.

```json
{}
```

Trả 200 với SessionSummary. Backend chuyển ACTIVE sang COMPLETED, thiết lập ended_at một lần và giữ nguyên transcript kể cả lượt cuối chưa trả lời. Không tạo answer, câu hỏi, Assessment hay thay đổi HITL. End lặp trên COMPLETED trả 200 với cùng ended_at và revision. FAILED_SYSTEM trả 409 SESSION_FAILED_SYSTEM. Các lỗi chung theo §7.9.

```json
{
  "session_id": "10000000-0000-4000-8000-000000000001",
  "thesis_id": "20000000-0000-4000-8000-000000000001",
  "condition": "C",
  "status": "COMPLETED",
  "started_at": "2026-12-26T08:00:00.000Z",
  "ended_at": "2026-12-26T08:05:00.000Z"
}
```

ACTIVE có ended_at null. COMPLETED và FAILED_SYSTEM là terminal, có ended_at không sớm hơn started_at. GET đọc được cả hai, Submit bị từ chối với 409 tương ứng. Dữ liệu thời gian vi phạm invariant trả INTERNAL_ERROR, không tự bổ sung timestamp. Prototype chỉ kết thúc thủ công, không tự kết thúc theo số lượt, thời gian hoặc chỉ dẫn provider. Chưa có transition tự động sang FAILED_SYSTEM, kể cả khi timeout đơn lẻ.

### 7.7. SharedState và provenance nội bộ

DefenseTurn trong PostgreSQL là nguồn transcript chính. Mỗi Session MOCK mới bắt buộc lưu envelope v1 dưới đây trong sharedState JSONB. Đây là snapshot điều phối nội bộ, không phải DTO công khai hoặc Python SharedState truyền sang AI.

```json
{
  "schema_version": 1,
  "provider": {
    "mode": "MOCK",
    "version": "mock-v1"
  },
  "revision": 1,
  "state": {
    "session_id": "10000000-0000-4000-8000-000000000001",
    "thesis_id": "20000000-0000-4000-8000-000000000001",
    "condition": "C",
    "turn_index": 1,
    "current_turn_id": "30000000-0000-4000-8000-000000000001"
  }
}
```

- Kiểm tra đầy đủ khóa và kiểu v1. schema_version là số nguyên 1. provider.mode là MOCK, provider.version là mock-v1 được hỗ trợ. Sau restart khôi phục đúng provider và version đã lưu, không tự chuyển MOCK sang AI.
- revision là số nguyên dương, bắt đầu 1 khi Create, tăng đúng một lần cho mỗi mutation thành công. End lặp, GET và rollback không tăng revision.
- state.session_id, thesis_id và condition khớp Session. turn_index là số nguyên bằng chỉ số Turn lớn nhất. current_turn_id bắt buộc, khớp UUID pending khi ACTIVE và null khi terminal. End giữ turn_index.
- Ngoại lệ dữ liệu cũ hoặc provenance không xác định (kể cả thiếu, null hoặc phiên bản không nhận diện được) không làm lỏng invariant của MOCK mới. Không mặc định đây là AI thật, không tạo hoặc sửa provenance giả, không coi là dữ liệu thực nghiệm hợp lệ. GET có thể đọc transcript hợp lệ theo quyền và trạng thái từ DB. Chặn Submit với INTERNAL_ERROR nếu không khôi phục được provider hoặc state hợp lệ. Manual End chỉ được phép khi quyền, ownership, transcript và trạng thái nghiệp vụ hợp lệ. Khi không có envelope tin cậy, giữ nguyên dữ liệu provenance chưa xác định, không dựng revision hoặc state thay thế.

### 7.8. Transaction và concurrency

1. Submit đọc quyền, ownership, Session, pending turn và snapshot gồm revision, turn_id, turn_index và state. Gọi provider và validate output ngoài transaction ghi. Timeout hoặc output sai không ghi answer của request này.
2. Mở transaction ngắn. Submit và End cùng khóa row Session bằng SELECT FOR UPDATE có tham số. Kiểm tra lại quyền, ownership, status, pending turn, turn_id và snapshot kể cả revision dưới khóa. End dùng dữ liệu hiện hành dưới khóa, tuân thủ ngoại lệ §7.7 và kiểm tra terminal trước khi ghi.
3. Submit chỉ cập nhật Turn đúng Session, đúng UUID và chưa trả lời. Conditional update phải tác động đúng một row. Không ghi đè answer. Insert Turn kế tiếp, bảo vệ unique (sessionId, turnIndex), cập nhật envelope và commit nguyên tử. Rollback xác định hủy toàn bộ thay đổi của transaction.
4. End ghi trạng thái, thời điểm kết thúc và cập nhật envelope hợp lệ trong cùng transaction. Nếu Submit commit trước, End giữ Turn mới chưa trả lời. Nếu End commit trước, Submit không được ghi thêm Turn. Hai End chỉ đổi trạng thái một lần.
5. Hai Submit có thể cùng gọi provider trước khóa, dù chỉ một được ghi cho cùng pending turn. Trước tích hợp AI cần xử lý chi phí, đối soát và logging của cả các lần gọi không được sử dụng.

### 7.9. Session Error Contract, cache và retry

Chỉ trả hai chuỗi error.code và error.message. Bảng dưới chỉ áp dụng cho Session, kể cả khi trùng mã với §6.4. FE xử lý theo code.

```json
{
  "error": {
    "code": "TURN_ALREADY_ANSWERED",
    "message": "This turn has already been answered."
  }
}
```

| error.code | HTTP | error.message |
|---|---:|---|
| INVALID_REQUEST | 400 | Invalid request. |
| INVALID_JSON | 400 | Invalid JSON request. |
| INVALID_THESIS_ID | 400 | Invalid thesis identifier. |
| INVALID_SESSION_ID | 400 | Invalid session identifier. |
| INVALID_TURN_ID | 400 | Invalid turn identifier. |
| INVALID_ANSWER | 400 | Invalid student answer. |
| INVALID_INPUT_MODE | 400 | Invalid input mode. |
| UNEXPECTED_FIELD | 400 | Unexpected request field. |
| INVALID_USER | 401 | Authentication required. |
| NOT_AUTHORIZED | 403 | Access denied. |
| DOCUMENT_NOT_FOUND | 404 | Document not found. |
| SESSION_NOT_FOUND | 404 | Session not found. |
| TURN_NOT_FOUND | 404 | Turn not found. |
| DOCUMENT_NOT_READY | 409 | Document is not available for this session. |
| SESSION_COMPLETED | 409 | Session has already been completed. |
| SESSION_FAILED_SYSTEM | 409 | Session has ended due to a system failure. |
| TURN_ALREADY_ANSWERED | 409 | This turn has already been answered. |
| TURN_CONFLICT | 409 | Session state has changed. Reload the session. |
| REQUEST_TOO_LARGE | 413 | Request body exceeds the allowed limit. |
| UNSUPPORTED_CONTENT_TYPE | 415 | Expected an application/json request. |
| INTERNAL_ERROR | 500 | Internal server error. |
| SESSION_COMMIT_UNKNOWN | 500 | Session write outcome uncertain. Do not retry automatically. |
| QUESTION_PROVIDER_ERROR | 502 | Invalid question provider response. |
| QUESTION_PROVIDER_UNAVAILABLE | 503 | Question provider is temporarily unavailable. |
| SERVICE_UNAVAILABLE | 503 | Service temporarily unavailable. |
| QUESTION_PROVIDER_TIMEOUT | 504 | Question provider timed out. |

- JSON sai cú pháp dùng INVALID_JSON, sai cấu trúc chung dùng INVALID_REQUEST, thiếu hoặc sai trường nghiệp vụ dùng mã INVALID tương ứng. Trường dư kể cả condition dùng UNEXPECTED_FIELD. Lỗi dữ liệu nội bộ hoặc lỗi lạ dùng INTERNAL_ERROR. Chỉ trả 409 cho xung đột đã xác định, không suy từ mọi P2002. Chỉ dùng 503 cho lỗi tạm thời đã phân loại.
- Áp dụng no-store cho cả lỗi. GET chỉ retry có giới hạn và khoảng chờ khi lỗi tạm thời, dừng khi 401, 403 hoặc 404. Không tự retry bất kỳ POST nào, kể cả End, timeout và 503.
- Khi chưa rõ kết quả commit, không khẳng định rollback. Ưu tiên SESSION_COMMIT_UNKNOWN, HTTP 500, không gửi Retry-After. FE giữ draft. Khi mất response hoặc kết quả chưa rõ, Submit và End đối soát qua GET theo session_id, kiểm tra trạng thái, turn_id, answer và current_turn_id trước thao tác tiếp theo. Create chưa có durable idempotency key. Nếu chưa biết session_id, ghi nhận kết quả chưa xác định và đối soát với Backend, không tự tạo phiên mới.

### 7.10. Giới hạn prototype và các quyết định hoãn

- GET chưa phân trang. Kiểm tra hiệu năng transcript dài và cơ chế chống ghi trùng bền vững trước pilot. Giới hạn parser, demo identity và duplicate provider calls nêu ở trên vẫn áp dụng.
- AI Integration cần chốt tiêu chí READY và ingestion, handoff và khôi phục Python SharedState, kiểm tra ID theo §4.3–4.4, chuyển content thành snippet kèm nguồn chunk và trang, terminal payload khi should_end_session, lưu answer_assessment và xử lý nhiều lần gọi. Không dựng evidence, citation, đánh giá hoặc TechnicalLog giả. Chỉ log lần gọi LLM thực tế. Assessment và HITL theo §4.5–5 thuộc giai đoạn riêng.
- Trước pilot, nhóm nghiên cứu phải duyệt định nghĩa B–C, phân bổ và đơn vị phân tích, số phiên và lượt, thời gian, tiêu chí kết thúc, thất bại không phục hồi, xử lý gián đoạn và loại dữ liệu, CHAT/VOICE, nhận dạng, bảo mật, lưu trữ và ẩn danh. Rà soát nhu cầu thời điểm trả lời, phiên bản model, prompt, retrieval, logging, chấm độc lập, nhiều người chấm, giới hạn unique (sessionId, scorerType) và hitl_reviews chưa có trong Prisma. Giữ nguyên Rubric. Kiểm thử MOCK không phải bằng chứng đánh giá giả thuyết B–C.

### 7.11. GET /api/sessions — List

Yêu cầu xác thực và vai trò `STUDENT` theo cùng middleware của §7.1. Không có request body; chỉ truy vấn các phiên thuộc `userId` từ phiên xác thực (kèm ownership tài liệu), sắp xếp theo `started_at DESC` (tie-breaker `id DESC`). Dùng `Cache-Control: no-store`.

Trả `200 OK` với object `{ "sessions": [...] }`. Mỗi phần tử gồm đầy đủ trường của `SessionSummary` cộng thêm `thesis_title` (string từ `documents.title`) và `turn_count` (số nguyên không âm từ đếm lượt `defense_turns`). Không trả `turns`/transcript, `sharedState`, `technical_logs`, `assessments`, `user_id` hoặc bất kỳ trường nội bộ nào.

```json
{
  "sessions": [
    {
      "session_id": "10000000-0000-4000-8000-000000000001",
      "thesis_id": "20000000-0000-4000-8000-000000000001",
      "condition": "C",
      "status": "ACTIVE",
      "started_at": "2026-12-26T08:00:00.000Z",
      "ended_at": null,
      "thesis_title": "Hệ thống hỗ trợ bảo vệ khóa luận",
      "turn_count": 2
    }
  ]
}
```

Khi sinh viên chưa có phiên nào, trả `200 OK` với `{ "sessions": [] }`. Các lỗi xác thực, phân quyền và lỗi hệ thống tuân theo §7.9 (`401 INVALID_USER`, `403 NOT_AUTHORIZED`, `500 INTERNAL_ERROR`, `503 SERVICE_UNAVAILABLE`).

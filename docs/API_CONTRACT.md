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

## 8. API chấm độc lập, đối chiếu và duyệt kết quả (D7.1)

Đây là đặc tả cho các route mới. Giữ nguyên §4.5, §5 và §7, kể cả response của Get và Manual End.

### 8.1. Phạm vi và quyền

- Bảy route dưới /api/lecturer yêu cầu LECTURER. Prototype dùng hàng đợi chung các phiên COMPLETED có Document cùng chủ với Session. Chỉ một người chấm mỗi phiên. Lần ghi đầu tiên gắn hồ sơ với giảng viên đang xác thực. Sau đó chỉ người này được liệt kê, đọc và ghi hồ sơ đó. Chưa có phân công theo hội đồng trong schema.
- /result yêu cầu STUDENT sở hữu cả Session và Document. Kiểm tra danh tính và role trong DB trước khi xử lý body theo §7.1. Không nhận danh tính người chấm, người học, quyền công bố hay cờ khóa từ client. Demo vẫn mặc định STUDENT khi thiếu x-demo-role.
- :id là UUID của Session. Phiên không tồn tại, ngoài phạm vi hoặc chưa COMPLETED đều trả 404 SESSION_NOT_FOUND. Danh sách bỏ qua các phiên này. GET không body, không ghi dữ liệu. Không nhận query. PUT và POST dùng JSON object UTF-8, giới hạn 128 KiB. Áp dụng quy tắc header, UUID, UTC, khóa duy nhất, không ép kiểu và no-store của §7.1. Chỉ nhận và trả các khóa nêu dưới đây.
- Mọi lần ghi gửi revision là số nguyên không âm của hồ sơ vừa đọc. Trong cùng transaction, khóa Session, kiểm tra lại quyền, trạng thái, người chấm và revision, ghi nguyên tử rồi mới trả 200. Mỗi lần thành công tăng revision hồ sơ đúng một và đặt updated_at theo giờ server. Không sửa sharedState hoặc revision của §7.7. GET đọc trên cùng snapshot.

### 8.2. DTO và bất biến

Mọi khóa bắt buộc và khác null trừ khi ghi rõ. Ký hiệu ? sau tên khóa nghĩa là có thể bỏ khóa. Các nhóm cộng thêm được trải trực tiếp như §7.2.

| DTO | Cấu trúc |
|---|---|
| Identity | id UUID, name chuỗi còn nội dung sau trim |
| Assessment | session_id trùng :id, scorer_type đúng loại bên dưới, dimensions, overall_feedback chuỗi như §4.5. Chỉ Final cho phép thêm override_reason? kiểu chuỗi |
| dimensions | Đúng D1, D2, D3, D4, D5. Mỗi mục chỉ có score (số nguyên 1–4 hoặc chuỗi NE-O, NE-V), evidence_turns (mảng có thể rỗng gồm các turn_index nguyên dương không trùng lặp trong cùng một tiêu chí của các lượt đã có câu trả lời hợp lệ — `student_answer` khác null và còn nội dung sau `trim()` — trong transcript phiên này; cùng một turn_index được phép xuất hiện ở các tiêu chí khác nhau), rationale (chuỗi) |
| IndependentDraft | dimensions và overall_feedback như trên, cho phép score null ở từng mục. Vẫn phải gửi đủ năm mục |
| LecturerDraft | comment và override_reason đều là chuỗi, mặc định rỗng |
| Summary | SessionSummary §7.2 với status COMPLETED và ended_at khác null, cộng thesis_title (chuỗi), student (Identity), review_status, independent_locked (boolean), revision |
| ReviewRecord | session_id, review_status, revision, updated_at (timestamp hoặc null), draft (LecturerDraft), independent_draft? (IndependentDraft), independent (Independent hoặc null), independent_locked, review_reason (chuỗi hoặc null), final_post_hitl (Final hoặc null), lecturer (Identity hoặc null), approved_at (timestamp hoặc null) |

Hồ sơ mới có review_status PENDING, revision 0, independent_locked false, draft mặc định, bỏ independent_draft và đặt các trường nullable của ReviewRecord bằng null. Hai trạng thái còn lại là NEEDS_REVIEW và APPROVED. Chỉ khi duyệt mới điền lecturer, approved_at và final_post_hitl. Trạng thái duyệt tách biệt với status của Session.

Mỗi loại có tối đa một Assessment theo (sessionId, scorerType). AI là AI_PRE_HITL do backend lưu khóa ngay khi nhận kết quả hợp lệ. Independent là LECTURER_INDEPENDENT của người chấm. Final là FINAL_POST_HITL tạo và khóa lúc duyệt. Không sửa, xóa, mở khóa hoặc ghi đè bất kỳ bộ điểm đã khóa nào. Nháp không phải bộ điểm thứ tư.

Chỉ cho giảng viên xem AI sau khi commit khóa, khi independentLocked và isLocked của Independent đều true, Independent hợp lệ và đúng người chấm. Trước đó không lộ điểm, nhận xét, bằng chứng đánh giá, chênh lệch hay tình trạng có AI qua bất kỳ DTO hoặc lỗi nào. Không trả dữ liệu đánh giá theo lượt trong transcript. Không suy ra quyền xem AI từ trạng thái review.

### 8.3. GET /api/lecturer/sessions

Trả 200 với object có sessions là Summary[] theo ended_at giảm dần, cùng thời điểm xếp session_id tăng dần. Không có phiên trả {"sessions":[]}. Không trả transcript hoặc bộ điểm.

### 8.4. GET /api/lecturer/sessions/:id

Trả 200 với DTO Get §7.5 (current_turn_id null, giữ cả lượt cuối chưa trả lời) cộng thesis_title, student như Summary, ai_public luôn false, ai_pre_hitl và review (ReviewRecord). ai_pre_hitl là AI hợp lệ đã khóa nếu đủ quyền xem và có dữ liệu, còn lại null. Không gọi AI.

### 8.5. PUT /api/lecturer/sessions/:id/draft

Body gồm revision và ít nhất một trong draft (LecturerDraft), independent_draft (IndependentDraft), independent (Independent đầy đủ). Không gửi đồng thời hai dạng independent. Thay toàn bộ từng nhóm được gửi, giữ nhóm bị bỏ qua. Lưu independent_draft đặt independent về null, lưu independent bỏ independent_draft. Sau khóa chỉ cho sửa draft. Vi phạm trả 409 INDEPENDENT_ALREADY_LOCKED và không lưu phần nào. Trả 200 với ReviewRecord.

### 8.6. POST /api/lecturer/sessions/:id/lock

Body gồm revision và assessment? (Independent). Nếu thiếu assessment, dùng independent đầy đủ đã lưu. Không tự chuyển nháp thiếu điểm thành điểm chính thức. Thiếu bộ đầy đủ trả 409 INDEPENDENT_REQUIRED. Khóa lặp trả 409 INDEPENDENT_ALREADY_LOCKED. Ghi Independent với raterId từ xác thực, isLocked true, đặt independentLocked true và bỏ independent_draft trong cùng transaction. Không cần AI để khóa. Trả 200 với ReviewRecord, không kèm AI.

### 8.7. GET /api/lecturer/sessions/:id/comparison

Kiểm tra khóa trước khi kiểm tra AI. Chưa khóa trả 409 INDEPENDENT_NOT_LOCKED. Thiếu AI trả 409 AI_ASSESSMENT_UNAVAILABLE. Trả 200 với session_id, revision, independent (Independent đã khóa), ai_pre_hitl (AI đã khóa) và final_post_hitl (Final sau duyệt, trước đó null). Đối chiếu theo từng D1–D5, không quy đổi NE thành số.

### 8.8. POST /api/lecturer/sessions/:id/review

| Body | Chuyển trạng thái |
|---|---|
| {"revision":0,"action":"REQUEST_REVIEW","reason":"Kiểm tra lại lượt 2"} | PENDING sang NEEDS_REVIEW. reason là chuỗi bắt buộc, lưu sau trim, rỗng lưu null |
| {"revision":1,"action":"RESUME"} | NEEDS_REVIEW về PENDING, đặt review_reason về null |

Revision trong ví dụ chỉ minh họa. Sai trạng thái nguồn trả 409 INVALID_REVIEW_TRANSITION. Trả 200 với ReviewRecord. Cả hai thao tác giữ nguyên điểm, nháp và khóa. NEEDS_REVIEW vẫn cho lưu nháp, khóa và đối chiếu theo các điều kiện trên.

### 8.9. POST /api/lecturer/sessions/:id/approve

Body gồm revision và final (Final đầy đủ). Chỉ duyệt từ PENDING. NEEDS_REVIEW trả 409 REVIEW_RESUME_REQUIRED. Áp dụng cùng kiểm tra khóa và AI như §8.7. So sánh trực tiếp score từng mục với AI đã lưu. Nếu bất kỳ mục nào khác, kể cả đổi giữa NE-O và NE-V, final.override_reason phải còn nội dung sau trim, nếu thiếu trả 400 OVERRIDE_REASON_REQUIRED. Chỉ sửa lời nhận xét, rationale hoặc evidence_turns không bắt buộc lý do. Không lấy lý do từ draft.

Ghi Final với raterId của giảng viên, đặt hitlApproved true, review_status APPROVED, lecturer từ DB và approved_at theo giờ server trong cùng transaction. Trả 200 với ReviewRecord. Từ đây mọi PUT và POST của §8 kể cả duyệt lại trả 409 REVIEW_ALREADY_APPROVED cho người chấm có quyền.

### 8.10. GET /api/sessions/:id/result

Sau kiểm tra sở hữu, nếu chưa duyệt trả 404 RESULT_NOT_PUBLISHED, không trả hồ sơ chờ. Chỉ trả 200 khi hitlApproved true, review_status APPROVED và có Final hợp lệ đã khóa cùng người duyệt và thời điểm duyệt. Response chỉ gồm các trường sau.

| Khóa | Giá trị |
|---|---|
| session_id, thesis_title, student_name | UUID phiên, tiêu đề và tên sinh viên dạng chuỗi |
| started_at, ended_at, turn_count | Hai timestamp và số nguyên đếm tất cả lượt như §7.5 |
| review_status, ai_visible, ai_pre_hitl | APPROVED, false, null |
| published | Object gồm assessment (chỉ session_id, scorer_type FINAL_POST_HITL, dimensions, overall_feedback), lecturer_name (chuỗi), approved_at (timestamp) |

Dựng response theo danh sách trên. Không trả override_reason, Independent, nội dung AI, nháp, review_reason, định danh người chấm hay transcript.

### 8.11. Lỗi và đối soát

Dùng đúng envelope §7.9 gồm error.code và error.message dạng chuỗi. Dùng lại mã và thông báo §7.9 cho 400 INVALID_SESSION_ID, INVALID_JSON, INVALID_REQUEST (kể cả revision thiếu, sai kiểu hoặc tổ hợp khóa sai), UNEXPECTED_FIELD, 401 INVALID_USER, 403 NOT_AUTHORIZED, 404 SESSION_NOT_FOUND, 413 REQUEST_TOO_LARGE, 415 UNSUPPORTED_CONTENT_TYPE, 500 INTERNAL_ERROR, SESSION_COMMIT_UNKNOWN và 503 SERVICE_UNAVAILABLE.

| HTTP | error.code | error.message |
|---:|---|---|
| 400 | INVALID_DRAFT | Invalid review draft. |
| 400 | INVALID_ASSESSMENT | Invalid assessment. |
| 400 | INVALID_REVIEW_ACTION | Invalid review action or reason. |
| 400 | OVERRIDE_REASON_REQUIRED | A score change requires an override reason. |
| 404 | RESULT_NOT_PUBLISHED | Result not published. |
| 409 | REVIEW_CONFLICT | Review has changed. Reload the session. |
| 409 | INDEPENDENT_REQUIRED | A complete independent assessment is required. |
| 409 | INDEPENDENT_ALREADY_LOCKED | Independent assessment is already locked. |
| 409 | INDEPENDENT_NOT_LOCKED | Lock the independent assessment first. |
| 409 | AI_ASSESSMENT_UNAVAILABLE | AI assessment is not available. |
| 409 | INVALID_REVIEW_TRANSITION | Invalid review status transition. |
| 409 | REVIEW_RESUME_REQUIRED | Resume the review before approval. |
| 409 | REVIEW_ALREADY_APPROVED | Review is already approved. |

Nháp sai dùng INVALID_DRAFT (kể cả khi `independent_draft` chọn lượt chưa trả lời hoặc chỉ có khoảng trắng làm `evidence_turns`). Independent hoặc Final do client gửi sai, kể cả sai phiên, loại điểm hoặc lượt dẫn chứng chưa có câu trả lời hợp lệ, dùng INVALID_ASSESSMENT. Action hoặc reason không hợp lệ dùng INVALID_REVIEW_ACTION. Sau kiểm tra quyền và trạng thái đã duyệt, revision cũ trả REVIEW_CONFLICT. Dữ liệu lưu sai cấu trúc hoặc cờ khóa, duyệt không nhất quán trả INTERNAL_ERROR, không xuất điểm. Không tự retry PUT hoặc POST. Khi xung đột hoặc chưa rõ commit, giữ nháp tại client và đọc lại §8.4 trước khi ghi tiếp.

### 8.12. Blocker tích hợp AI và lưu hồ sơ

- Manual End §7.6 ghi job PENDING cùng transaction kết thúc phiên AI hợp lệ có ít nhất một lượt đã trả lời (`student_answer` khác null và còn nội dung sau `trim()`) và chưa có AI_PRE_HITL. Sau commit, worker chuyển job sang RUNNING, tăng attempt và gửi riêng các lượt đã trả lời tới POST /assessment/evaluate ngoài transaction. Chỉ attempt hiện hành còn lease được ghi điểm đã khóa và SUCCEEDED trong cùng transaction. Lỗi không đảo ngược End. Không gọi AI từ GET hoặc dựng điểm giả.
- FAILED chỉ tự chạy lại khi có next_retry_at đến hạn. Worker chỉ tự đặt lịch cho phản hồi giới hạn tần suất HTTP 429 không có dấu hiệu kết quả chưa rõ, tối đa ba lần gọi tính cả lần đầu. Timeout, mất kết nối, hết lease hoặc chưa rõ commit cần đối soát. Trạng thái job là nội bộ. Khi thiếu AI vẫn chấm độc lập được, chặn comparison và approve theo §8.7.
- Migration D7.2 bổ sung ai_assessment_jobs và hitl_reviews, không tự gán người chấm hoặc dựng hồ sơ cho dữ liệu cũ. Cần kiểm chứng migration trên PostgreSQL và tích hợp dịch vụ §4.5 trước triển khai. §4.5 chưa quy định telemetry và phiên bản model. Chỉ lưu log thực nhận hợp lệ. Không dùng sharedState hoặc localStorage làm nguồn xác nhận quyền, khóa hoặc duyệt.

## 9. D11.1 — Authentication & Account Management

### 9.1. Phạm vi và phân quyền

Mục này mô tả xác thực thật và điều kiện dùng demo cho các API ở §6–8. Backend quyết định vai trò từ database. Phạm vi sở hữu hồ sơ và phân công nhiều giảng viên thuộc D11.3, cần kiểm chứng riêng.

| Method và URL | Xác thực thật | Vai trò | Khi bật demo, không gửi Authorization |
|---|---|---|---|
| GET /api/health | Public | Mọi client | Trả thêm trạng thái qua `demoBypass` như chế độ thật |
| POST /api/auth/register | Public, giới hạn IP | Chỉ tạo STUDENT | Quy tắc đăng ký giữ nguyên |
| POST /api/auth/login | Public, Origin, giới hạn IP | STUDENT, LECTURER | Vẫn cần credentials thật và khóa ký |
| POST /api/auth/refresh | Cookie + Origin | Cả hai | Vẫn cần cookie thật và khóa ký |
| POST /api/auth/logout | Cookie + Origin | Cả hai | Giữ nguyên, chấp nhận thiếu cookie |
| GET /api/me | Bearer | Cả hai | Danh tính demo |
| PATCH /api/me | Bearer | Cả hai | Từ chối |
| POST /api/auth/change-password | Bearer + Origin | Cả hai | Từ chối |
| /api/documents/* | Bearer | STUDENT | STUDENT demo |
| /api/sessions/* | Bearer | STUDENT | STUDENT demo |
| /api/lecturer/sessions/* | Bearer | LECTURER | LECTURER demo |

`AUTH_DEMO_BYPASS` mặc định tắt. Chỉ `true` hoặc `false` hợp lệ khi khai báo. Bật demo chỉ được phép khi `NODE_ENV` là `local`, `development` hoặc `test`. Production, môi trường thiếu hoặc không xác định sẽ từ chối khởi động nếu bật bypass. Khi được phép dùng demo, `x-demo-role` nhận STUDENT (mặc định) hoặc LECTURER, vai trò khác trả 403. Nếu đã gửi Authorization thì luôn kiểm tra Bearer trên route được bảo vệ, không chuyển sang demo khi lỗi. Chế độ thật bỏ qua `x-demo-role`.

### 9.2. Headers, dữ liệu và lỗi dùng chung

- **Bearer** là header `Authorization: Bearer <access_token>`. Không gửi identity hay role trong body.
- **Origin** yêu cầu header `Origin` khớp chính xác `FRONTEND_ORIGIN` trên login, refresh, logout và change-password, kể cả client ngoài trình duyệt. Thiếu hoặc sai trả 403 trước khi thay đổi cookie. Các route khác có thể gọi không kèm Origin.
- CORS chỉ cấp quyền đọc cho origin đã cấu hình, hỗ trợ credentials, Authorization, Content-Type và `x-demo-role` riêng cho demo. OPTIONS không cần JWT, origin sai hoặc thiếu trả 403. CORS không thay thế xác thực hay kiểm tra CSRF.
- **JSON** yêu cầu `Content-Type: application/json`, tối đa 16 KiB. Gửi object với đủ trường liệt kê, mọi giá trị là chuỗi. Trường khác, kể cả `role`, `id`, `userId`, `passwordHash`, bị từ chối. Họ tên, mã sinh viên và email không chứa ký tự điều khiển, được trim. Độ dài tên, mã và mật khẩu tính theo code point Unicode. Mật khẩu giữ nguyên khoảng trắng, dấu và hoa/thường.
- Response xác thực thật dùng `Cache-Control: no-store`. PublicUser có đúng 5 trường. Prisma `fullName` và `studentCode` ánh xạ thành `full_name` và `student_code`. LECTURER do script cấp có `student_code: null`. Không trả passwordHash, tokenHash hay quan hệ nội bộ.

**Response hồ sơ** dùng cho register, GET và PATCH me.

```json
{
  "user": {
    "id": "<uuid>",
    "email": "student@example.org",
    "full_name": "Nguyễn Văn A",
    "student_code": "SV001",
    "role": "STUDENT"
  }
}
```

**Response phiên** dùng cho login và refresh.

```json
{
  "access_token": "<access_token>",
  "user": {
    "id": "<uuid>",
    "email": "student@example.org",
    "full_name": "Nguyễn Văn A",
    "student_code": "SV001",
    "role": "STUDENT"
  }
}
```

Các nhóm lỗi dưới đây áp dụng khi endpoint yêu cầu header hoặc body tương ứng. Mã lỗi riêng ghi thêm ở §9.3.

| Nhóm | HTTP | error.code | Ý nghĩa |
|---|---:|---|---|
| JSON | 400 | INVALID_JSON | Parser không đọc được JSON |
| JSON | 400 | INVALID_INPUT | Thiếu trường, sai kiểu, định dạng hoặc độ dài |
| JSON | 400 | UNEXPECTED_FIELD | Trường ngoài danh sách cho phép |
| JSON | 413 | REQUEST_TOO_LARGE | Vượt giới hạn body |
| JSON | 415 | UNSUPPORTED_CONTENT_TYPE | Media type hoặc encoding không hỗ trợ |
| Bearer | 401 | MISSING_AUTHENTICATION | Thiếu Authorization |
| Bearer | 401 | INVALID_TOKEN | Token sai hoặc không khớp user và session |
| Bearer | 401 | ACCESS_TOKEN_EXPIRED | Access token hết hạn |
| Bearer | 401 | SESSION_REVOKED | Phiên đã bị thu hồi |
| Origin | 403 | ORIGIN_DENIED | Origin không được phép |
| Demo / phân quyền | 403 | NOT_AUTHORIZED | Vai trò không được phép |
| Login | 401 | INVALID_CREDENTIALS | Email hoặc mật khẩu không chính xác. |
| Refresh | 401 | INVALID_TOKEN | Cookie thiếu, sai, hết hạn, đã dùng hoặc phiên bị thu hồi |
| Register | 409 | EMAIL_ALREADY_EXISTS | Email đã tồn tại |
| Đổi mật khẩu | 400 | INVALID_CURRENT_PASSWORD | Mật khẩu hiện tại không đúng hoặc không dùng được |
| Đổi mật khẩu | 400 | PASSWORD_REUSE | Mật khẩu mới trùng mật khẩu hiện tại |
| Đổi mật khẩu | 409 | PASSWORD_CONFLICT | Mật khẩu thay đổi trong lúc xử lý |
| Register, login | 429 | RATE_LIMITED | Vượt hạn mức IP |
| Hệ thống | 503 | AUTH_CONFIGURATION_ERROR | Thiếu cấu hình Origin hoặc khóa ký cần thiết |
| Hệ thống | 503 | DATABASE_FAILURE | Thao tác database thất bại |
| Hệ thống | 500 | INTERNAL_ERROR | Lỗi nội bộ |

Các route nghiệp vụ §6–8 vẫn dùng 401 `INVALID_USER` cho lỗi xác thực, 403 `NOT_AUTHORIZED` cho thiếu quyền. Lỗi database từ bước xác thực có thể trả 503 `DATABASE_FAILURE`. Ví dụ error envelope:

```json
{"error":{"code":"RATE_LIMITED","message":"Bạn đã thực hiện quá nhiều yêu cầu. Vui lòng thử lại sau."}}
```

### 9.3. Bảy endpoint

#### POST /api/auth/register

Public, JSON. Tạo tài khoản STUDENT. Email tối đa 254 ký tự, lowercase sau trim, dạng địa chỉ có domain chứa dấu chấm, phần trước @ tối đa 64 ký tự. Tên 1–120, mã sinh viên 1–64, mật khẩu 15–128. Không nhận role dù là STUDENT.

```json
{"email":"student@example.org","password":"<password_15_to_128>","full_name":"Nguyễn Văn A","student_code":"SV001"}
```

201, response hồ sơ §9.2. Lưu hash Argon2id, không tạo phiên hay cookie. Lỗi JSON, 409 EMAIL_ALREADY_EXISTS, 429 RATE_LIMITED. Kiểm tra email cũ sau chuẩn hóa và xử lý tranh chấp unique email. Chưa có unique index trên biểu thức chuẩn hóa hoặc trên student_code.

#### POST /api/auth/login

Public, Origin, JSON. Email như register, mật khẩu 1–128. Cả hai vai trò đều đăng nhập được bằng tài khoản có mật khẩu hợp lệ.

```json
{"email":"student@example.org","password":"<password>"}
```

200, response phiên §9.2 và Set-Cookie §9.4. Tạo AuthSession riêng và refresh token đầu tiên trong một transaction. Lỗi Origin, JSON, 429 RATE_LIMITED. Sai mật khẩu, email không có hoặc khớp nhiều tài khoản sau chuẩn hóa, hash lỗi hoặc `disabled:` cùng trả 401 INVALID_CREDENTIALS.

#### POST /api/auth/refresh

Origin và `Cookie: refresh_token=<opaque_token>`, không cần Bearer, không gửi body. Chỉ đọc token từ cookie, không đọc body hoặc query. Kiểm tra token, hạn dùng và trạng thái phiên. 200, response phiên §9.2 với user hiện tại và cookie mới. Lỗi Origin hoặc 401 INVALID_TOKEN kèm xóa cookie khi refresh không hợp lệ. Phát hiện dùng lại sẽ thu hồi phiên theo §9.4.

#### POST /api/auth/logout

Origin, gửi cookie refresh nếu có. Không cần Bearer hay body. Thu hồi AuthSession khớp cookie, không tác động thiết bị khác. 204, không body, xóa cookie kể cả khi thiếu, sai hoặc đã logout. Lặp lại an toàn. Lỗi Origin hoặc 503 DATABASE_FAILURE khi không xác nhận được việc thu hồi, không báo thành công giả.

#### GET /api/me

Bearer, không body. Trả thông tin mới nhất của tài khoản thuộc phiên hiện tại. 200, response hồ sơ §9.2. Không ghi dữ liệu hay đổi cookie. Lỗi Bearer. Ngoại lệ demo hợp lệ khi thiếu Authorization trả `{"user":{"id":"<uuid>","email":"<demo_email>","role":"STUDENT"}}` hoặc vai trò LECTURER. Demo sai role trả 403 NOT_AUTHORIZED.

#### PATCH /api/me

Bearer, JSON. Chỉ nhận `full_name` dài 1–120 sau trim, giữ nguyên dấu tiếng Việt. Dùng ID từ phiên, không nhận ID từ client.

```json
{"full_name":"Nguyễn Văn Bình"}
```

200, response hồ sơ §9.2 với tên mới. Không đổi email, role, mã sinh viên, mật khẩu, cookie hoặc phiên. Lỗi Bearer và JSON.

#### POST /api/auth/change-password

Bearer, Origin, JSON. Mật khẩu hiện tại 1–128 ký tự, mật khẩu mới 15–128 và khác mật khẩu hiện tại.

```json
{"current_password":"<current_password>","new_password":"<new_password>"}
```

204, không body. Xác minh mật khẩu, cập nhật hash và thu hồi mọi phiên của đúng user trong cùng transaction. Xóa cookie sau commit, không cấp token mới, cần login lại. Lỗi Bearer, Origin, JSON, 400 INVALID_CURRENT_PASSWORD hoặc PASSWORD_REUSE, 409 PASSWORD_CONFLICT.

### 9.4. Token, phiên và hạn mức

- Access token là JWT HS256, `typ=at+jwt`, thời hạn 900 giây. Backend xác minh chữ ký, thời gian, issuer `academic-defense-council`, audience `defense-api`, `sub` (UUID user) và `sid` (UUID AuthSession). Phiên phải thuộc user và chưa bị revoke. Email và role lấy từ DB. JWT chưa hết hạn vẫn bị từ chối sau khi thu hồi phiên.
- Refresh token opaque gồm 32 byte ngẫu nhiên mã hóa base64url. DB chỉ lưu SHA-256 của token. Mỗi token mới có TTL 604800 giây. Cookie `refresh_token` có HttpOnly, Path=/api/auth, SameSite=Lax, Max-Age=604800, không đặt Domain. Secure bật ngoài local/development/test. Không trả refresh token trong JSON.
- Mỗi login tạo một family. Refresh khóa User rồi AuthSession, đánh dấu token cũ đã dùng và tạo một successor liên kết bằng previousId. Cookie chỉ gửi sau commit. Dùng lại token đã tiêu thụ sẽ revoke family đó, kể cả khi hai refresh chạy đồng thời. Không có khoảng dung sai. Token vừa nhận từ request thắng cũng có thể mất hiệu lực.
- Mỗi IP được 10 login và 5 register trong 15 phút, hai bộ đếm độc lập. Khi nhận 429, chờ theo `Retry-After` (giây), xem `RateLimit` và `RateLimit-Policy`. MemoryStore theo từng process, reset khi khởi động lại, không đồng bộ giữa các instance. Express không tin trực tiếp X-Forwarded-For. Cần cấu hình proxy tin cậy phù hợp trước khi triển khai sau reverse proxy.

### 9.5. Hướng dẫn frontend

1. Login bằng JSON với `credentials: 'include'`. Dùng tùy chọn này cho cả refresh, logout và change-password để trình duyệt nhận, gửi hoặc xóa cookie. Để trình duyệt tự gửi Origin. Giữ access_token trong memory và dùng user trả về cho giao diện.
2. Gửi Bearer khi gọi API được bảo vệ. Không gửi x-demo-role trong chế độ thật. Không đọc cookie HttpOnly bằng JavaScript hoặc lưu refresh token vào localStorage.
3. Khi tải lại trang, có thể gọi refresh một lần để khôi phục phiên. Khi nhiều request nhận 401 do access token hết hạn, chia sẻ một promise refresh (single-flight), đồng bộ giữa các tab dùng chung cookie. Chỉ phát lại request phù hợp tối đa một lần. Không tự retry POST refresh khi mất phản hồi vì server có thể đã commit rotation.
4. Không refresh đệ quy khi login hoặc refresh trả 401. Khi phiên bị revoke hoặc refresh bị từ chối, xóa state và yêu cầu login. Sau logout hoặc đổi mật khẩu thành công cũng xóa state và ngăn refresh đang chạy ghi lại token cũ.
5. Với 403 kiểm tra quyền và Origin, không thử refresh để nâng quyền. Với 409 xử lý trùng email hoặc xung đột mật khẩu theo code. Với 429 chờ Retry-After. Với 503 báo dịch vụ chưa sẵn sàng và đối soát trạng thái trước khi lặp thao tác ghi.
6. Khác port có thể khác origin nhưng vẫn cùng site. Dùng cùng hostname và scheme khi phát triển. Nếu khác site, SameSite=Lax có thể chặn cookie trên fetch POST dù CORS cho phép credentials. Ưu tiên cùng site hoặc reverse proxy, không tự hạ chính sách cookie.

### 9.6. Cấu hình và cấp giảng viên demo

- Chế độ thật cần `JWT_ACCESS_SECRET` ngẫu nhiên tối thiểu 32 byte, base64url không padding, riêng cho từng môi trường. `JWT_SECRET` cũ không thay thế được. `FRONTEND_ORIGIN` là một origin chính xác, không có dấu / cuối, ví dụ `http://localhost:5173`. Ngoài local/development/test bắt buộc HTTPS. Demo không cần khóa nếu bỏ hẳn biến và không cấp JWT.
- Không có API đăng ký giảng viên. Từ backend, chạy `npm.cmd run auth:create-lecturer` trong terminal tương tác. Node nạp file môi trường ở root nếu có. Không truyền đối số. Nhập email, họ tên, mật khẩu 15–128 ký tự và xác nhận ẩn. Ctrl+C để hủy lúc nhập.
- Chỉ cho phép NODE_ENV local/development/test. DATABASE_URL phải trỏ PostgreSQL loopback localhost hoặc 127.0.0.1, port 5432, database defense_council, query duy nhất `?schema=public`. Đặt TEST_PG_CLUSTER bằng system_identifier lấy độc lập từ cluster Docker demo/test được phép. Tài khoản DB cần đọc được pg_control_system(). Script kiểm tra lại cluster, database và schema trong transaction trước khi ghi.
- Chỉ tạo mới LECTURER với student_code null và hash Argon2id. Email đã tồn tại kể cả STUDENT hoặc tài khoản disabled đều bị từ chối. Không nâng quyền, đặt lại mật khẩu, tạo phiên, chạy migration hoặc seed.

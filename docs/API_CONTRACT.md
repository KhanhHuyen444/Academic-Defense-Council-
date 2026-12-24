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

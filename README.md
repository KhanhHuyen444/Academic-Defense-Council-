# Hệ thống Hội đồng Phản biện Học thuật Ảo (Prototype V2)

Monorepo phục vụ giai đoạn phát triển **Prototype V2 (Demo 7 ngày)** và mở rộng cho thực nghiệm đối chứng **A/B/C** (Multi-Agent AI + Adaptive Questioning + Human-in-the-Loop).

## 1. Cấu trúc thư mục & Phân quyền sở hữu

```text
academic-defense-council/
├── docker-compose.yml          # PostgreSQL + pgvector (Quyên)
├── .env.example                # Mẫu biến môi trường (mỗi thành viên tự dùng Gemini API key riêng)
├── docs/
│   └── API_CONTRACT.md         # Hợp đồng API & bộ ID chuẩn dùng chung cả 4 thành viên
├── frontend/                   # React + TS + Vite + Tailwind + shadcn/ui (Quyên & Tuyền)
│   ├── DESIGN.md               # Quy chuẩn giao diện nạp cho Antigravity
│   └── src/
│       ├── types/contract.ts   # TypeScript interfaces khớp API_CONTRACT.md
│       └── components/voice/   # Module VoiceBar (Tuyền phụ trách độc lập)
├── backend/                    # Node.js + Express + Prisma (Quyên)
│   ├── prisma/schema.prisma    # Quản lý bảng nghiệp vụ (KHÔNG chạm bảng document_chunks)
│   └── src/middleware/         # authMiddleware (hỗ trợ AUTH_DEMO_BYPASS=true ngày 1-4)
└── ai-service/                 # Python + FastAPI (Huyền, Bình, Tuyền)
    ├── sql/001_init_pgvector.sql  # Bảng document_chunks do Python/Bình quản lý riêng
    └── app/
        ├── adapters/           # LLMProviderAdapter (Huyền)
        ├── models/             # SharedState & schemas (Huyền)
        ├── rag/                # PDF Parser, Chunking, Embedding, pgvector (Bình)
        ├── agents/             # Research, Method, Critical Reviewer + Orchestrator (Huyền)
        └── assessment/         # Rubric 3 AI Assessment (Tuyền)
```

## 2. Quy ước nhánh GitHub
- `main`: Bản ổn định đã kiểm thử (merge cuối Ngày 2, Ngày 4, Ngày 6).
- `dev`: Nhánh tích hợp hằng ngày.
- Nhánh cá nhân:
  - `feat/fe-be-core` (Bảo Quyên)
  - `feat/rag-pipeline` (Thái Bình)
  - `feat/multi-agent` (Khánh Huyền)
  - `feat/voice-hitl` (Ngọc Tuyền)

## 3. Khởi chạy nhanh môi trường local

### Bước 1: Tạo `.env` và chạy PostgreSQL (`pgvector`)
```bash
cp .env.example .env
# Mở .env và dán Gemini API Key cá nhân vào LLM_API_KEY
docker compose up -d
```

### Bước 2: Chạy Backend (Node.js + Prisma)
```bash
cd backend
npm install
npx prisma generate
npx prisma db push
npm run dev
```

### Bước 3: Chạy AI Service (Python + FastAPI)
```bash
cd ai-service
python -m venv .venv
# Windows: .venv\Scripts\activate | macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

### Bước 4: Khởi tạo & chạy Frontend (React + Vite + shadcn/ui)
```bash
cd frontend
npm install
npm run dev
```

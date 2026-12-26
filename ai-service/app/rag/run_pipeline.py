"""CLI chạy thử pipeline RAG (Parser + Chunking + Embedding 384 + DomainContext) và xuất mock JSON."""

from __future__ import annotations

import argparse
import json
import os
import sys
import uuid
from pathlib import Path
from typing import List

from dotenv import load_dotenv

AI_SERVICE_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = AI_SERVICE_DIR.parent
if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(dotenv_path=REPO_ROOT / ".env")

from app.models.state import DomainContext
from app.rag.domain_extractor import extract_domain_context
from app.rag.embedder import get_embedder
from app.rag.pipeline import process_pdf_local, retrieve_in_memory

DEFAULT_THESIS_ID = "11111111-1111-4111-8111-111111111111"
DEFAULT_MOCK_DIR = AI_SERVICE_DIR / "app" / "rag" / "mocks"
DEFAULT_SAMPLE_DIR = REPO_ROOT / "sample_data"


def _has_real_gemini_key() -> bool:
    key = os.getenv("LLM_API_KEY", "").strip()
    return bool(key) and not key.startswith("your-personal-")


def _build_draft_domain_context_from_text(thesis_id: str, pages: List) -> DomainContext:
    """Tạo bản nháp DomainContext từ văn bản PDF thật khi chưa có LLM_API_KEY trong .env.

    Lưu ý: Chỉ dùng để xuất file mock tạm khi chạy offline; khi có LLM_API_KEY sẽ gọi Gemini.
    """
    full_text = "\n".join(p.text for p in pages)
    first_page = pages[0].text if pages else ""

    lines = [ln.strip() for ln in first_page.splitlines() if ln.strip()]
    field = ""
    topic = ""
    for i, ln in enumerate(lines):
        low = ln.lower()
        if "ngành:" in low or "lĩnh vực:" in low:
            field = ln.split(":", 1)[1].strip()
        if "đề tài" in low and i + 1 < len(lines) and not topic:
            topic = lines[i + 1].strip()
    if not field:
        field = "Hệ thống thông tin quản lý"
    if not topic:
        topic = lines[0] if lines else "Khóa luận tốt nghiệp"

    tech_candidates = [
        "PostgreSQL", "pgvector", "FastAPI", "React", "TypeScript", "Python",
        "Node.js", "Prisma", "XGBoost", "Prophet", "Docker", "Sentence-Transformers",
        "PyMuPDF", "Tailwind CSS", "Redis", "REST API", "Gemini", "LLM", "RAG",
    ]
    technologies = [t for t in tech_candidates if t.lower() in full_text.lower()]

    methodology = "Design Science Research kết hợp thực nghiệm đối chứng"
    for ln in full_text.splitlines():
        if "phương pháp" in ln.lower() and ":" in ln:
            candidate = ln.split(":", 1)[1].strip()
            if len(candidate) >= 15:
                methodology = candidate
                break

    objectives: List[str] = []
    in_obj = False
    for ln in full_text.splitlines():
        low = ln.lower()
        if "mục tiêu" in low and len(ln) < 60:
            in_obj = True
            continue
        if in_obj:
            if ln.startswith(("-", "•", "1.", "2.", "3.", "4.")):
                objectives.append(ln.lstrip("-•0123456789. ").strip())
                if len(objectives) >= 4:
                    break
            elif len(objectives) >= 2 and (ln.isupper() or ln.lower().startswith(("chương", "1.", "phạm vi"))):
                break

    if not objectives:
        objectives = [
            "Xây dựng và kiểm chứng giải pháp kỹ thuật giải quyết bài toán của đề tài.",
            "Đánh giá hiệu quả thực nghiệm dựa trên dữ liệu và chỉ số đo lường cụ thể.",
        ]

    summary_lines: List[str] = []
    in_summary = False
    for ln in full_text.splitlines():
        low = ln.lower()
        if "tóm tắt" in low and len(ln) < 40:
            in_summary = True
            continue
        if in_summary:
            if low.startswith(("từ khóa", "keywords", "chương", "mục lục")):
                break
            if len(ln) > 20:
                summary_lines.append(ln)

    raw_summary = " ".join(summary_lines).strip()
    sentences = [s.strip() for s in raw_summary.replace("...", ".").split(". ") if s.strip()]
    if sentences:
        selected = [s.rstrip(".") + "." for s in sentences[:4]]
        summary = " ".join(selected)
    else:
        summary = f"Khóa luận thuộc lĩnh vực {field} với đề tài '{topic}', ứng dụng {', '.join(technologies[:4])}."

    return DomainContext(
        thesis_id=thesis_id,
        field=field,
        topic=topic,
        technologies=technologies,
        methodology=methodology,
        key_objectives=objectives,
        summary=summary,
    )


def verify_and_export(
    pdf_files: List[Path],
    export_dir: Path,
    primary_query: str,
    top_k: int = 10,
    allow_offline_fallback: bool = False,
) -> None:
    embedder = get_embedder()
    export_dir.mkdir(parents=True, exist_ok=True)

    for idx, pdf_path in enumerate(pdf_files):
        thesis_id = DEFAULT_THESIS_ID if idx == 0 else str(uuid.uuid5(uuid.NAMESPACE_URL, pdf_path.name))
        print(f"\n=== [{idx + 1}/{len(pdf_files)}] Xử lý: {pdf_path.name} (thesis_id={thesis_id}) ===")

        pages, chunks, embeddings = process_pdf_local(
            thesis_id=thesis_id,
            file_path=pdf_path,
            embedder=embedder,
        )
        dim = len(embeddings[0]) if embeddings else 0
        non_empty_pages = sum(1 for p in pages if p.text.strip())
        pages_covered = sorted({c.page_number for c in chunks})
        print(f"  - Tổng số trang: {len(pages)} (có chữ: {non_empty_pages})")
        print(f"  - Tổng số chunks: {len(chunks)}")
        print(f"  - Các trang có chunk: {pages_covered}")
        print(f"  - Chiều vector embedding: {dim} (yêu cầu: 384)")
        if dim != 384:
            raise RuntimeError(f"Chiều vector sai: {dim} != 384")
        sample_snippet = chunks[0].content[:140].replace("\n", " ") if chunks else ""
        print(f"  - Mẫu tiếng Việt chunk[0] (trang {chunks[0].page_number}): {sample_snippet}...")

        if idx == 0:
            if _has_real_gemini_key():
                print("  - Đang gọi Gemini LLM để trích xuất DomainContext...")
                domain_ctx = extract_domain_context(pages=pages, thesis_id=thesis_id)
                extraction_source = "gemini"
            elif allow_offline_fallback:
                print("  - [CẢNH BÁO] Chưa có LLM_API_KEY trong .env -> dùng trích xuất heuristic từ PDF thật.")
                domain_ctx = _build_draft_domain_context_from_text(thesis_id, pages)
                extraction_source = "offline_heuristic"
            else:
                raise RuntimeError(
                    "Chưa có LLM_API_KEY trong .env. Hãy dán key vào .env hoặc truyền --allow-offline-fallback."
                )

            query_emb = embedder.embed_query(primary_query)
            retrieved = retrieve_in_memory(chunks, embeddings, query_emb, top_k=min(top_k, len(chunks)))

            dc_path = export_dir / "mock_domain_context.json"
            dc_path.write_text(
                json.dumps(domain_ctx.model_dump(), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

            chunks_payload = {
                "thesis_id": thesis_id,
                "chunks": [c.model_dump() for c in retrieved],
            }
            chunks_path = export_dir / "mock_retrieval_chunks.json"
            chunks_path.write_text(
                json.dumps(chunks_payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

            print(f"  - Đã xuất ({extraction_source}): {dc_path}")
            print(f"  - Đã xuất ({len(retrieved)} chunks): {chunks_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Chạy pipeline RAG local và xuất mock JSON.")
    parser.add_argument("--sample-dir", type=Path, default=DEFAULT_SAMPLE_DIR)
    parser.add_argument("--export-dir", type=Path, default=DEFAULT_MOCK_DIR)
    parser.add_argument("--query", type=str, default="phương pháp nghiên cứu, kiến trúc hệ thống và đánh giá thực nghiệm")
    parser.add_argument("--top-k", type=int, default=10)
    parser.add_argument("--allow-offline-fallback", action="store_true")
    args = parser.parse_args()

    pdf_files = sorted(args.sample_dir.glob("*.pdf"))
    if not pdf_files:
        raise FileNotFoundError(f"Không tìm thấy file .pdf nào trong {args.sample_dir}")

    verify_and_export(
        pdf_files=pdf_files,
        export_dir=args.export_dir,
        primary_query=args.query,
        top_k=args.top_k,
        allow_offline_fallback=args.allow_offline_fallback,
    )


if __name__ == "__main__":
    main()

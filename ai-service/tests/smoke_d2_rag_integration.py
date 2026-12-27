"""
Live Smoke Test cho D2.1 — RAG & Multi-Agent Integration (pgvector + Gemini SDK).
Giới hạn cứng: tối đa 8 SDK attempts (bao gồm retry). Không fallback sang mock.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Optional

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import TechnicalLogger, get_llm_adapter, load_ai_service_env
from app.agents.data_loader import validate_domain_context_raw
from app.agents.orchestrator import DefenseOrchestrator
from app.models.state import SharedState, validate_non_nil_uuid
from app.rag.vector_store import _connect

MAX_API_ATTEMPTS = 8


def _discover_ingested_thesis() -> Optional[str]:
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT thesis_id::text
                FROM document_chunks
                GROUP BY thesis_id
                ORDER BY count(*) DESC
                LIMIT 1
                """
            )
            row = cur.fetchone()
            return row[0] if row else None


def run_live_d2_smoke(thesis_id: Optional[str] = None, domain_json: Optional[str] = None) -> None:
    load_ai_service_env()
    if not domain_json or not str(domain_json).strip():
        raise ValueError("Bắt buộc truyền --domain-json trỏ tới file DomainContext thực tế.")

    domain_path = Path(domain_json)
    if not domain_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy file DomainContext: {domain_path}")

    raw_domain = json.loads(domain_path.read_text(encoding="utf-8"))
    domain_context = validate_domain_context_raw(raw_domain)

    if thesis_id is not None:
        canonical_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")
        if canonical_thesis_id != domain_context.thesis_id.lower():
            raise ValueError(
                f"thesis_id ({canonical_thesis_id}) không khớp với thesis_id trong DomainContext ({domain_context.thesis_id})"
            )
        resolved_thesis_id = canonical_thesis_id
    else:
        resolved_thesis_id = _discover_ingested_thesis()
        if not resolved_thesis_id:
            raise RuntimeError(
                "Không tìm thấy luận văn nào đã ingest trong bảng document_chunks (pgvector). "
                "Cần ingest ít nhất 1 PDF qua POST /rag/ingest trước khi chạy smoke D2.1."
            )
        if resolved_thesis_id.lower() != domain_context.thesis_id.lower():
            raise ValueError(
                f"thesis_id trong pgvector ({resolved_thesis_id}) không khớp với thesis_id trong DomainContext ({domain_context.thesis_id})"
            )

    state = SharedState(
        session_id="dddd4444-4444-4444-8444-444444444444",
        thesis_id=resolved_thesis_id,
        condition="C",
        domain_context=domain_context,
    )

    tlog = TechnicalLogger()
    adapter = get_llm_adapter(technical_logger=tlog, max_total_attempts=MAX_API_ATTEMPTS)
    orch = DefenseOrchestrator(adapter=adapter, top_k=4)

    def _print_chunks(label: str, chunks) -> None:
        print(
            label,
            json.dumps(
                [
                    {"chunk_id": c.chunk_id, "page_number": c.page_number, "score": c.score}
                    for c in chunks
                ],
                ensure_ascii=False,
            ),
        )

    print(f"=== LIVE D2.1 RAG + MULTI-AGENT SMOKE (thesis_id={resolved_thesis_id}, model={adapter.model_name}) ===")
    r1 = orch.start_session(state)
    print("\n--- TURN 1 (OPENING) ---")
    print("QUERY:", r1.retrieval_query)
    _print_chunks("RETRIEVED_CHUNKS:", r1.retrieved_chunks)
    print(json.dumps(r1.turn.model_dump(), ensure_ascii=False, indent=2))

    # Lượt 2: câu trả lời ngắn/thiếu chi tiết để quan sát adaptive retrieval cho CLARIFY/PROBE
    answer_turn1 = (
        "Đề tài hướng tới hỗ trợ sinh viên luyện tập bảo vệ khóa luận bằng AI đa tác nhân, "
        "nhưng em chưa trình bày chi tiết khoảng trống nghiên cứu so với hệ thống đơn tác nhân."
    )
    r2 = orch.respond_turn(r1.next_state, answer_turn1)
    print("\n--- TURN 2 (ADAPTIVE RESPOND) ---")
    print("CLASSIFICATION:", json.dumps(r2.classification.model_dump(), ensure_ascii=False))
    print("QUERY:", r2.retrieval_query)
    _print_chunks("RETRIEVED_CHUNKS:", r2.retrieved_chunks)
    print(json.dumps(r2.turn.model_dump(), ensure_ascii=False, indent=2))

    # Lượt 3: câu trả lời đầy đủ trọng tâm để quan sát chuyển chủ đề / AgentRole tiếp theo
    answer_turn2 = (
        "So với mô hình single-agent hoặc chatbot đơn lẻ dễ bị quá tải ngữ cảnh và thiên lệch góc nhìn, "
        "kiến trúc đa tác nhân phân tách rõ vai trò Nội dung, Phương pháp và Phản biện độc lập, "
        "đồng thời kết hợp hỏi đáp thích ứng và Human-in-the-Loop để kiểm chứng chất lượng lập luận."
    )
    r3 = orch.respond_turn(r2.next_state, answer_turn2)
    print("\n--- TURN 3 (ADAPTIVE RESPOND) ---")
    print("CLASSIFICATION:", json.dumps(r3.classification.model_dump(), ensure_ascii=False))
    print("QUERY:", r3.retrieval_query)
    _print_chunks("RETRIEVED_CHUNKS:", r3.retrieved_chunks)
    print(json.dumps(r3.turn.model_dump(), ensure_ascii=False, indent=2))

    print("\n--- TECHNICAL_LOGS ---")
    for rec in tlog.records:
        print(json.dumps(rec.model_dump(), ensure_ascii=False))

    assert len(tlog.records) <= MAX_API_ATTEMPTS, (
        f"Vượt quá giới hạn cứng {MAX_API_ATTEMPTS} SDK attempts: {len(tlog.records)}"
    )
    print(f"\nTOTAL_SDK_ATTEMPTS: {len(tlog.records)} (HARD_LIMIT={MAX_API_ATTEMPTS})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Live D2.1 RAG + Multi-Agent Smoke Test")
    parser.add_argument("--thesis-id", default=None, help="UUID luận văn đã ingest trong pgvector")
    parser.add_argument("--domain-json", required=True, help="Đường dẫn JSON DomainContext thực tế (bắt buộc)")
    args = parser.parse_args()
    run_live_d2_smoke(thesis_id=args.thesis_id, domain_json=args.domain_json)

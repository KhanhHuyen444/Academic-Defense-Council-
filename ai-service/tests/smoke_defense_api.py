"""
D2.3 — Live Defense API End-to-End Smoke Test
Kiểm thử HTTP thật với FastAPI (uvicorn), PostgreSQL/pgvector và Gemini thật:
1. Dùng luận văn đã ingest trong pgvector và DomainContext JSON thực tế (--domain-json).
2. Khởi chạy FastAPI HTTP server -> POST /defense/start (Condition C).
3. Kiểm tra từ chối request sai snapshot/ID trước khi gọi LLM (tech_logs rỗng).
4. POST /defense/respond với câu trả lời chưa đầy đủ -> lưu state_snapshot vào file scratch local.
5. Restart hoàn toàn tiến trình AI Service, đọc lại state_snapshot từ file -> POST /defense/respond với câu trả lời đầy đủ hơn.
6. Đối chiếu toàn bộ citations với pgvector, kiểm tra history/IDs, token usage, latency và tổng SDK attempts.
"""

from __future__ import annotations

import argparse
import json
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

AI_SERVICE_ROOT = Path(__file__).resolve().parents[1]
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

from app.adapters.llm_adapter import load_ai_service_env
from app.agents.data_loader import validate_domain_context_raw
from app.models.state import validate_non_nil_uuid
from app.rag.vector_store import _connect


def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_for_health(base_url: str, timeout_s: float = 45.0) -> Dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    last_err: Optional[Exception] = None
    with httpx.Client(timeout=5.0) as client:
        while time.monotonic() < deadline:
            try:
                resp = client.get(f"{base_url}/health")
                if resp.status_code == 200:
                    data = resp.json()
                    if data.get("status") == "ok":
                        return data
            except Exception as exc:
                last_err = exc
            time.sleep(0.4)
    raise RuntimeError(f"AI Service không sẵn sàng tại {base_url}/health: {last_err}")


def _start_server(port: int) -> subprocess.Popen[str]:
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
        ],
        cwd=str(AI_SERVICE_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    return proc


def _stop_server(proc: Optional[subprocess.Popen[str]]) -> None:
    if proc is None:
        return
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5.0)
    if proc.stdout is not None:
        proc.stdout.close()


def _count_chunks_in_pgvector(thesis_id: str) -> int:
    with _connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM document_chunks WHERE thesis_id = %s",
                (thesis_id,),
            )
            row = cur.fetchone()
            return int(row[0]) if row else 0


def _verify_citations_against_pgvector(
    thesis_id: str,
    evidence_chunks: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    if not evidence_chunks:
        raise AssertionError("evidence_chunks bị rỗng mặc dù luận văn đã ingest có chunks trong pgvector")

    verified: List[Dict[str, Any]] = []
    with _connect() as conn:
        with conn.cursor() as cur:
            for ev in evidence_chunks:
                chunk_id = validate_non_nil_uuid(ev["chunk_id"], "evidence.chunk_id")
                page_number = int(ev["page_number"])
                snippet = str(ev["snippet"])
                cur.execute(
                    """
                    SELECT chunk_id::text, page_number, content
                    FROM document_chunks
                    WHERE thesis_id = %s AND chunk_id = %s::uuid
                    """,
                    (thesis_id, chunk_id),
                )
                row = cur.fetchone()
                if not row:
                    raise AssertionError(
                        f"Citation chunk_id={chunk_id} không tồn tại trong pgvector cho thesis_id={thesis_id}"
                    )
                db_page = int(row[1])
                db_content = str(row[2])
                if db_page != page_number:
                    raise AssertionError(
                        f"Citation page_number={page_number} không khớp pgvector ({db_page}) cho chunk {chunk_id}"
                    )
                if _normalize_ws(snippet) not in _normalize_ws(db_content):
                    raise AssertionError(
                        f"Snippet trích dẫn không nằm trong content thực tế của pgvector chunk {chunk_id}"
                    )
                verified.append(
                    {
                        "chunk_id": chunk_id,
                        "page_number": db_page,
                        "snippet": snippet,
                        "db_verified": True,
                    }
                )
    return verified


def _check_invalid_requests_before_llm(
    client: httpx.Client,
    base_url: str,
    *,
    session_id: str,
    thesis_id: str,
    turn_id: str,
    valid_snapshot: Dict[str, Any],
) -> Dict[str, Any]:
    other_uuid = "99999999-9999-4999-8999-999999999999"

    # 1) Thiếu state_snapshot
    r_missing = client.post(
        f"{base_url}/defense/respond",
        json={
            "session_id": session_id,
            "thesis_id": thesis_id,
            "turn_id": turn_id,
            "student_answer": "Kiểm tra thiếu snapshot.",
            "input_mode": "CHAT",
        },
    )
    assert r_missing.status_code == 400, r_missing.text
    b_missing = r_missing.json()
    assert b_missing["error"]["code"] == "INVALID_STATE_SNAPSHOT", b_missing
    assert b_missing["tech_logs"] == [], b_missing

    # 2) Sai session_id so với snapshot
    r_bad_sess = client.post(
        f"{base_url}/defense/respond",
        json={
            "session_id": other_uuid,
            "thesis_id": thesis_id,
            "turn_id": turn_id,
            "student_answer": "Kiểm tra sai session_id.",
            "input_mode": "CHAT",
            "state_snapshot": valid_snapshot,
        },
    )
    assert r_bad_sess.status_code == 400, r_bad_sess.text
    b_sess = r_bad_sess.json()
    assert b_sess["error"]["code"] == "STATE_ID_MISMATCH", b_sess
    assert b_sess["tech_logs"] == [], b_sess

    # 3) Sai turn_id so với pending turn
    r_bad_turn = client.post(
        f"{base_url}/defense/respond",
        json={
            "session_id": session_id,
            "thesis_id": thesis_id,
            "turn_id": other_uuid,
            "student_answer": "Kiểm tra sai turn_id.",
            "input_mode": "CHAT",
            "state_snapshot": valid_snapshot,
        },
    )
    assert r_bad_turn.status_code == 409, r_bad_turn.text
    b_turn = r_bad_turn.json()
    assert b_turn["error"]["code"] == "TURN_CONFLICT", b_turn
    assert b_turn["tech_logs"] == [], b_turn

    return {
        "missing_snapshot": {"status": r_missing.status_code, "code": b_missing["error"]["code"], "tech_logs": len(b_missing["tech_logs"])},
        "wrong_session_id": {"status": r_bad_sess.status_code, "code": b_sess["error"]["code"], "tech_logs": len(b_sess["tech_logs"])},
        "wrong_turn_id": {"status": r_bad_turn.status_code, "code": b_turn["error"]["code"], "tech_logs": len(b_turn["tech_logs"])},
    }


def run_smoke_defense_api(
    *,
    domain_json: str,
    thesis_id: Optional[str] = None,
    session_id: Optional[str] = None,
    snapshot_out: Optional[str] = None,
) -> Dict[str, Any]:
    load_ai_service_env()

    domain_path = Path(domain_json)
    if not domain_path.is_file():
        raise FileNotFoundError(f"Không tìm thấy DomainContext JSON: {domain_path}")

    raw_domain = json.loads(domain_path.read_text(encoding="utf-8"))
    domain_context = validate_domain_context_raw(raw_domain)

    resolved_thesis_id = domain_context.thesis_id.lower()
    if thesis_id is not None:
        cli_thesis_id = validate_non_nil_uuid(thesis_id, "thesis_id")
        if cli_thesis_id != resolved_thesis_id:
            raise ValueError(
                f"thesis_id ({cli_thesis_id}) không khớp DomainContext.thesis_id ({resolved_thesis_id})"
            )

    chunk_count = _count_chunks_in_pgvector(resolved_thesis_id)
    if chunk_count <= 0:
        raise RuntimeError(
            f"thesis_id={resolved_thesis_id} chưa có chunks trong pgvector. Không tự fallback mock."
        )

    active_session_id = validate_non_nil_uuid(
        session_id or f"eeee{int(time.time()) % 10000:04d}-1111-4111-8111-111111111111",
        "session_id",
    )
    snapshot_file = Path(snapshot_out) if snapshot_out else (Path(tempfile.gettempdir()) / "smoke_d23_snapshot.json")
    snapshot_file.parent.mkdir(parents=True, exist_ok=True)

    all_tech_logs: List[Dict[str, Any]] = []
    proc1: Optional[subprocess.Popen[str]] = None
    proc2: Optional[subprocess.Popen[str]] = None

    try:
        # === SERVER INSTANCE #1 ===
        port1 = _pick_free_port()
        base_url1 = f"http://127.0.0.1:{port1}"
        proc1 = _start_server(port1)
        health1 = _wait_for_health(base_url1)

        with httpx.Client(timeout=120.0) as client1:
            # 1) POST /defense/start (Condition C) -> Request Gemini #1
            r_start = client1.post(
                f"{base_url1}/defense/start",
                json={
                    "session_id": active_session_id,
                    "thesis_id": resolved_thesis_id,
                    "condition": "C",
                    "max_followups_per_topic": 3,
                    "domain_context": domain_context.model_dump(),
                },
            )
            if r_start.status_code != 200:
                raise RuntimeError(f"POST /defense/start thất bại ({r_start.status_code}): {r_start.text}")
            d_start = r_start.json()

            assert d_start["session_id"] == active_session_id
            assert d_start["turn_index"] == 1
            assert d_start["agent_role"] == "RESEARCH_AGENT"
            assert d_start["strategy"] == "OPENING"
            assert d_start["state_snapshot"]["schema_version"] == 1
            assert d_start["state_snapshot"]["current_turn_id"] == d_start["turn_id"]
            assert d_start["state_snapshot"]["state"]["thesis_id"] == resolved_thesis_id
            start_verified_citations = _verify_citations_against_pgvector(
                resolved_thesis_id,
                d_start["evidence_chunks"],
            )
            all_tech_logs.extend(d_start["tech_logs"])

            # Kiểm tra các request sai snapshot/ID bị từ chối trước khi gọi LLM (0 Gemini calls)
            invalid_checks = _check_invalid_requests_before_llm(
                client1,
                base_url1,
                session_id=active_session_id,
                thesis_id=resolved_thesis_id,
                turn_id=d_start["turn_id"],
                valid_snapshot=d_start["state_snapshot"],
            )

            # 2) POST /defense/respond #1 (câu trả lời chưa đầy đủ, bám sát câu hỏi thực tế lượt 1)
            incomplete_answer = (
                "Đề tài nhằm hỗ trợ sinh viên chuẩn bị bảo vệ khóa luận tốt nghiệp bằng mô hình AI đa tác nhân, "
                "tuy nhiên ở phần này em chưa nêu cụ thể tiêu chí đánh giá hay sự khác biệt về tài nguyên suy luận so với Single-Agent."
            )
            r_resp1 = client1.post(
                f"{base_url1}/defense/respond",
                json={
                    "session_id": active_session_id,
                    "thesis_id": resolved_thesis_id,
                    "turn_id": d_start["turn_id"],
                    "student_answer": incomplete_answer,
                    "input_mode": "CHAT",
                    "state_snapshot": d_start["state_snapshot"],
                },
            )
            if r_resp1.status_code != 200:
                raise RuntimeError(f"POST /defense/respond #1 thất bại ({r_resp1.status_code}): {r_resp1.text}")
            d_resp1 = r_resp1.json()

            assert d_resp1["session_id"] == active_session_id
            assert d_resp1["turn_index"] == 2
            assert d_resp1["should_end_session"] is False
            assert d_resp1["next_turn_id"] != d_start["turn_id"]
            assert d_resp1["state_snapshot"]["current_turn_id"] == d_resp1["next_turn_id"]
            resp1_verified_citations = _verify_citations_against_pgvector(
                resolved_thesis_id,
                d_resp1["evidence_chunks"],
            )
            all_tech_logs.extend(d_resp1["tech_logs"])

            # Lưu state_snapshot sau lượt 2 vào file scratch local
            snapshot_file.write_text(
                json.dumps(d_resp1["state_snapshot"], ensure_ascii=False, indent=2),
                encoding="utf-8",
            )

        # === RESTART AI SERVICE ===
        _stop_server(proc1)
        proc1 = None

        port2 = _pick_free_port()
        base_url2 = f"http://127.0.0.1:{port2}"
        proc2 = _start_server(port2)
        health2 = _wait_for_health(base_url2)

        # Đọc lại state_snapshot từ file scratch (sau khi tiến trình server cũ đã bị tắt hoàn toàn)
        reloaded_snapshot = json.loads(snapshot_file.read_text(encoding="utf-8"))

        with httpx.Client(timeout=120.0) as client2:
            # 3) POST /defense/respond #2 trên server mới với câu trả lời đầy đủ hơn
            richer_answer = (
                "Khoảng trống nghiên cứu chính (RG1) mà đề tài giải quyết là thực nghiệm so sánh trực tiếp "
                "kiến trúc Multi-Agent phân vai chuyên môn (Nội dung, Phương pháp, Phản biện) với Single-Agent "
                "trong cùng điều kiện hỏi đáp thích ứng trên hai khía cạnh: chất lượng câu hỏi phản biện theo rubric "
                "và chi phí tài nguyên suy luận (token usage, latency trên mỗi phiên/lượt), đồng thời dùng thiết kế đo lặp A/B/C có kiểm soát."
            )
            r_resp2 = client2.post(
                f"{base_url2}/defense/respond",
                json={
                    "session_id": active_session_id,
                    "thesis_id": resolved_thesis_id,
                    "turn_id": reloaded_snapshot["current_turn_id"],
                    "student_answer": richer_answer,
                    "input_mode": "CHAT",
                    "state_snapshot": reloaded_snapshot,
                },
            )
            if r_resp2.status_code != 200:
                raise RuntimeError(f"POST /defense/respond #2 thất bại ({r_resp2.status_code}): {r_resp2.text}")
            d_resp2 = r_resp2.json()

            assert d_resp2["session_id"] == active_session_id
            assert d_resp2["turn_index"] == 3
            assert d_resp2["should_end_session"] is False
            restored_state = d_resp2["state_snapshot"]["state"]
            history = restored_state["history"]
            assert len(history) == 3
            assert [t["turn_index"] for t in history] == [1, 2, 3]
            assert [t["turn_id"] for t in history] == [
                d_start["turn_id"],
                d_resp1["next_turn_id"],
                d_resp2["next_turn_id"],
            ]
            assert history[0]["student_answer"] == incomplete_answer
            assert history[1]["student_answer"] == richer_answer
            assert history[2]["student_answer"] is None
            assert restored_state["thesis_id"] == resolved_thesis_id
            assert restored_state["session_id"] == active_session_id
            resp2_verified_citations = _verify_citations_against_pgvector(
                resolved_thesis_id,
                d_resp2["evidence_chunks"],
            )
            all_tech_logs.extend(d_resp2["tech_logs"])

        summary = {
            "thesis_id": resolved_thesis_id,
            "pgvector_chunk_count": chunk_count,
            "session_id": active_session_id,
            "server1_port": port1,
            "server2_port_after_restart": port2,
            "server1_pid_restarted": True,
            "health1": health1,
            "health2": health2,
            "snapshot_scratch_path": str(snapshot_file),
            "invalid_request_checks_before_llm": invalid_checks,
            "turns": [
                {
                    "turn_index": d_start["turn_index"],
                    "turn_id": d_start["turn_id"],
                    "agent_role": d_start["agent_role"],
                    "strategy": d_start["strategy"],
                    "question": d_start["raw_ai_question"],
                    "verified_citations": start_verified_citations,
                    "tech_log": d_start["tech_log"],
                    "tech_logs": d_start["tech_logs"],
                },
                {
                    "turn_index": d_resp1["turn_index"],
                    "turn_id": d_resp1["next_turn_id"],
                    "answer_assessment": d_resp1["answer_assessment"],
                    "agent_role": d_resp1["agent_role"],
                    "strategy": d_resp1["strategy"],
                    "question": d_resp1["raw_ai_question"],
                    "verified_citations": resp1_verified_citations,
                    "tech_log": d_resp1["tech_log"],
                    "tech_logs": d_resp1["tech_logs"],
                },
                {
                    "turn_index": d_resp2["turn_index"],
                    "turn_id": d_resp2["next_turn_id"],
                    "answer_assessment": d_resp2["answer_assessment"],
                    "agent_role": d_resp2["agent_role"],
                    "strategy": d_resp2["strategy"],
                    "question": d_resp2["raw_ai_question"],
                    "verified_citations": resp2_verified_citations,
                    "tech_log": d_resp2["tech_log"],
                    "tech_logs": d_resp2["tech_logs"],
                },
            ],
            "total_valid_http_requests": 3,
            "total_sdk_attempts_observed": len(all_tech_logs),
            "all_history_turn_ids": [t["turn_id"] for t in d_resp2["state_snapshot"]["state"]["history"]],
            "asked_topics": d_resp2["state_snapshot"]["state"]["asked_topics"],
            "covered_topics": d_resp2["state_snapshot"]["state"]["covered_topics"],
            "resolved_topics": d_resp2["state_snapshot"]["state"]["resolved_topics"],
            "unresolved_issues": d_resp2["state_snapshot"]["state"]["unresolved_issues"],
        }
        return summary
    finally:
        _stop_server(proc1)
        _stop_server(proc2)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="D2.3 Live Defense API End-to-End Smoke Test")
    parser.add_argument("--domain-json", required=True, help="Đường dẫn tới DomainContext JSON thực tế")
    parser.add_argument("--thesis-id", default=None, help="UUID luận văn (tùy chọn để đối chiếu thêm)")
    parser.add_argument("--session-id", default=None, help="UUID phiên phản biện (tùy chọn)")
    parser.add_argument("--snapshot-out", default=None, help="Đường dẫn file scratch lưu state_snapshot")
    args = parser.parse_args()

    result = run_smoke_defense_api(
        domain_json=args.domain_json,
        thesis_id=args.thesis_id,
        session_id=args.session_id,
        snapshot_out=args.snapshot_out,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))

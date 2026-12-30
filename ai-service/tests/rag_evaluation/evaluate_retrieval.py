"""Kiểm tra benchmark và đánh giá chất lượng retrieval RAG."""

from __future__ import annotations

import argparse
import json
import sys
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath
from uuid import UUID

ROLES = ("RESEARCH_AGENT", "METHOD_AGENT", "CRITICAL_REVIEWER")
STATUSES = ("pending", "verified")
DEFAULT_BENCHMARK = Path(__file__).resolve().with_name("retrieval_benchmark.json")
REPOSITORY_ROOT = Path(__file__).resolve().parents[3]


class BenchmarkError(ValueError):
    """Lỗi đọc benchmark."""


@dataclass
class ValidationResult:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    readiness_gaps: list[str] = field(default_factory=list)
    documents: int = 0
    queries: int = 0
    by_role: Counter = field(default_factory=Counter)
    by_thesis: Counter = field(default_factory=Counter)
    by_status: Counter = field(default_factory=Counter)

    @property
    def valid(self) -> bool:
        return not self.errors

    @property
    def ready(self) -> bool:
        return self.valid and not self.readiness_gaps


def load_benchmark(path: Path) -> object:
    """Đọc JSON UTF-8 và chuyển lỗi đọc thành thông báo dễ hiểu."""
    try:
        with path.open(encoding="utf-8") as stream:
            return json.load(stream)
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise BenchmarkError(f"Không đọc được JSON benchmark: {exc}") from exc


def _uuid(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = UUID(value)
    except ValueError:
        return None
    # Yêu cầu dạng chuỗi UUID có dấu gạch nối như API Contract.
    return str(parsed) if parsed.int and str(parsed) == value.lower() else None


def _text(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _positive_int(value: object) -> bool:
    return type(value) is int and value > 0


def validate_benchmark(data: object) -> ValidationResult:
    """Kiểm tra cấu trúc và điều kiện phân bổ, không xác minh PDF hay DB."""
    result = ValidationResult()
    if not isinstance(data, dict):
        result.errors.append("Benchmark phải là JSON object.")
        return result
    if type(data.get("benchmark_version")) is not int or data["benchmark_version"] != 1:
        result.errors.append("benchmark_version phải bằng 1.")
    documents = data.get("documents")
    queries = data.get("queries")
    if not isinstance(documents, list) or not isinstance(queries, list):
        result.errors.append("documents và queries phải là danh sách.")
        return result

    result.documents = len(documents)
    result.queries = len(queries)
    pages_by_thesis: dict[str, int | None] = {}
    references: set[str] = set()
    for i, document in enumerate(documents):
        label = f"documents[{i}]"
        if not isinstance(document, dict):
            result.errors.append(f"{label}: phải là object.")
            continue
        thesis = _uuid(document.get("thesis_id"))
        if not thesis:
            result.errors.append(f"{label}: thesis_id phải là UUID hợp lệ khác nil.")
        elif thesis in pages_by_thesis:
            result.errors.append(f"{label}: thesis_id trùng.")
        reference = document.get("document_reference")
        if not _text(reference):
            result.errors.append(f"{label}: thiếu document_reference.")
        elif PurePosixPath(reference).is_absolute() or PureWindowsPath(reference).drive or PureWindowsPath(reference).root:
            result.errors.append(f"{label}: document_reference phải là đường dẫn tương đối.")
        elif reference.strip().casefold() in references:
            result.errors.append(f"{label}: document_reference trùng.")
        else:
            references.add(reference.strip().casefold())
        total = document.get("total_pages")
        if total is not None and not _positive_int(total):
            result.errors.append(f"{label}: total_pages phải là số nguyên dương hoặc null.")
            total = None
        if thesis:
            pages_by_thesis.setdefault(thesis, total)

    seen_queries: set[tuple[str | None, str]] = set()
    seen_ids: set[str] = set()
    verified_roles: dict[str, Counter] = {}
    required = {"thesis_id", "role", "query", "expected_pages", "expected_evidence", "verification_status"}
    for i, item in enumerate(queries):
        label = f"queries[{i}]"
        if not isinstance(item, dict):
            result.errors.append(f"{label}: phải là object.")
            continue
        missing = sorted(required - item.keys())
        if missing:
            result.errors.append(f"{label}: thiếu trường {', '.join(missing)}.")
        status = item.get("verification_status")
        if status not in STATUSES:
            result.errors.append(f"{label}: verification_status không hợp lệ.")
        else:
            result.by_status[status] += 1
        raw_thesis = item.get("thesis_id")
        thesis = _uuid(raw_thesis)
        if raw_thesis is not None and not thesis:
            result.errors.append(f"{label}: thesis_id không đúng UUID.")
        if status == "verified" and not thesis:
            result.errors.append(f"{label}: verified cần thesis_id.")
        if thesis:
            result.by_thesis[thesis] += 1
            if thesis not in pages_by_thesis:
                result.errors.append(f"{label}: thesis_id chưa có trong documents.")
        role = item.get("role")
        if role not in ROLES:
            result.errors.append(f"{label}: role không hợp lệ.")
        else:
            result.by_role[role] += 1
            if status == "verified" and thesis:
                verified_roles.setdefault(thesis, Counter())[role] += 1
        query = item.get("query")
        if not _text(query):
            result.errors.append(f"{label}: query phải là chuỗi có nội dung.")
        else:
            key = (thesis, " ".join(query.split()).casefold())
            if key in seen_queries:
                result.errors.append(f"{label}: query trùng trong cùng thesis_id.")
            seen_queries.add(key)
        if "query_id" in item:
            query_id = item["query_id"]
            if not _text(query_id):
                result.errors.append(f"{label}: query_id phải là chuỗi có nội dung.")
            elif query_id.strip() in seen_ids:
                result.errors.append(f"{label}: query_id trùng.")
            else:
                seen_ids.add(query_id.strip())
        if status == "verified" and not _text(item.get("verification_notes")):
            result.errors.append(f"{label}: verified cần verification_notes về đối chiếu thủ công.")

        pages = item.get("expected_pages")
        valid_pages: set[int] = set()
        if not isinstance(pages, list):
            result.errors.append(f"{label}: expected_pages phải là danh sách.")
        else:
            if status == "verified" and not pages:
                result.errors.append(f"{label}: verified cần expected_pages.")
            for page in pages:
                if not _positive_int(page):
                    result.errors.append(f"{label}: trang phải là số nguyên dương.")
                    continue
                if page in valid_pages:
                    result.errors.append(f"{label}: trang {page} bị trùng.")
                valid_pages.add(page)
                total = pages_by_thesis.get(thesis) if thesis else None
                if total is not None and page > total:
                    result.errors.append(f"{label}: trang {page} vượt total_pages.")

        evidence = item.get("expected_evidence")
        if not isinstance(evidence, list):
            result.errors.append(f"{label}: expected_evidence phải là danh sách.")
        else:
            if status == "verified" and not evidence:
                result.errors.append(f"{label}: verified cần expected_evidence.")
            for entry in evidence:
                if not isinstance(entry, dict) or not _positive_int(entry.get("page_number")) or not _text(entry.get("description")):
                    result.errors.append(f"{label}: mỗi bằng chứng cần page_number và description.")
                elif entry["page_number"] not in valid_pages:
                    result.errors.append(f"{label}: trang bằng chứng không thuộc expected_pages.")

    if not 3 <= len(pages_by_thesis) <= 5:
        result.readiness_gaps.append("Cần 3–5 tài liệu có thesis_id.")
    if result.by_status["pending"]:
        result.readiness_gaps.append("Còn query pending, không được tính metric.")
    for thesis in pages_by_thesis:
        counts = [verified_roles.get(thesis, Counter())[role] for role in ROLES]
        if min(counts) < 3 or len(set(counts)) != 1:
            result.readiness_gaps.append(f"{thesis}: cần ít nhất 3 query verified mỗi role và chia đều.")
    if result.queries == 0:
        result.readiness_gaps.append("Chưa có query.")
    if result.readiness_gaps:
        result.warnings.append("Benchmark chưa đủ điều kiện đánh giá chính thức.")
    result.warnings.append("Cần xác nhận thủ công PDF, quyền sử dụng và bằng chứng; validation không kiểm tra DB.")
    return result


def _value(item: object, name: str) -> object:
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)


def read_chunk_sources(chunk_ids: list[str]) -> dict[str, dict]:
    """Đọc nguồn độc lập theo chunk_id trong transaction chỉ đọc."""
    if not chunk_ids:
        return {}
    import psycopg
    from app.rag.vector_store import get_database_url

    with psycopg.connect(get_database_url(), connect_timeout=3) as conn:
        conn.read_only = True
        with conn.cursor() as cursor:
            cursor.execute(
                """SELECT chunk_id::text, thesis_id::text, page_number, content
                   FROM document_chunks WHERE chunk_id = ANY(%s::uuid[])""",
                (chunk_ids,),
            )
            return {
                chunk_id.lower(): {"thesis_id": thesis_id, "page_number": page, "content": content}
                for chunk_id, thesis_id, page, content in cursor.fetchall()
            }


def _normalized_text(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).split())


def compare_pdf_page(content: str, page_number: int, pdf_path: Path) -> str:
    """Đối chiếu văn bản trích xuất. Không khớp cần được kiểm tra thủ công."""
    if not _text(content) or not _positive_int(page_number):
        return "unverified"
    try:
        from pypdf import PdfReader

        reader = PdfReader(pdf_path)
        if reader.is_encrypted or page_number > len(reader.pages):
            return "unverified"
        page_text = _normalized_text(reader.pages[page_number - 1].extract_text() or "")
        if not page_text:
            return "unverified"
        return "match" if _normalized_text(content) in page_text else "review"
    except Exception:
        return "unverified"


def score_query(thesis_id: str, expected_pages: list[int], chunks: list,
                sources: dict[str, dict]) -> dict:
    """Tính điểm theo thứ hạng gốc; nguồn thiếu hoặc dữ liệu lệch không được chấm."""
    expected = set(expected_pages)
    if not _uuid(thesis_id) or not expected or not all(_positive_int(p) for p in expected_pages):
        raise ValueError("Cần thesis_id và expected_pages hợp lệ.")
    found = set()
    first_rank = None
    checks = []
    incomplete = False
    for rank, chunk in enumerate(chunks[:4], 1):
        chunk_id = _uuid(_value(chunk, "chunk_id"))
        page = _value(chunk, "page_number")
        content = _value(chunk, "content")
        source = sources.get(chunk_id) if chunk_id else None
        check = {
            "rank": rank, "chunk_id": chunk_id, "page_number": page,
            "thesis_match": None, "page_match": None, "content_match": None,
            "pdf_status": "unverified", "evidence_status": "manual_review",
        }
        if source:
            owner = _uuid(source.get("thesis_id"))
            check["thesis_match"] = owner == _uuid(thesis_id) if owner else None
            check["page_match"] = type(page) is int and page > 0 and page == source.get("page_number")
            check["content_match"] = _text(content) and content == source.get("content")
        if (not source or check["thesis_match"] is None
                or not check["page_match"] or not check["content_match"]):
            incomplete = True
        elif check["thesis_match"] and page in expected:
            found.add(page)
            if first_rank is None:
                first_rank = rank
        checks.append(check)
    isolation = (
        "mismatch" if any(c["thesis_match"] is False for c in checks)
        else "verified" if checks and all(c["thesis_match"] is True for c in checks)
        else "unverified"
    )
    if incomplete:
        return {"status": "unverified", "hit": None, "recall": None, "rr": None,
                "thesis_isolation": isolation, "checks": checks}
    return {
        "status": "evaluated", "hit": int(bool(found)),
        "recall": len(found) / len(expected),
        "rr": 1 / first_rank if first_rank else 0.0,
        "thesis_isolation": isolation, "checks": checks,
    }


def summarize(rows: list[dict]) -> dict:
    """Lỗi kỹ thuật, pending và nguồn chưa xác minh không đi vào mẫu số."""
    scored = [row for row in rows if row["status"] == "evaluated"]
    counts = Counter(row["status"] for row in rows)
    return {
        "evaluated": len(scored), "pending": counts["pending"],
        "technical_errors": counts["technical_error"], "unverified": counts["unverified"],
        "hit_at_4": sum(row["hit"] for row in scored) / len(scored) if scored else None,
        "recall_at_4": sum(row["recall"] for row in scored) / len(scored) if scored else None,
        "mrr_at_4": sum(row["rr"] for row in scored) / len(scored) if scored else None,
    }


def evaluate_benchmark(data: object) -> dict:
    """Chạy retrieval thật khi được gọi tường minh. Không ghi file."""
    validation = validate_benchmark(data)
    if not validation.valid:
        raise BenchmarkError("Benchmark không hợp lệ: " + "; ".join(validation.errors))
    documents = {_uuid(doc["thesis_id"]): doc for doc in data["documents"]}
    rows = []
    for index, query in enumerate(data["queries"]):
        row = {"query_id": query.get("query_id", index), "role": query["role"],
               "thesis_id": query["thesis_id"]}
        if query["verification_status"] == "pending":
            rows.append({**row, "status": "pending"})
            continue
        stage = "retrieval"
        try:
            # Chỉ nhập mã production khi thực sự có query verified cần đánh giá.
            from app.rag.pipeline import retrieve_chunks

            response = retrieve_chunks(thesis_id=query["thesis_id"], query=query["query"], top_k=4)
            if _uuid(response.thesis_id) != _uuid(query["thesis_id"]):
                rows.append({**row, "status": "unverified", "reason": "response_thesis_mismatch"})
                continue
            chunks = response.chunks[:4]
            stage = "chunk_source"
            ids = [_uuid(_value(chunk, "chunk_id")) for chunk in chunks]
            sources = read_chunk_sources([chunk_id for chunk_id in ids if chunk_id])
            scored = score_query(query["thesis_id"], query["expected_pages"], chunks, sources)
            reference = documents[_uuid(query["thesis_id"])]["document_reference"]
            pdf_path = REPOSITORY_ROOT / reference
            for chunk, check in zip(chunks, scored["checks"]):
                if check["thesis_match"] and check["page_match"] and check["content_match"]:
                    check["pdf_status"] = compare_pdf_page(
                        _value(chunk, "content"), _value(chunk, "page_number"), pdf_path
                    )
            rows.append({**row, **scored})
        except Exception as exc:
            rows.append({**row, "status": "technical_error", "stage": stage,
                         "error_type": type(exc).__name__})
    return {"overall": summarize(rows),
            "by_role": {role: summarize([row for row in rows if row["role"] == role]) for role in ROLES},
            "queries": rows}


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--validate-only", action="store_true", help="Chỉ kiểm tra benchmark")
    mode.add_argument("--evaluate", action="store_true", help="Đánh giá bằng retrieval và PostgreSQL thật")
    parser.add_argument("--benchmark", type=Path, default=DEFAULT_BENCHMARK, help="Đường dẫn JSON benchmark")
    args = parser.parse_args()
    try:
        data = load_benchmark(args.benchmark)
        result = validate_benchmark(data)
    except BenchmarkError as exc:
        print(f"ERROR: {exc}")
        print("INVALID\nNOT READY")
        return 1
    if args.evaluate:
        if not result.valid or not result.by_status["verified"]:
            print("Không có benchmark hợp lệ với query verified để đánh giá.")
            return 1
        # Khi chạy trực tiếp từ đường dẫn script, thêm gốc ai-service cho import production.
        sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
        print(json.dumps(evaluate_benchmark(data), ensure_ascii=False, indent=2))
        return 0
    print(f"Tài liệu: {result.documents}")
    print(f"Query: {result.queries}")
    print(f"Verified: {result.by_status['verified']}")
    print(f"Pending: {result.by_status['pending']}")
    for role in ROLES:
        print(f"{role}: {result.by_role[role]}")
    for thesis, count in sorted(result.by_thesis.items()):
        print(f"thesis_id {thesis}: {count}")
    for error in result.errors:
        print(f"ERROR: {error}")
    for warning in result.warnings:
        print(f"WARNING: {warning}")
    for gap in result.readiness_gaps:
        print(f"INFO: {gap}")
    print("VALID" if result.valid else "INVALID")
    print("READY" if result.ready else "NOT READY")
    return 0 if result.valid else 1


if __name__ == "__main__":
    raise SystemExit(main())

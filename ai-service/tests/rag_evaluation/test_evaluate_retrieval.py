"""Kiểm thử cấu trúc bằng dữ liệu tổng hợp trong bộ nhớ."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import UUID

from evaluate_retrieval import (
    BenchmarkError, ROLES, load_benchmark, score_query, summarize, validate_benchmark,
)


def document(number=1):
    return {
        "thesis_id": str(UUID(int=number)),
        "document_reference": f"test_{number}.pdf",
        "total_pages": 10,
    }


def query(number=1, **changes):
    item = {
        "thesis_id": str(UUID(int=number)),
        "role": ROLES[0],
        "query": "Câu kiểm thử cấu trúc",
        "expected_pages": [2],
        "expected_evidence": [{"page_number": 2, "description": "Bằng chứng kiểm thử"}],
        "verification_status": "verified",
        "verification_notes": "Đã đối chiếu trong fixture kiểm thử.",
    }
    item.update(changes)
    return item


def benchmark(queries=None, documents=None):
    return {
        "benchmark_version": 1,
        "documents": [document()] if documents is None else documents,
        "queries": [query()] if queries is None else queries,
    }


class BenchmarkTests(unittest.TestCase):
    def test_json_read(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "benchmark.json"
            path.write_text(json.dumps(benchmark(), ensure_ascii=False), encoding="utf-8")
            self.assertTrue(validate_benchmark(load_benchmark(path)).valid)
            path.write_text("{", encoding="utf-8")
            with self.assertRaises(BenchmarkError):
                load_benchmark(path)
            with self.assertRaises(BenchmarkError):
                load_benchmark(path.with_name("missing.json"))

    def test_empty_is_valid_not_ready(self):
        result = validate_benchmark(benchmark([], []))
        self.assertTrue(result.valid)
        self.assertFalse(result.ready)
        self.assertEqual(result.queries, 0)

    def test_structure_and_required_fields(self):
        for data in (None, [], {}, {"benchmark_version": 1, "documents": [], "queries": None}):
            with self.subTest(data=data):
                self.assertFalse(validate_benchmark(data).valid)
        for key in ("thesis_id", "role", "query", "expected_pages", "expected_evidence", "verification_status"):
            item = query()
            del item[key]
            with self.subTest(key=key):
                self.assertFalse(validate_benchmark(benchmark([item])).valid)

    def test_invalid_uuid(self):
        for value in ("invalid", "", 12, str(UUID(int=0))):
            with self.subTest(value=value):
                self.assertFalse(validate_benchmark(benchmark([query(thesis_id=value)])).valid)

    def test_pending_null_uuid(self):
        item = query(thesis_id=None, verification_status="pending",
                     expected_pages=[], expected_evidence=[])
        result = validate_benchmark(benchmark([item], []))
        self.assertTrue(result.valid)
        self.assertFalse(result.ready)
        self.assertEqual(result.by_status["pending"], 1)

    def test_verified_null_uuid(self):
        self.assertFalse(validate_benchmark(benchmark([query(thesis_id=None)])).valid)

    def test_invalid_role(self):
        self.assertFalse(validate_benchmark(benchmark([query(role="OTHER")])).valid)

    def test_empty_query(self):
        for value in ("", "  ", None):
            with self.subTest(value=value):
                self.assertFalse(validate_benchmark(benchmark([query(query=value)])).valid)

    def test_duplicate_query_same_thesis(self):
        items = [query(query="Câu kiểm thử"), query(query="  CÂU   KIỂM THỬ ", role=ROLES[1])]
        self.assertFalse(validate_benchmark(benchmark(items)).valid)
        items[1]["thesis_id"] = str(UUID(int=2))
        self.assertTrue(validate_benchmark(benchmark(items, [document(), document(2)])).valid)

    def test_empty_pages_pending_and_verified(self):
        pending = query(verification_status="pending", expected_pages=[], expected_evidence=[])
        self.assertTrue(validate_benchmark(benchmark([pending])).valid)
        self.assertFalse(validate_benchmark(benchmark([query(expected_pages=[])])).valid)

    def test_invalid_pages(self):
        for value in (0, -1, 1.0, "1", True, False, 11):
            with self.subTest(value=value):
                self.assertFalse(validate_benchmark(benchmark([query(expected_pages=[value])])).valid)
        self.assertFalse(validate_benchmark(benchmark([query(expected_pages=[2, 2])])).valid)
        self.assertFalse(validate_benchmark(benchmark([query(expected_pages=None)])).valid)

    def test_evidence_required_and_consistent(self):
        for evidence in ([], None, [{"page_number": 3, "description": "Khác"}],
                         [{"page_number": 2, "description": " "}]):
            with self.subTest(evidence=evidence):
                self.assertFalse(validate_benchmark(benchmark([query(expected_evidence=evidence)])).valid)

    def test_status_and_manual_notes(self):
        self.assertFalse(validate_benchmark(benchmark([query(verification_status="unknown")])).valid)
        self.assertFalse(validate_benchmark(benchmark([query(verification_notes="")])).valid)

    def test_duplicate_query_id(self):
        items = [query(query_id="a"), query(query="Câu khác", query_id="a")]
        self.assertFalse(validate_benchmark(benchmark(items)).valid)

    def test_document_metadata(self):
        for docs in ([document(), document()], [dict(document(), total_pages=True)],
                     [dict(document(), document_reference="C:/test.pdf")]):
            with self.subTest(docs=docs):
                self.assertFalse(validate_benchmark(benchmark([], docs)).valid)
        self.assertFalse(validate_benchmark(benchmark([query()], [])).valid)

    def test_readiness_and_role_balance(self):
        docs = [document(i) for i in range(1, 4)]
        items = [query(i, role=role, query=f"Kiểm thử {role} {n}")
                 for i in range(1, 4) for role in ROLES for n in range(3)]
        result = validate_benchmark(benchmark(items, docs))
        self.assertTrue(result.valid)
        self.assertTrue(result.ready)
        self.assertEqual(result.by_status["verified"], 27)
        self.assertEqual(result.by_role[ROLES[0]], 9)
        self.assertEqual(result.by_thesis[str(UUID(int=1))], 9)
        self.assertFalse(validate_benchmark(benchmark(items[:18], docs[:2])).ready)
        self.assertFalse(validate_benchmark(benchmark(items[:-1], docs)).ready)
        items[-1]["verification_status"] = "pending"
        self.assertFalse(validate_benchmark(benchmark(items, docs)).ready)

    def test_cli_empty_benchmark(self):
        script = Path(__file__).with_name("evaluate_retrieval.py")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "empty_benchmark.json"
            path.write_text(json.dumps(benchmark([], [])), encoding="utf-8")
            result = subprocess.run(
                [sys.executable, "-B", str(script), "--validate-only", "--benchmark", str(path)],
                capture_output=True, text=True, encoding="utf-8", check=False,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("VALID", result.stdout)
        self.assertIn("NOT READY", result.stdout)

    def test_cli_missing_benchmark(self):
        script = Path(__file__).with_name("evaluate_retrieval.py")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "missing.json"
            result = subprocess.run(
                [sys.executable, "-B", str(script), "--validate-only", "--benchmark", str(path)],
                capture_output=True, text=True, encoding="utf-8", check=False,
            )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ERROR", result.stdout)
        self.assertIn("INVALID", result.stdout)


class MetricTests(unittest.TestCase):
    thesis = str(UUID(int=1))
    other_thesis = str(UUID(int=2))

    def chunk(self, number, page, owner=None):
        chunk_id = str(UUID(int=number + 10))
        chunk = {"chunk_id": chunk_id, "page_number": page, "content": f"Text {number}"}
        source = {**chunk, "thesis_id": owner or self.thesis}
        return chunk, {chunk_id: source}

    def test_rank_and_unique_pages(self):
        chunks, sources = [], {}
        for number, page in enumerate((9, 2, 2, 4, 5), 1):
            chunk, source = self.chunk(number, page)
            chunks.append(chunk)
            sources.update(source)
        result = score_query(self.thesis, [2, 4, 5], chunks, sources)
        self.assertEqual(result["hit"], 1)
        self.assertAlmostEqual(result["recall"], 2 / 3)
        self.assertEqual(result["rr"], 0.5)
        self.assertEqual(len(result["checks"]), 4)

    def test_foreign_thesis_keeps_original_rank(self):
        foreign, foreign_source = self.chunk(1, 2, self.other_thesis)
        local, local_source = self.chunk(2, 2)
        result = score_query(self.thesis, [2], [foreign, local], {**foreign_source, **local_source})
        self.assertEqual(result["thesis_isolation"], "mismatch")
        self.assertEqual(result["rr"], 0.5)
        result = score_query(self.thesis, [2], [foreign], foreign_source)
        self.assertEqual((result["hit"], result["recall"], result["rr"]), (0, 0, 0))

    def test_unverified_source_and_mismatched_content(self):
        chunk, sources = self.chunk(1, 2)
        result = score_query(self.thesis, [2], [chunk], {})
        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["thesis_isolation"], "unverified")
        self.assertIsNone(result["hit"])
        sources[chunk["chunk_id"]]["content"] = "Different"
        result = score_query(self.thesis, [2], [chunk], sources)
        self.assertFalse(result["checks"][0]["content_match"])
        self.assertIsNone(result["rr"])

    def test_page_mismatch_and_empty_results(self):
        chunk, sources = self.chunk(1, 2)
        sources[chunk["chunk_id"]]["page_number"] = 3
        self.assertEqual(score_query(self.thesis, [2], [chunk], sources)["status"], "unverified")
        result = score_query(self.thesis, [2], [], {})
        self.assertEqual((result["hit"], result["recall"], result["rr"]), (0, 0, 0))
        self.assertEqual(result["thesis_isolation"], "unverified")

    def test_summary_excludes_pending_errors_and_unverified(self):
        rows = [
            {"status": "evaluated", "hit": 1, "recall": 0.5, "rr": 0.5},
            {"status": "evaluated", "hit": 0, "recall": 0, "rr": 0},
            {"status": "pending"}, {"status": "technical_error"}, {"status": "unverified"},
        ]
        result = summarize(rows)
        self.assertEqual(result["evaluated"], 2)
        self.assertEqual(result["hit_at_4"], 0.5)
        self.assertEqual(result["recall_at_4"], 0.25)
        self.assertEqual(result["mrr_at_4"], 0.25)
        self.assertEqual((result["pending"], result["technical_errors"], result["unverified"]), (1, 1, 1))
        empty = summarize(rows[2:])
        self.assertIsNone(empty["hit_at_4"])
        self.assertIsNone(empty["recall_at_4"])
        self.assertIsNone(empty["mrr_at_4"])

    def test_invalid_expected_pages(self):
        for pages in ([], [0], [True], [-1]):
            with self.subTest(pages=pages), self.assertRaises(ValueError):
                score_query(self.thesis, pages, [], {})


if __name__ == "__main__":
    unittest.main()

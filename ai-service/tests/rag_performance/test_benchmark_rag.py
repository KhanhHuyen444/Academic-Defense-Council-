import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('benchmark_rag', Path(__file__).with_name('benchmark_rag.py'))
bench = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bench)


class BenchmarkTests(unittest.TestCase):
    def test_cache_probe_uses_runtime_revision(self):
        path = str(Path(bench.MODEL_REVISION) / 'modules.json')
        with patch('huggingface_hub.try_to_load_from_cache', return_value=path) as lookup:
            self.assertEqual(bench.cached_revision(), bench.MODEL_REVISION)
        lookup.assert_called_once_with(bench.DEFAULT_EMBEDDING_MODEL, 'modules.json',
                                       revision=bench.MODEL_REVISION)

    def test_timer(self):
        value, elapsed = bench.timed(lambda: 7)
        self.assertEqual(value, 7)
        self.assertGreaterEqual(elapsed, 0)

    def test_throughput(self):
        self.assertEqual(bench.throughput(10, 2)['chunks_per_second'], 5)
        self.assertEqual(bench.throughput(10, 2)['milliseconds_per_chunk'], 200)

    def test_zero(self):
        self.assertIsNone(bench.throughput(0, 0)['chunks_per_second'])
        self.assertIsNone(bench.throughput(0, 0)['milliseconds_per_chunk'])

    def test_missing_pdf(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(FileNotFoundError):
                bench.profile(Path(d) / 'missing.pdf')

    def test_empty_pdf(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'empty.pdf'
            p.touch()
            with self.assertRaises(ValueError):
                bench.profile(p)

    def test_pdf_without_text(self):
        from pypdf import PdfWriter
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / 'blank.pdf'
            writer = PdfWriter()
            writer.add_blank_page(width=100, height=100)
            with p.open('wb') as stream:
                writer.write(stream)
            with self.assertRaisesRegex(ValueError, 'no chunks'):
                bench.profile(p)

    def test_sample(self):
        self.assertEqual(bench.sample_indices(10, 4), [0, 3, 6, 9])
        self.assertEqual(bench.sample_indices(0, 4), [])
        self.assertEqual(bench.sample_indices(3, 8), [0, 1, 2])
        self.assertTrue(all(0 <= i < 820 for i in bench.sample_indices(820, 128)))

    def test_vectors(self):
        from app.rag.chunker import DocumentChunk
        c = DocumentChunk(thesis_id='00000000-0000-0000-0000-000000000001', page_number=1,
                          chunk_index=0, content='fixture')
        self.assertEqual(bench.validate_vectors([c], [[1.0] + [0.0] * 383]), 1)
        for vector in ([1.0], [float('nan')] * 384, [float('inf')] * 384, [0.0] * 384):
            with self.subTest(vector=vector[0]):
                with self.assertRaises(RuntimeError):
                    bench.validate_vectors([c], [vector])

    def test_reports_and_unmeasured(self):
        result = {'stages': {'database_upsert': bench.stage()}, 'pages': 1, 'chunks': 1,
                  'scope': 'sample', 'notes': []}
        self.assertIsNone(result['stages']['database_upsert']['seconds'])
        with tempfile.TemporaryDirectory() as d:
            bench.write_reports(result, d)
            self.assertEqual(json.loads((Path(d) / 'baseline_metrics.json').read_text()) , result)
            with self.assertRaises(FileExistsError):
                bench.write_reports(result, d)


if __name__ == '__main__':
    unittest.main()

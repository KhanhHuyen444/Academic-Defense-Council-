import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchmark_batches as bench


class BatchTests(unittest.TestCase):
    def test_schedule(self):
        for invalid in [(0, 32, 64), (16, 16, 32), (16, 32)]:
            with self.assertRaises(ValueError):
                bench.schedule(invalid, 3)
        for column in zip(*bench.schedule(bench.SIZES, 3)):
            self.assertEqual(sorted(column), list(bench.SIZES))

    def test_indices(self):
        ids = bench.b.sample_indices(820, 128)
        self.assertEqual(ids, bench.b.sample_indices(820, 128))
        self.assertEqual((ids[0], ids[-1], len(set(ids))), (0, 819, 128))

    def test_memory(self):
        mem = dict(available=300 * bench.MIB, commit_available=3000 * bench.MIB)
        bench.guard(mem, 64)
        with self.assertRaises(MemoryError):
            bench.guard(mem, 128)
        with self.assertRaises(MemoryError):
            bench.guard(dict(mem, commit_available=0), 1)

    def test_skip_before_encode(self):
        model = Mock()
        with patch.object(bench, 'snapshot', return_value=dict(available=0, rss=100)):
            row, matrix = bench.measure(model, [Mock()], 32)
        model.embed_texts.assert_not_called()
        self.assertEqual(row['status'], 'MEMORY_LIMIT')
        self.assertIsNone(matrix)
        self.assertIsNone(bench.summary([row], 128)['median'])

    def test_stats(self):
        stats = bench.summary([dict(status='MEASURED', seconds=t) for t in (3, 1, 2)], 128, 4)
        self.assertEqual(stats['median'], 2)
        self.assertEqual(stats['speedup'], 2)
        self.assertEqual(stats['improvement_pct'], 50)
        self.assertEqual(stats['chunks_per_second'], 64)
        self.assertEqual(stats['milliseconds_per_chunk'], 15.625)

    def test_validation_and_privacy(self):
        chunks = [Mock(content='PRIVATE_CHUNK')] * 2
        vectors = [[1., 0.] + [0.] * 382, [0., 1.] + [0.] * 382]
        _, ref = bench.validate(chunks, vectors)
        metrics, _ = bench.validate(chunks, vectors, ref)
        self.assertEqual(metrics['validation'], 'PASS')
        self.assertEqual(bench.validate(chunks, vectors[::-1], ref)[0]['validation'], 'FAIL')
        for value in (float('nan'), float('inf'), 0.):
            with self.assertRaises(RuntimeError):
                bench.validate(chunks[:1], [[value] * 384])
        with tempfile.TemporaryDirectory() as tmp:
            bench.write(Path(tmp), dict(status='NOT MEASURED', metrics=metrics),
                        dict(runs={s: [] for s in bench.SIZES}))
            for file in Path(tmp).iterdir():
                raw = file.read_text(encoding='utf8')
                self.assertNotIn('PRIVATE_CHUNK', raw)
                compact = ''.join(raw.split())
                self.assertNotIn(json.dumps(vectors[0], separators=(',', ':')), compact)

    def test_local_only(self):
        with patch('socket.socket.connect', side_effect=AssertionError), \
                patch('app.rag.pipeline.upsert_document_chunks', side_effect=AssertionError):
            model = Mock()
            model.model = [Mock()]
            model.embed_texts.return_value = [[1.] + [0.] * 383]
            with patch.object(bench, 'snapshot', return_value=dict(
                    available=2**30, commit_available=2**32, rss=100)):
                row, _ = bench.measure(model, [Mock(content='fixture')], 32)
            self.assertEqual(row['validation'], 'PASS')

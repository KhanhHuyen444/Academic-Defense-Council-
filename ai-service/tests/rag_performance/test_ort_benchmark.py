import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark_ort import ranking, summarize
from compare_cpu import validate


class OrtExperiment(unittest.TestCase):
    def test_gain_uses_medians_not_fastest_run(self):
        rows = [dict(A=dict(total_s=a), B=dict(total_s=b))
                for a, b in ((10, 8), (10, 9), (9, 6), (11, 12))]
        stats = summarize(rows)
        self.assertEqual(stats["wins"], 3)
        self.assertEqual(stats["saved_s"], 1.5)
        self.assertAlmostEqual(stats["gain_pct"], 15)

    def test_ranking_uses_cosine_and_preserves_ties(self):
        docs = [[1., 0.], [1., 1.], [0., 1.], [-1., 0.], [3., 0.]]
        self.assertEqual(ranking(docs, [[1., 0.], [0., 3.]]),
                         [[0, 4, 1, 2], [2, 1, 0, 3]])

    def test_parity_rejects_reordering_and_component_drift(self):
        a = [1., 0.] + [0.] * 382
        b = [0., 1.] + [0.] * 382
        for rows in ([b, a], [a, [2e-5, 1.] + [0.] * 382]):
            with self.assertRaises(ValueError):
                validate([a, b], rows)

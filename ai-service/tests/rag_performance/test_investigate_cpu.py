"""Offline tests for the experimental CPU paths, no weights needed."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import investigate_cpu as cpu


class CPUInvestigationTests(unittest.TestCase):
    def test_median_and_win_count(self):
        rows = [{'A1': {'total': a}, 'B': {'total': b}}
                for a, b in ((10, 9), (9, 8), (10, 12), (20, 9))]
        s = cpu.summary(rows, 'B')
        self.assertEqual((s['wins'], s['n'], s['saved_s']), (3, 4, 1))
        self.assertAlmostEqual(s['gain_pct'], 10)

    def test_mixed_and_special_values(self):
        class Derived(float):
            pass

        def outcome(fn, vector):
            try:
                return fn(vector, 'fixture')
            except cpu.pipeline.EmbeddingValidationError as exc:
                return type(exc), str(exc)

        for value in (False, True, 1, 0.25, Derived(0.3), None, float('inf'),
                      float('-inf'), float('nan'), 'bad'):
            row = [0.0] * 383 + [value]
            for vector in (row, tuple(row), row[:-1], row + [1.0], [0.0] * 384):
                self.assertEqual(outcome(cpu.baseline_vector, vector),
                                 outcome(cpu.pipeline._validate_document_embedding, vector))

    def test_single_pass_restores_order_and_partial_batch(self):
        import torch

        class Tiny:
            def __init__(self):
                self.shapes = []

            def preprocess(self, inputs):
                ids = torch.tensor([[i] * n + [0] * (6 - n) for i, n in inputs])
                return dict(input_ids=ids, attention_mask=ids.ne(0).long())

            def __call__(self, batch):
                ids = batch['input_ids']
                self.shapes.append(tuple(ids.shape))
                self_test.assertTrue(torch.is_inference_mode_enabled())
                out = torch.zeros(len(ids), 384)
                out[torch.arange(len(ids)), ids[:, 0]] = 2
                return dict(sentence_embedding=out)

        self_test = self
        model = Tiny()
        rows = [(i, 1 + i % 6) for i in range(1, 66)]
        result = cpu.single_pass(model, rows)
        self.assertEqual([a for a, b in model.shapes], [32, 32, 1])
        self.assertEqual(model.shapes[-1][1], 1)
        for (i, _), vector in zip(rows, result, strict=True):
            self.assertEqual(vector[i], 1.)
            self.assertEqual(sum(vector), 1.)

from types import SimpleNamespace
import unittest

if __package__:
    from .compare_cpu import grouped, validate
else:
    from compare_cpu import grouped, validate


class Encoder:
    model = SimpleNamespace(max_seq_length=128,
                            tokenizer=lambda texts, **kw: {"input_ids": [s[:128] for s in texts]})

    def embed_texts(self, texts, batch_size=32):
        return [s for s in texts]


class BatchChecks(unittest.TestCase):
    def test_order_and_partial_batches(self):
        for n in (0, 1, 32, 63, 64, 65, 128, 820):
            texts = ["z" * ((i*57)%210) + str(i) for i in range(n)]
            self.assertEqual(grouped(Encoder(), texts), texts)

    def test_all_long(self):
        texts = ["t"*145 + str(i) for i in range(96)]
        self.assertEqual(grouped(Encoder(), texts), texts)

    def test_vector_integrity(self):
        a = [1.] + [0.]*383
        b = [0., 1.] + [0.]*382
        self.assertEqual(validate([a, b], [a, b])["max_diff"], 0.)
        for altered in ([b, a], [a], [a, [0.]*384], [a, [float("nan")]*384]):
            with self.assertRaises(ValueError):
                validate([a,b], altered)

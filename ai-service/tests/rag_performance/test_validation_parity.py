import unittest
from app.rag.pipeline import (
    _validate_document_embedding, _validate_embedding_vector, EmbeddingValidationError,
)


class ValidationParity(unittest.TestCase):
    def test_valid(self):
        for row in ([0.5]*384, [1]+[0.]*383, tuple([1.]*384)):
            _validate_embedding_vector(row, "test")
            _validate_document_embedding(row, "test")

    def test_invalid(self):
        for row in ([0.]*384, [1.]*383, [1.]*385, *([1.]*383+[x] for x in
                     (False, True, "1", float("nan"), float("inf"), -float("inf"), None))):
            with self.assertRaises(EmbeddingValidationError):
                _validate_embedding_vector(row, "test")
            with self.assertRaises(EmbeddingValidationError):
                _validate_document_embedding(row, "test")

"""Local embedding miễn phí với sentence-transformers (VECTOR(384))."""

from __future__ import annotations

import os
from typing import List, Optional, Sequence

DEFAULT_EMBEDDING_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
EXPECTED_EMBEDDING_DIM = 384


class LocalEmbedder:
    """Wrapper lazy-load cho model embedding đa ngôn ngữ 384 chiều."""

    def __init__(self, model_name: Optional[str] = None, expected_dim: int = EXPECTED_EMBEDDING_DIM):
        self.model_name = model_name or os.getenv("EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL)
        self.expected_dim = expected_dim
        self._model = None

    @property
    def model(self):
        if self._model is None:
            from sentence_transformers import SentenceTransformer

            self._model = SentenceTransformer(self.model_name)
        return self._model

    def embed_texts(
        self,
        texts: Sequence[str],
        batch_size: int = 32,
        normalize: bool = True,
    ) -> List[List[float]]:
        """Encode danh sách văn bản sang vector 384 chiều."""
        if not texts:
            return []

        vectors = self.model.encode(
            list(texts),
            batch_size=batch_size,
            normalize_embeddings=normalize,
            show_progress_bar=False,
        )
        result = [vec.tolist() for vec in vectors]
        if result and len(result[0]) != self.expected_dim:
            raise ValueError(
                f"Kích thước vector ({len(result[0])}) không khớp schema pgvector ({self.expected_dim})."
            )
        return result

    def embed_query(self, query: str, normalize: bool = True) -> List[float]:
        """Encode một câu truy vấn sang vector 384 chiều."""
        return self.embed_texts([query], batch_size=1, normalize=normalize)[0]


_default_embedder: Optional[LocalEmbedder] = None


def get_embedder() -> LocalEmbedder:
    global _default_embedder
    if _default_embedder is None:
        _default_embedder = LocalEmbedder()
    return _default_embedder

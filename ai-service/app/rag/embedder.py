"""Local embedding miễn phí với sentence-transformers (VECTOR(384))."""

from __future__ import annotations

import os
from threading import Lock
from typing import List, Optional, Sequence

from app.rag.timing import stage

DEFAULT_EMBEDDING_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
MODEL_REVISION = "e8f8c211226b894fcb81acc59f3b34ba3efd5f42"
EXPECTED_EMBEDDING_DIM = 384


def _is_truthy(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


def _resolve_local_files_only() -> bool:
    explicit = os.getenv("RAG_LOCAL_FILES_ONLY")
    if explicit is not None and explicit.strip() != "":
        return _is_truthy(explicit)
    return _is_truthy(os.getenv("HF_HUB_OFFLINE"))


class EmbeddingBackendError(RuntimeError):
    """Safe error at the embedding boundary, without provider or request details."""


class LocalEmbedder:
    """Wrapper lazy-load cho model embedding đa ngôn ngữ 384 chiều."""

    def __init__(self, model_name: Optional[str] = None, expected_dim: int = EXPECTED_EMBEDDING_DIM):
        self.model_name = model_name or os.getenv("EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL)
        self.expected_dim = expected_dim
        self.backend = os.getenv("EMBEDDING_BACKEND", "pytorch").strip().lower()
        if self.backend not in ("pytorch", "onnx"):
            raise EmbeddingBackendError("Invalid embedding backend")
        self._model = None
        self._model_lock = Lock()

    @property
    def model(self):
        if self._model is None:
            with self._model_lock:
                if self._model is None:
                    with stage("model_initialization"):
                        self._model = self._load()
        return self._model

    def _load(self):
        if self.backend == "onnx":
            from app.rag.onnx_encoder import OnnxEncoder

            if self.model_name != DEFAULT_EMBEDDING_MODEL or self.expected_dim != EXPECTED_EMBEDDING_DIM:
                raise EmbeddingBackendError("Incompatible ONNX model configuration")
            return OnnxEncoder()

        from sentence_transformers import SentenceTransformer

        revision = MODEL_REVISION if self.model_name == DEFAULT_EMBEDDING_MODEL else None
        return SentenceTransformer(
            self.model_name,
            revision=revision,
            local_files_only=_resolve_local_files_only(),
        )

    def embed_texts(
        self,
        texts: Sequence[str],
        batch_size: int = 32,
        normalize: bool = True,
    ) -> List[List[float]]:
        """Encode danh sách văn bản sang vector 384 chiều."""
        if not texts:
            return []

        model = self.model
        with stage("embedding_inference"):
            vectors = model.encode(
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
_default_lock = Lock()


def get_embedder() -> LocalEmbedder:
    global _default_embedder
    if _default_embedder is None:
        with _default_lock:
            if _default_embedder is None:
                _default_embedder = LocalEmbedder()
    return _default_embedder

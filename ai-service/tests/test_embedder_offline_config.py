"""Unit tests for configurable local_files_only in LocalEmbedder."""

from __future__ import annotations

import os
import sys
import unittest
from unittest.mock import Mock, patch

from app.rag import embedder as e


def _load_with_env(env: dict[str, str], model_name: str | None = None):
    st = Mock()
    clean_env = {
        k: v
        for k, v in os.environ.items()
        if k not in ("EMBEDDING_BACKEND", "EMBEDDING_MODEL", "HF_HUB_OFFLINE", "RAG_LOCAL_FILES_ONLY")
    }
    clean_env.update(env)
    with patch.dict(os.environ, clean_env, clear=True):
        with patch.dict(sys.modules, {"sentence_transformers": st}):
            emb = e.LocalEmbedder(model_name=model_name)
            _ = emb.model
            return st.SentenceTransformer


class TestEmbedderOfflineConfig(unittest.TestCase):
    def test_default_allows_model_download_when_offline_env_not_set(self):
        st_cls = _load_with_env({})
        st_cls.assert_called_once_with(
            e.DEFAULT_EMBEDDING_MODEL,
            revision=e.MODEL_REVISION,
            local_files_only=False,
        )

    def test_hf_hub_offline_enables_local_files_only(self):
        st_cls = _load_with_env({"HF_HUB_OFFLINE": "1"})
        st_cls.assert_called_once_with(
            e.DEFAULT_EMBEDDING_MODEL,
            revision=e.MODEL_REVISION,
            local_files_only=True,
        )

    def test_rag_local_files_only_env_controls_flag_and_overrides_hf_hub_offline(self):
        st_true = _load_with_env({"RAG_LOCAL_FILES_ONLY": "true"})
        st_true.assert_called_once_with(
            e.DEFAULT_EMBEDDING_MODEL,
            revision=e.MODEL_REVISION,
            local_files_only=True,
        )

        st_false = _load_with_env({"HF_HUB_OFFLINE": "1", "RAG_LOCAL_FILES_ONLY": "false"})
        st_false.assert_called_once_with(
            e.DEFAULT_EMBEDDING_MODEL,
            revision=e.MODEL_REVISION,
            local_files_only=False,
        )

    def test_custom_model_preserves_none_revision_and_respects_offline_flag(self):
        st_cls = _load_with_env({}, model_name="custom/model")
        st_cls.assert_called_once_with(
            "custom/model",
            revision=None,
            local_files_only=False,
        )


if __name__ == "__main__":
    unittest.main()

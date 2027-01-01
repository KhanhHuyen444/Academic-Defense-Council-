"""LocalEmbedder and RAG integration without a real ORT install, network or DB."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
from app.rag import embedder as e, onnx_encoder as oe, pipeline
from app.rag.pdf_parser import PageContent
from app.rag.router import _map_rag_exception

ID = "11111111-1111-4111-8111-111111111111"


class ProductionONNX(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, EMBEDDING_BACKEND="onnx",
                                     EMBEDDING_MODEL=e.DEFAULT_EMBEDDING_MODEL,
                                     EMBEDDING_ONNX_INTRA_OP_THREADS="1"))
        self.enterContext(patch.object(e, "_default_embedder", None))
        self.enterContext(patch.dict(sys.modules, {"onnxruntime": None}))

    def test_default_offline(self):
        os.environ.pop("EMBEDDING_BACKEND", None)
        os.environ.pop("HF_HUB_OFFLINE", None)
        os.environ.pop("RAG_LOCAL_FILES_ONLY", None)
        st = Mock()
        with patch.dict(sys.modules, {"sentence_transformers": st}):
            embed = e.get_embedder()
            self.assertEqual(embed.backend, "pytorch")
            st.SentenceTransformer.assert_not_called()
            self.assertIs(embed.model, embed.model)
            st.SentenceTransformer.assert_called_once_with(
                e.DEFAULT_EMBEDDING_MODEL, revision=e.MODEL_REVISION, local_files_only=False)
            st.SentenceTransformer.reset_mock()
            with patch.dict(os.environ, {"HF_HUB_OFFLINE": "1"}):
                offline_embed = e.LocalEmbedder()
                _ = offline_embed.model
                st.SentenceTransformer.assert_called_once_with(
                    e.DEFAULT_EMBEDDING_MODEL, revision=e.MODEL_REVISION, local_files_only=True)

    def test_bad_backend_or_model(self):
        for opts in (dict(expected_dim=128), dict(model_name="other")):
            with self.assertRaises(e.EmbeddingBackendError):
                e.LocalEmbedder(**opts).embed_query("x")
        os.environ["EMBEDDING_BACKEND"] = "other"
        with self.assertRaises(e.EmbeddingBackendError):
            e.get_embedder()

    def test_dependency_missing_no_fallback(self):
        with patch.object(oe, "_artifacts", return_value=Path("graph")):
            with self.assertRaisesRegex(e.EmbeddingBackendError, "dependency"):
                e.get_embedder().embed_query("test")
            self.assertIsNone(e.get_embedder()._model)

    def test_artifact_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            os.environ["EMBEDDING_ONNX_DIR"] = directory
            meta = dict(revision=e.MODEL_REVISION, source_sha256=oe.SOURCE, tensors=197)
            def write(**changes):
                (root/"export.json").write_text(json.dumps(meta | changes), encoding="utf8")
            write()
            embed = e.get_embedder()
            for filename in ("encoder.onnx", "weights.bin"):
                with self.assertRaises(e.EmbeddingBackendError):
                    embed.embed_query("private")
                (root/filename).write_bytes(b"fixture")
            with self.assertRaisesRegex(e.EmbeddingBackendError, "hash"):
                embed.embed_query("private")
            hashes = {key: hashlib.sha256(b"fixture").hexdigest() for key in oe.ARTIFACTS}
            with patch.object(oe, "ARTIFACTS", hashes):
                self.assertEqual(oe._artifacts(), root/"encoder.onnx")
                for change in (dict(revision="old"), dict(source_sha256="wrong"),
                               dict(dimension=1), dict(precision="float16")):
                    write(**change)
                    with self.assertRaisesRegex(e.EmbeddingBackendError, "metadata"):
                        oe._artifacts()
                write()
                (root/"weights.bin").unlink()
                with self.assertRaises(e.EmbeddingBackendError):
                    oe._artifacts()

    def test_session_contract(self):
        ort = Mock()
        session = ort.InferenceSession.return_value
        session.get_inputs.return_value = [
            SimpleNamespace(name=k, type="tensor(int64)", shape=["batch", "sequence"]) for k in oe.INPUTS]
        output = SimpleNamespace(type="tensor(float)", shape=["batch", "sequence", 384])
        session.get_outputs.return_value = [output]
        session.get_providers.return_value = ["CPUExecutionProvider"]
        with patch.dict(sys.modules, {"onnxruntime": ort}):
            self.assertIs(oe._session("graph"), session)
            options = ort.SessionOptions.return_value
            self.assertEqual((options.intra_op_num_threads, options.inter_op_num_threads), (1, 1))
            self.assertIs(options.graph_optimization_level, ort.GraphOptimizationLevel.ORT_ENABLE_ALL)
            session.disable_fallback.assert_called_once()
            output.shape[-1] = 383
            with self.assertRaises(e.EmbeddingBackendError):
                oe._session("graph")
            for value in ("0", "-1", "abc"):
                os.environ["EMBEDDING_ONNX_INTRA_OP_THREADS"] = value
                with self.assertRaises(e.EmbeddingBackendError):
                    oe._session("graph")

    def test_lazy_concurrent_and_retry(self):
        gate = threading.Barrier(4, timeout=10)
        obj = object()
        def load(_):
            time.sleep(.05)
            return obj
        def request(_):
            gate.wait()
            return e.get_embedder().model.session
        with patch.object(oe, "_artifacts", return_value="path"), \
                patch.object(oe, "_preprocessing", return_value=(None, None)), \
                patch.object(oe, "_session", side_effect=RuntimeError("private")) as ctor:
            embed = e.get_embedder()
            ctor.assert_not_called()
            with self.assertRaises(e.EmbeddingBackendError) as caught:
                embed.embed_query("private")
            self.assertNotIn("private", str(caught.exception))
            self.assertIsNone(embed._model)
            ctor.side_effect = load
            with ThreadPoolExecutor(4) as pool:
                self.assertTrue(all(value is obj for value in pool.map(request, range(4))))
            self.assertEqual(ctor.call_count, 2)

    def fake(self):
        import torch
        def tokenize(texts, **kwargs):
            self.assertEqual(kwargs["max_length"], 128)
            ids = torch.tensor([[len(t)] for t in texts])
            return {"input_ids": ids, "attention_mask": torch.ones_like(ids)}
        def run(_, feed):
            return [np.eye(384, dtype=np.float32)[feed["input_ids"]]]
        session = Mock()
        session.run.side_effect = run
        self.enterContext(patch.object(oe, "_artifacts", return_value="graph"))
        self.enterContext(patch.object(oe, "_session", return_value=session))
        self.enterContext(patch.object(oe, "_preprocessing", return_value=(
            tokenize, lambda f: {"sentence_embedding": f["token_embeddings"][:, 0]})))
        return session

    def test_order_query_and_reuse(self):
        session = self.fake()
        embed = e.get_embedder()
        self.assertEqual(embed.embed_texts([]), [])
        texts = ["x" * (i % 14 + 1) for i in range(65)]
        rows = embed.embed_texts(texts)
        self.assertEqual(np.argmax(rows, axis=1).tolist(), list(map(len, texts)))
        self.assertEqual(embed.embed_query(texts[0]), rows[0])
        self.assertEqual(session.run.call_count, 4)

    def test_invalid_outputs_and_redaction(self):
        session = self.fake()
        for value in (np.nan, np.inf, 0, "bad_shape", "private"):
            if value == "private":
                session.run.side_effect = RuntimeError("private")
            else:
                session.run.side_effect = None
                session.run.return_value = [np.ones((1, 1, 383), dtype=np.float32)
                    if value == "bad_shape" else np.full((1, 1, 384), value, dtype=np.float32)]
            with self.assertRaises(e.EmbeddingBackendError) as caught:
                e.get_embedder().embed_query("private")
            error = _map_rag_exception(caught.exception)
            self.assertEqual((error.status_code, error.error_code), (500, "EMBEDDING_ERROR"))
            self.assertNotIn("private", str(error) + str(caught.exception))

    def test_pipeline_provenance_and_thesis_scope(self):
        session = self.fake()
        with patch.object(pipeline, "parse_pdf", return_value=[PageContent(9, "example")]):
            _, chunks, vectors = pipeline.process_pdf_local(ID, "fixture.pdf")
        pipeline._validate_chunks_and_embeddings(chunks, vectors)
        chunk, = chunks
        hit = pipeline.RetrievedChunk(chunk_id=chunk.chunk_id, page_number=chunk.page_number,
                                      content=chunk.content, score=1.)
        with patch.object(pipeline, "search_similar_chunks", return_value=[hit]) as search:
            response = pipeline.retrieve_chunks(ID, "example")
        self.assertEqual((chunk.thesis_id, chunk.chunk_index, chunk.page_number), (ID, 0, 9))
        self.assertEqual(search.call_args.kwargs["thesis_id"], ID)
        self.assertEqual(search.call_args.kwargs["top_k"], 4)
        self.assertEqual(response.chunks[0].chunk_id, chunk.chunk_id)
        self.assertEqual(session.run.call_count, 2)

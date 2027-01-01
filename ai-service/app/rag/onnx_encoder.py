"""Optional CPU encoder for the verified MiniLM FP32 export. No network or export."""
import hashlib
import json
import os
from pathlib import Path
from threading import Lock

from app.rag.embedder import (
    DEFAULT_EMBEDDING_MODEL, EXPECTED_EMBEDDING_DIM, MODEL_REVISION, EmbeddingBackendError,
)

# Trusted identities from the reviewed export, not supplied by the artifact directory.
SOURCE = "eaa086f0ffee582aeb45b36e34cdd1fe2d6de2bef61f8a559a1bbc9bd955917b"
ARTIFACTS = {
    "encoder.onnx": "4703e14d268cd6b0e1f6696eb1ca1a31c289bd1e56f666462f4508123c6dc6eb",
    "weights.bin": "a766e23a9835f9fb596ca79c392dc8cbbc4d50353185e27afca7c6478285af29",
}
SNAPSHOT = {
    "config.json": "6300193cb75e01cf80c96decef7187dfb33094d97cc1490b7ead6ff134476e4e",
    "tokenizer.json": "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8",
    "tokenizer_config.json": "5036ea374ffedd706e3bef33e2e0d6953cb868ef8a490e76e32ba0faa37a6b9b",
    "special_tokens_map.json": "378eb3bf733eb16e65792d7e3fda5b8a4631387ca04d2015199c4d4f22ae554d",
    "1_Pooling/config.json": "4be450dde3b0273bb9787637cfbd28fe04a7ba6ab9d36ac48e92b11e350ffc23",
}
INPUTS = {"input_ids", "attention_mask", "token_type_ids"}


def _verify(root, expected):
    for name, digest in expected.items():
        sha = hashlib.sha256()
        try:
            with (root / name).open("rb") as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    sha.update(block)
        except OSError:
            raise EmbeddingBackendError("Missing or unreadable embedding artifact") from None
        if sha.hexdigest() != digest:
            raise EmbeddingBackendError("Embedding artifact hash mismatch")


def _artifacts():
    path = Path(os.getenv("EMBEDDING_ONNX_DIR", ""))
    if not path.is_absolute():
        raise EmbeddingBackendError("EMBEDDING_ONNX_DIR must be absolute")
    metadata = json.loads((path / "export.json").read_text(encoding="utf8"))
    required = {"revision": MODEL_REVISION, "source_sha256": SOURCE, "tensors": 197}
    # The original 12C manifest predates these fields. The pinned graph binds them.
    optional = {"dimension": EXPECTED_EMBEDDING_DIM, "model": DEFAULT_EMBEDDING_MODEL,
                "precision": "float32", "max_seq_length": 128}
    if (any(metadata.get(k) != v for k, v in required.items())
            or any(metadata.get(k, v) != v for k, v in optional.items())):
        raise EmbeddingBackendError("Incompatible ONNX metadata")
    _verify(path, ARTIFACTS)
    return path / "encoder.onnx"


def _session(graph):
    try:
        import onnxruntime as ort
    except ImportError:
        raise EmbeddingBackendError("ONNX Runtime dependency unavailable") from None
    options = ort.SessionOptions()
    threads = os.getenv("EMBEDDING_ONNX_INTRA_OP_THREADS")
    if threads is not None:
        if not threads.isdecimal() or not 1 <= int(threads) <= (os.cpu_count() or 1):
            raise EmbeddingBackendError("Invalid ONNX intra-op thread count")
        options.intra_op_num_threads = int(threads)
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.log_severity_level = 4
    session = ort.InferenceSession(str(graph), options, providers=["CPUExecutionProvider"])
    session.disable_fallback()
    inputs, outputs = session.get_inputs(), session.get_outputs()
    if (session.get_providers() != ["CPUExecutionProvider"]
            or {x.name for x in inputs} != INPUTS
            or any(x.type != "tensor(int64)" or len(x.shape) != 2 for x in inputs)
            or len(outputs) != 1 or outputs[0].type != "tensor(float)"
            or len(outputs[0].shape) != 3 or outputs[0].shape[-1] != EXPECTED_EMBEDDING_DIM):
        raise EmbeddingBackendError("Incompatible ONNX session")
    return session


def _preprocessing():
    from huggingface_hub import try_to_load_from_cache
    from transformers import AutoTokenizer
    from sentence_transformers.sentence_transformer.modules.pooling import Pooling

    cached = try_to_load_from_cache(DEFAULT_EMBEDDING_MODEL, "tokenizer.json", revision=MODEL_REVISION)
    if not isinstance(cached, str) or Path(cached).parent.name != MODEL_REVISION:
        raise EmbeddingBackendError("Required local MiniLM snapshot unavailable")
    root = Path(cached).parent
    _verify(root, SNAPSHOT)
    tokenizer = AutoTokenizer.from_pretrained(str(root), local_files_only=True)
    pooling = Pooling.load(str(root), subfolder="1_Pooling", local_files_only=True).eval()
    return tokenizer, pooling


class OnnxEncoder:
    max_seq_length = 128

    def __init__(self):
        try:
            self.session = _session(_artifacts())
            self.tokenizer, self.pooling = _preprocessing()
            self._tokenize_lock = Lock()
        except EmbeddingBackendError:
            raise
        except Exception:
            raise EmbeddingBackendError("ONNX initialization failed") from None

    def encode(self, texts, *, batch_size, normalize_embeddings, show_progress_bar=False):
        try:
            return self._encode(texts, batch_size, normalize_embeddings)
        except Exception:
            raise EmbeddingBackendError("ONNX inference or output validation failed") from None

    def _encode(self, texts, batch_size, normalize):
        import numpy as np
        import torch

        order = np.argsort([-len(text) for text in texts])
        result = np.empty((len(texts), EXPECTED_EMBEDDING_DIM), dtype=np.float32)
        if type(batch_size) is not int or batch_size < 1:
            raise ValueError
        with torch.inference_mode():
            for start in range(0, len(order), batch_size):
                indices = order[start:start+batch_size]
                # Fast tokenizers can mutate padding/truncation settings. Only serialize this call.
                with self._tokenize_lock:
                    features = self.tokenizer([texts[i] for i in indices], padding=True,
                                              truncation="longest_first", max_length=self.max_seq_length,
                                              return_tensors="pt")
                ids = features["input_ids"].numpy()
                types = features.get("token_type_ids")
                feed = {"input_ids": ids, "attention_mask": features["attention_mask"].numpy(),
                        "token_type_ids": types.numpy() if types is not None else np.zeros_like(ids)}
                tokens, = self.session.run(None, feed)
                if tokens.dtype != np.float32 or tokens.shape != (*ids.shape, EXPECTED_EMBEDDING_DIM):
                    raise ValueError
                features["token_embeddings"] = torch.from_numpy(tokens)
                vectors = self.pooling(features)["sentence_embedding"]
                if normalize:
                    vectors = torch.nn.functional.normalize(vectors, p=2, dim=1)
                if vectors.dtype != torch.float32 or vectors.shape != (len(indices), EXPECTED_EMBEDDING_DIM):
                    raise ValueError
                result[indices] = vectors.numpy()
        norms = np.linalg.norm(result, axis=1)
        if not np.isfinite(norms).all() or np.any(norms == 0) or (normalize and np.any(abs(norms-1) > 1e-5)):
            raise ValueError
        return result

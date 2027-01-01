"""Low-memory, revision-specific BERT export for the offline ORT CPU experiment."""
import hashlib
import json
import sys
import time
from pathlib import Path

REVISION = "e8f8c211226b894fcb81acc59f3b34ba3efd5f42"
MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"


def export(out):
    import numpy as np
    import onnx
    import psutil
    from onnx import TensorProto as T, helper as h, numpy_helper
    from huggingface_hub import try_to_load_from_cache

    start = time.perf_counter()
    src = Path(try_to_load_from_cache(MODEL, "model.safetensors", revision=REVISION))
    assert src.parent.name == REVISION
    cfg = json.loads((src.parent / "config.json").read_text())
    assert (cfg["model_type"], cfg["hidden_size"], cfg["num_hidden_layers"],
            cfg["num_attention_heads"], cfg["hidden_act"]) == ("bert", 384, 12, 12, "gelu")
    with src.open("rb") as f:
        header = json.loads(f.read(int.from_bytes(f.read(8), "little")))
        offset = f.tell()
        f.seek(0)
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    nodes, init, used = [], [], set()

    def weight(name):
        entry = header[name]
        assert entry["dtype"] == "F32"
        used.add(name)
        return np.memmap(src, dtype="<f4", mode="r", shape=tuple(entry["shape"]),
                         offset=offset + entry["data_offsets"][0])

    def store(name, data):
        assert data.dtype == np.float32
        stream.write(bytes(-stream.tell() % 4096))
        pos = stream.tell()
        data.tofile(stream)
        tensor = T(name=name, data_type=T.FLOAT, dims=data.shape, data_location=T.EXTERNAL)
        for k, v in dict(location="weights.bin", offset=pos, length=data.nbytes).items():
            tensor.external_data.add(key=k, value=str(v))
        init.append(tensor)
        return name

    def param(name, transpose=False):
        x = weight(name)
        return store(name, np.ascontiguousarray(x.T) if transpose else x)

    def op(kind, *inputs, **kw):
        y = f"out_{len(nodes)}"
        nodes.append(h.make_node(kind, inputs, [y], **kw))
        return y

    def norm(x, name):
        return op("LayerNormalization", x, param(name+".weight"), param(name+".bias"),
                  epsilon=cfg["layer_norm_eps"], axis=-1)

    def linear(x, name):
        return op("Add", op("MatMul", x, param(name+".weight", True)), param(name+".bias"))

    for name, value in [("zero", 0), ("one", 1)]:
        init.append(numpy_helper.from_array(np.array(value, dtype=np.int64), name))
    with (out / "weights.bin").open("xb") as stream:
        length = op("Gather", op("Shape", "input_ids"), "one", axis=0)
        positions = op("Range", "zero", length, "one")
        words = op("Gather", param("embeddings.word_embeddings.weight"), "input_ids")
        types = op("Gather", param("embeddings.token_type_embeddings.weight"), "token_type_ids")
        pos = op("Gather", param("embeddings.position_embeddings.weight"), positions)
        x = norm(op("Add", op("Add", words, types), pos), "embeddings.LayerNorm")
        mask = op("Cast", "attention_mask", to=T.INT32)
        for i in range(12):
            prefix = f"encoder.layer.{i}."
            packed = []
            for suffix in ("weight", "bias"):
                parts = [weight(prefix+"attention.self."+k+"."+suffix) for k in ("query","key","value")]
                packed.append(store(prefix+"qkv."+suffix, np.concatenate([v.T for v in parts], axis=-1)))
            # ORT's FP32 BERT attention accepts packed Q/K/V and a 2D int32 mask.
            att = op("Attention", x, *packed, mask, domain="com.microsoft", num_heads=12)
            y = linear(att, prefix+"attention.output.dense")
            x = norm(op("Add", y, x), prefix+"attention.output.LayerNorm")
            y = op("Gelu", linear(x, prefix+"intermediate.dense"), approximate="none")
            x = norm(op("Add", linear(y, prefix+"output.dense"), x), prefix+"output.LayerNorm")
    # SentenceTransformer uses last_hidden_state, never BERT's separate CLS pooler.
    assert set(header)-used == {"__metadata__", "embeddings.position_ids",
                                "pooler.dense.weight", "pooler.dense.bias"}
    shape = ["batch", "sequence"]
    inputs = [h.make_tensor_value_info(k, T.INT64, shape)
              for k in ("input_ids", "attention_mask", "token_type_ids")]
    outputs = [h.make_tensor_value_info(x, T.FLOAT, shape+[384])]
    graph = h.make_graph(nodes, "MiniLM", inputs, outputs, initializer=init)
    model = h.make_model(graph, opset_imports=[h.make_opsetid("", 20), h.make_opsetid("com.microsoft", 1)],
                         ir_version=9)
    path = out/"encoder.onnx"
    path.write_bytes(model.SerializeToString())
    onnx.checker.check_model(str(path))
    result = dict(export_s=time.perf_counter()-start, revision=REVISION, source_sha256=sha,
                  tensors=len(used), onnx=onnx.__version__, peak=psutil.Process().memory_info().peak_wset)
    print(result)
    (out/"export.json").write_text(json.dumps(result, indent=2))


if __name__ == "__main__":
    folder = Path(sys.argv[1]).resolve()
    sys.path.insert(0, str(folder/"export_lib"))
    export(folder)

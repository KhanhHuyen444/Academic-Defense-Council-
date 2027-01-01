"""Prompt 12C. Offline comparison only; no service configuration is changed."""
import gc
import json
import statistics
import sys
import time
from collections import defaultdict
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

import benchmark_threads as exp
from app.rag import pipeline
from compare_cpu import validate
from export_minilm import REVISION
from investigate_cpu import digest

bench = exp.bench
timer = time.perf_counter
QUERIES = (
    "Phân khúc khách hàng và thị trường mục tiêu",
    "Chi phí quảng cáo được phân bổ như thế nào?",
    "Dữ liệu đầu vào có thiếu giá trị không?",
    "Hạn chế về kích thước mẫu khảo sát",
    "So sánh precision, recall và F1-score",
    "Cách tính tỷ lệ chuyển đổi",
    "Dự báo doanh thu theo mùa",
    "Phương pháp đánh giá mô hình học máy",
    "Customer retention and churn prediction",
    "Phân phối sản phẩm qua các kênh trực tuyến",
    "Kết luận và đề xuất hướng nghiên cứu tiếp theo",
    "Giá bán ảnh hưởng đến hành vi mua ra sao?",
)


def session(path, level, threads):
    import onnxruntime as ort
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = threads
    opt.inter_op_num_threads = 1
    opt.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opt.graph_optimization_level = getattr(ort.GraphOptimizationLevel, "ORT_ENABLE_" + level)
    opt.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(str(path), opt, providers=["CPUExecutionProvider"])


def ranking(vectors, queries):
    import numpy as np
    def unit(x):
        x = np.asarray(x, dtype=np.float64)
        return x / np.linalg.norm(x, axis=1, keepdims=True)
    return np.argsort(-(unit(queries) @ unit(vectors).T), axis=1, kind="stable")[:, :4].tolist()


def summarize(rows):
    a, b = [statistics.median(r[k]["total_s"] for r in rows) for k in ("A", "B")]
    return dict(A_s=a, B_s=b, saved_s=a-b, speedup=a/b, gain_pct=100*(1-b/a),
                wins=sum(r["B"]["total_s"] < r["A"]["total_s"] for r in rows), pairs=len(rows))


def wait_for_memory(extra, commit):
    for _ in range(60):
        m = bench.snapshot()
        if m["available"] >= (192+extra)*bench.MIB and m["commit_available"] >= commit*bench.MIB:
            return m
        time.sleep(3)
    raise MemoryError("MEMORY_LIMIT")


def measure(embed, chunks, engine=None, queries=False):
    import numpy as np
    import torch
    model = embed.model
    stats = defaultdict(float)
    observations = []
    gc.collect()
    before = wait_for_memory(64, 1100)

    def ort_forward(features, **kwargs):
        ids = features["input_ids"].numpy()
        types = features.get("token_type_ids")
        feed = {"input_ids": ids, "attention_mask": features["attention_mask"].numpy(),
                "token_type_ids": types.numpy() if types is not None else np.zeros_like(ids)}
        output, = engine.run(None, feed)
        assert output.dtype == np.float32
        features["token_embeddings"] = torch.from_numpy(output)
        return features

    def watch(obj, name, key, fn=None):
        original = fn or getattr(obj, name)
        def timed(*a, **kw):
            if key == "forward_s":
                mem = bench.snapshot()
                bench.guard(mem, 32)
                observations.append(mem)
            start = timer()
            result = original(*a, **kw)
            stats[key] += timer()-start
            return result
        stack.enter_context(patch.object(obj, name, timed))

    with ExitStack() as stack:
        watch(model, "preprocess", "preprocess_s")
        watch(type(model.tokenizer), "__call__", "tokenizer_s")
        watch(model[0], "forward", "forward_s", ort_forward if engine is not None else None)
        watch(model[1], "forward", "pooling_s")
        watch(torch.nn.functional, "normalize", "normalization_s")
        bench.psutil.cpu_percent()
        cpu = time.process_time()
        start = timer()
        if queries:
            result = [embed.embed_query(q) for q in QUERIES]
        else:
            result = embed.embed_texts([c.content for c in chunks], batch_size=32)
        middle = timer()
        if queries:
            for row in result:
                pipeline._validate_embedding_vector(row, "query")
        else:
            pipeline._validate_chunks_and_embeddings(chunks, result)
        end = timer()
        process_cpu = time.process_time()-cpu
        system = bench.psutil.cpu_percent()
    after = bench.snapshot()
    obs = [before, *observations, after]
    n = len(QUERIES) if queries else len(chunks)
    assert len(result) == n
    row = dict(stats, n=n, total_s=end-start, encode_s=middle-start, validation_s=end-middle,
               per_second=n/(end-start), system_cpu_pct=system, process_cores=process_cpu/(end-start),
               peak_working_set=after["peak_rss"], sampled_peak_rss=max(m["rss"] for m in obs),
               min_available=min(m["available"] for m in obs),
               min_commit=min(m["commit_available"] for m in obs))
    mat = np.asarray(result, dtype=np.float64)
    row["max_norm_error"] = float(np.max(np.abs(np.linalg.norm(mat, axis=1)-1)))
    return row, mat


def run(folder, label):
    import importlib
    out = folder / label
    out.mkdir()
    chunks, sample, fingerprint, prior = exp.inputs()
    original = digest(chunks)
    assert prior["revision"] == REVISION
    assert json.loads((folder/"export.json").read_text())["revision"] == REVISION
    cold = dict(before=wait_for_memory(144, 3072), digest=fingerprint, hardware=exp.b.hardware())
    torch, cold["torch_import_s"] = exp.b.timed(importlib.import_module, "torch")
    exp.configure(torch, 4)
    wait_for_memory(80, 2800)
    embed = exp.module.get_embedder()
    assert embed.model_name == prior["model"]
    model, cold["st_init_s"] = exp.b.timed(lambda: embed.model)
    assert model.max_seq_length == 128 and model.device.type == "cpu"
    assert next(model.parameters()).dtype == torch.float32
    cold.update(threads=torch.get_num_threads(), interop=torch.get_num_interop_threads(),
                torch=torch.__version__, st=exp.b.version("sentence-transformers"))
    ort, cold["ort_import_s"] = exp.b.timed(importlib.import_module, "onnxruntime")
    cold["ort"] = ort.__version__
    exp.write(out, "init", cold)
    print("init", cold, flush=True)
    measure(embed, sample[:32])
    assert not model.training
    query_a, qa = measure(embed, None, queries=True)
    ar, ref = measure(embed, sample)
    print("sample reference", ar["total_s"], flush=True)
    options = [("ALL", 4), ("EXTENDED", 4), ("ALL", 3), ("ALL", 2)]
    trials = []
    for level, threads in options:
        wait_for_memory(96, 1600)
        engine, init = exp.b.timed(session, folder/"encoder.onnx", level, threads)
        assert engine.get_providers() == ["CPUExecutionProvider"]
        measure(embed, sample[:32], engine)
        query_b, qb = measure(embed, None, engine, True)
        row, mat = measure(embed, sample, engine)
        result = dict(level=level, threads=threads, session_init_s=init, query=query_b, sample=row,
                      docs=validate(ref, mat), queries=validate(qa, qb),
                      ranking=ranking(ref, qa) == ranking(mat, qb))
        trials.append(result)
        exp.write(out, f"screen_{level}_{threads}", result)
        print(level, threads, row["total_s"], result["docs"], result["ranking"], flush=True)
        del engine, mat
        gc.collect()
    valid = [t for t in trials if t["ranking"]]
    if not valid:
        raise ValueError("No ranking-preserving configuration")
    best = min(valid, key=lambda t: t["sample"]["total_s"])
    wait_for_memory(96, 1600)
    engine, init = exp.b.timed(session, folder/"encoder.onnx", best["level"], best["threads"])
    measure(embed, sample[:32], engine)
    qrows = []
    for i in range(4):
        qrow = {}
        q = {}
        for key in ("AB" if i % 2 == 0 else "BA"):
            qrow[key], q[key] = measure(embed, None, engine if key == "B" else None, True)
        qrow["parity"] = validate(q["A"], q["B"])
        qrows.append(qrow)
    info = dict(level=best["level"], threads=best["threads"], init_s=init,
                screening=trials, reference=ar, query_reference=query_a,
                query_rows=qrows, query_summary=summarize(qrows))
    exp.write(out, "selected", info)
    print("chosen", best["level"], best["threads"], info["query_summary"], flush=True)
    for subset in (sample, chunks):
        n = len(subset)
        rows = []
        for i in range(4):
            row, docs = {}, {}
            for key in ("AB" if i % 2 == 0 else "BA"):
                row[key], docs[key] = measure(embed, subset, engine if key == "B" else None)
                print(n, i+1, key, row[key]["total_s"], flush=True)
            row["parity"] = validate(docs["A"], docs["B"])
            ra, rb = (ranking(docs[k], q[k]) for k in "AB")
            row["top4_matches"] = sum(x == y for x, y in zip(ra, rb, strict=True))
            row["metadata_unchanged"] = original == digest(chunks)
            rows.append(row)
            exp.write(out, f"pair_{n}_{i+1}", row)
            del docs
        scores = summarize(rows)
        scores["consistent"] = all(r["top4_matches"] == len(QUERIES) and r["metadata_unchanged"] for r in rows)
        exp.write(out, f"summary_{n}", scores)
        print(n, scores, flush=True)
        if not scores["consistent"] or (n == 128 and scores["gain_pct"] <= 0):
            break


if __name__ == "__main__":
    run(Path(sys.argv[1]), sys.argv[2])

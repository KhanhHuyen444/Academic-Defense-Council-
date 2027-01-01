"""D6 production A/B. Two warm processes, one request at a time, IPC only in memory."""
import argparse
import gc
import multiprocessing
import os
import statistics
import threading
import time
from pathlib import Path

from benchmark_ort import QUERIES, bench, exp, ranking, summarize, validate, wait_for_memory
from investigate_cpu import digest
from app.rag import pipeline
from app.rag.embedder import DEFAULT_EMBEDDING_MODEL, MODEL_REVISION, get_embedder

clock = time.perf_counter


def measure(embedder, chunks):
    import numpy as np
    samples = []
    stop = threading.Event()

    def monitor():
        while not stop.wait(0.25):
            samples.append(bench.snapshot())

    gc.collect()
    samples.append(wait_for_memory(48, 1024))
    thread = threading.Thread(target=monitor, daemon=True)
    thread.start()
    try:
        bench.psutil.cpu_percent()
        cpu = time.process_time()
        start = clock()
        vectors = embedder.embed_texts([c.content for c in chunks])
        middle = clock()
        pipeline._validate_chunks_and_embeddings(chunks, vectors)
        end = clock()
        cores = (time.process_time()-cpu)/(end-start)
        load = bench.psutil.cpu_percent()
    finally:
        stop.set()
        thread.join()
    samples.append(bench.snapshot())
    matrix = np.asarray(vectors, dtype=np.float64)
    stats = dict(n=len(chunks), inference_s=middle-start, validation_s=end-middle, total_s=end-start,
                 chunks_per_s=len(chunks)/(end-start), cpu_pct=load, process_cores=cores,
                 peak_rss=samples[-1]["peak_rss"], sampled_rss=max(m["rss"] for m in samples),
                 min_ram=min(m["available"] for m in samples), min_commit=min(m["commit_available"] for m in samples),
                 max_norm_error=float(np.max(abs(np.linalg.norm(matrix, axis=1)-1))))
    return stats, matrix


def worker(pipe, backend, folder, threads):
    with pipe:
        os.environ.update(EMBEDDING_BACKEND=backend, EMBEDDING_ONNX_DIR=str(folder),
                          EMBEDDING_ONNX_INTRA_OP_THREADS=str(threads))
        before = wait_for_memory(100, 2300)
        start = clock()
        import torch
        exp.configure(torch, 4)
        imported = clock()
        wait_for_memory(64, 1900)
        load = clock()
        embedder = get_embedder()
        assert embedder.backend == backend and embedder.model_name == DEFAULT_EMBEDDING_MODEL
        model = embedder.model
        loaded = clock()
        assert model.max_seq_length == 128
        cold = dict(backend=backend, before=before, after=bench.snapshot(), torch_s=imported-start,
                    model_s=loaded-load, cold_s=imported-start+loaded-load, torch=torch.__version__,
                    threads=torch.get_num_threads(), interop=torch.get_num_interop_threads())
        if backend == "onnx":
            import onnxruntime
            cold.update(runtime=onnxruntime.__version__, providers=model.session.get_providers(),
                        intra=model.session.get_session_options().intra_op_num_threads)
        else:
            assert model.device.type == "cpu" and next(model.parameters()).dtype == torch.float32
        pipe.send(cold)
        while True:
            try:
                task, chunks = pipe.recv()
            except EOFError:
                break
            if task == "stop":
                break
            assert get_embedder().model is model
            if task == "queries":
                rows, vectors = [], []
                for query in QUERIES:
                    start = clock()
                    vector = embedder.embed_query(query)
                    pipeline._validate_embedding_vector(vector, "query")
                    rows.append(clock()-start)
                    vectors.append(vector)
                pipe.send((dict(latency_s=rows, total_s=sum(rows)), vectors))
            else:
                prev = digest(chunks)
                stats, matrix = measure(embedder, chunks)
                stats["intact"] = digest(chunks) == prev
                pipe.send((stats, matrix))
                del matrix


def compare(a, b, qa, qb):
    metrics = validate(a, b)
    expected = ranking(a, qa)
    for name, result in [("onnx", ranking(b, qb)), ("legacy", ranking(a, qb))]:
        metrics[name+"_top4"] = sum(x == y for x, y in zip(expected, result, strict=True))
    return metrics


def run(folder, out, threads):
    out.mkdir()
    chunks, sample, fingerprint, prior = exp.inputs()
    assert prior["revision"] == MODEL_REVISION
    pipes, workers, cold = {}, {}, {}

    def request(key, task, subset=None):
        pipes[key].send((task, subset))
        return pipes[key].recv()

    try:
        for key, backend in [("A", "pytorch"), ("B", "onnx")]:
            parent, child = multiprocessing.Pipe()
            process = multiprocessing.Process(target=worker, args=(child, backend, folder, threads))
            process.start()
            child.close()
            pipes[key], workers[key] = parent, process
            cold[key] = parent.recv()
            print("loaded", key, cold[key], flush=True)
            exp.write(out, "init_"+key, cold[key])
            cold[key]["first_batch"], _ = request(key, "warm", sample[:32])
        exp.write(out, "environment", dict(cold=cold, revision=MODEL_REVISION, digest=fingerprint,
                                          pdf_sha256=prior["pdf_sha256"], hardware=exp.b.hardware()))
        for k in "AB":
            request(k, "queries")
        query_rows = []
        for i in range(4):
            row, q = {}, {}
            for key in ("AB" if i % 2 == 0 else "BA"):
                row[key], q[key] = request(key, "queries")
            row["parity"] = validate(q["A"], q["B"])
            query_rows.append(row)
        exp.write(out, "queries", dict(rows=query_rows, summary=summarize(query_rows),
                                        median_s={k: statistics.median(t for row in query_rows
                                                  for t in row[k]["latency_s"]) for k in "AB"}))
        for subset in (sample, chunks):
            n = len(subset)
            pairs = []
            for i in range(4):
                row, matrices = {}, {}
                for key in ("AB" if i % 2 == 0 else "BA"):
                    row[key], matrices[key] = request(key, "docs", subset)
                    print(n, i+1, key, row[key]["total_s"], flush=True)
                row["parity"] = compare(matrices["A"], matrices["B"], q["A"], q["B"])
                exp.write(out, f"pair_{n}_{i+1}", row)
                assert all(row[k]["intact"] for k in "AB")
                assert row["parity"]["legacy_top4"] == row["parity"]["onnx_top4"] == len(QUERIES)
                pairs.append(row)
                del matrices
            summary = summarize(pairs)
            print(n, summary, flush=True)
            exp.write(out, f"summary_{n}", summary)
    finally:
        for pipe in pipes.values():
            try:
                pipe.send(("stop", None))
            except (OSError, EOFError):
                pass
            pipe.close()
        for process in workers.values():
            process.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("artifacts", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()
    run(args.artifacts.resolve(), args.output.resolve(), args.threads)

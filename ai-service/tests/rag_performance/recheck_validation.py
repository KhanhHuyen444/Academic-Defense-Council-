"""Recheck the integrated validator on real offline vectors after the paired run."""
import gc
import sys
import time
from pathlib import Path

import investigate_cpu as diag
from app.rag import pipeline


def run(out):
    exp, bench = diag.exp, diag.bench
    chunks, _, digest, prior = exp.inputs()
    gc.collect()
    for extra in (144, 80):
        for i in range(60):
            mem = bench.snapshot()
            if mem['available'] >= (192+extra)*bench.MIB and mem['commit_available'] >= 3072*bench.MIB:
                break
            time.sleep(4)
        else:
            raise MemoryError('MEMORY_LIMIT')
        if extra == 144:
            import torch
            exp.configure(torch, 4)
    embed = exp.module.get_embedder()
    assert embed.model_name == prior['model']
    model = embed.model
    assert str(model.device) == 'cpu' and model.max_seq_length == 128
    assert str(next(model.parameters()).dtype) == 'torch.float32'
    texts = [c.content for c in chunks]
    def guard(*args):
        bench.guard(bench.snapshot(), 32)
    hook = model.register_forward_pre_hook(guard)
    try:
        query = 'Chiến lược giá'
        embed.embed_query(query)
        embed.embed_texts(texts[:32])
        queries = []
        for i in range(32):
            pair = {}
            for name in (['A1', 'patch'] if i % 2 == 0 else ['patch', 'A1']):
                fn = diag.baseline_vector if name == 'A1' else pipeline._validate_embedding_vector
                start = time.perf_counter()
                vector = embed.embed_query(query)
                fn(vector, 'Query embedding')
                pair[name] = dict(total=time.perf_counter()-start)
            queries.append(pair)
        before = diag.telemetry()
        vectors, elapsed = exp.b.timed(embed.embed_texts, texts)
        after = diag.telemetry()
        print('full warm encode', elapsed, flush=True)
    finally:
        hook.remove()
    rows = []
    for i in range(12):
        pair = {}
        for name in (['A1', 'patch'] if i % 2 == 0 else ['patch', 'A1']):
            fn = diag.baseline_validation if name == 'A1' else pipeline._validate_chunks_and_embeddings
            _, duration = exp.b.timed(fn, chunks, vectors)
            pair[name] = dict(total=duration)
        rows.append(pair)
    checks, _ = bench.validate(chunks, vectors)
    data = dict(queries=queries, query_summary=diag.summary(queries, 'patch'),
                warm_encode_s=elapsed, before=before, after=after, digest=digest,
                checks=checks, validation=rows, validation_summary=diag.summary(rows, 'patch'))
    print(data['query_summary'], data['validation_summary'])
    exp.write(out, 'document_only_recheck', data)


if __name__ == '__main__':
    run(Path(sys.argv[1]))

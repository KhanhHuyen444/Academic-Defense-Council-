"""Offline D6 paired CPU diagnostics. No provider, DB, or persisted embeddings."""
import gc
import hashlib
import json
import math
import statistics
import sys
import time
from collections import defaultdict
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

import benchmark_threads as exp
from compare_cpu import grouped, validate
from app.rag import pipeline
from app.rag.timing import stage

bench = exp.bench
clock = time.perf_counter
median = statistics.median


def baseline_vector(emb, label):
    """Original d95b29fe checks shared by A0 and A1."""
    if len(emb) != 384:
        raise pipeline.EmbeddingValidationError(f"{label} sai kích thước ({len(emb)} != 384).")
    if not all(
        not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v)
        for v in emb
    ):
        raise pipeline.EmbeddingValidationError(f"{label} chứa giá trị không hữu hạn.")
    if not any(v != 0.0 for v in emb):
        raise pipeline.EmbeddingValidationError(f"{label} không được là zero vector.")


def baseline_validation(chunks, vectors):
    if not chunks or len(chunks) != len(vectors):
        return pipeline._validate_chunks_and_embeddings(chunks, vectors)
    for i, (chunk, vec) in enumerate(zip(chunks, vectors)):
        if not chunk.content or not chunk.content.strip():
            return pipeline._validate_chunks_and_embeddings(chunks, vectors)
        baseline_vector(vec, f"Embedding tại vị trí {i}")


def single_pass(model, texts):
    """CPU-only experiment for this pinned mean-pooling model."""
    import torch
    with torch.inference_mode():
        features = model.preprocess(texts)
        lengths = features['attention_mask'].sum(1)
        order = lengths.argsort(descending=True)
        out = torch.empty((len(texts), 384), dtype=torch.float32)
        for indices in order.split(32):
            width = int(lengths[indices[0]])
            batch = {k: v[indices, :width].contiguous() if torch.is_tensor(v) else v
                     for k, v in features.items()}
            output = model(batch)['sentence_embedding']
            out[indices] = torch.nn.functional.normalize(output, p=2, dim=1)
        return out.tolist()


def summary(rows, key, baseline='A1', metric='total'):
    pairs = [(r[baseline][metric], r[key][metric]) for r in rows if key in r and baseline in r]
    a, b = map(median, zip(*pairs))
    return dict(n=len(pairs), baseline_s=a, median_s=b, saved_s=a-b,
                gain_pct=100*(1-b/a), speedup=a/b, wins=sum(y < x for x, y in pairs),
                paired_gain_pct=median(100*(1-y/x) for x, y in pairs))


def profile(model, texts):
    import torch
    import sentence_transformers.sentence_transformer.model as st
    totals = defaultdict(float)
    modes = set()

    def watch(obj, name, key):
        original = getattr(obj, name)

        def timed(*a, **kw):
            if key == 'forward':
                modes.add((model.training, torch.is_grad_enabled(), torch.is_inference_mode_enabled()))
            start = clock()
            result = original(*a, **kw)
            totals[key] += clock() - start
            return result

        stack.enter_context(patch.object(obj, name, timed))

    with ExitStack() as stack:
        watch(model, 'preprocess', 'preprocess')
        watch(type(model.tokenizer), '__call__', 'tokenizer_in_preprocess')
        watch(model, 'forward', 'forward')
        watch(model[1], 'forward', 'pooling_in_forward')
        watch(st, 'batch_to_device', 'batch_to_device')
        watch(st, '_tensor_to_numpy', 'tensor_to_numpy')
        watch(torch.nn.functional, 'normalize', 'normalize')
        start = clock()
        matrix = model.encode(texts, batch_size=32, normalize_embeddings=True, show_progress_bar=False)
        totals['encode'] = clock()-start
        start = clock()
        vectors = [v.tolist() for v in matrix]
        totals['list'] = clock()-start
    return dict(seconds=dict(totals), training_grad_inference=list(modes)), vectors


def telemetry():
    p = bench.PROCESS
    cpu = p.cpu_times()
    return dict(**bench.snapshot(), faults=p.memory_info().num_page_faults,
                cpu_s=cpu.user+cpu.system, mhz=bench.psutil.cpu_freq().current)


def digest(chunks):
    return hashlib.sha256(json.dumps([c.model_dump(mode='json') for c in chunks]).encode()).hexdigest()


def parse_inputs(pipe):
    with pipe:
        pipe.send(exp.inputs())


def run(out):
    import multiprocessing
    import numpy as np
    # Release the PDF library and its buffers before importing torch.
    reader, writer = multiprocessing.Pipe(duplex=False)
    parser = multiprocessing.Process(target=parse_inputs, args=(writer,))
    parser.start()
    writer.close()
    with reader:
        chunks, sample, fingerprint, prior = reader.recv()
    parser.join()
    if parser.exitcode:
        raise RuntimeError('PDF worker failed')
    original = digest(chunks)
    def wait_memory(extra):
        for _ in range(60):
            gc.collect()
            mem = bench.snapshot()
            if mem['available'] >= (192+extra)*bench.MIB and mem['commit_available'] >= 3072*bench.MIB:
                return mem
            print('Waiting for RAM', mem, flush=True)
            time.sleep(5)
        raise MemoryError('MEMORY_LIMIT')

    wait_memory(144)
    import torch
    exp.configure(torch, 4)
    reuse = dict(before_load=wait_memory(80), torch=torch.__version__,
                 interop=torch.get_num_interop_threads())
    current = exp.module.get_embedder()
    if current.model_name != prior['model']:
        raise ValueError('Unexpected model')
    model, reuse['load_s'] = exp.b.timed(lambda: current.model)
    reuse['dtype'] = str(next(model.parameters()).dtype)
    assert str(model.device) == 'cpu' and model.max_seq_length == 128
    wait_memory(32)
    current.embed_texts([sample[0].content])
    old = exp.baseline_module().get_embedder()
    model = current.model
    old._model = model
    assert not model.training and model.tokenizer.padding_side == 'right'
    assert reuse['dtype'] == 'torch.float32' and reuse['interop'] == 4
    full = [c.content for c in chunks]
    raw = model.tokenizer(full, truncation=False, padding=False, return_attention_mask=False)
    lengths = [len(ids) for ids in raw['input_ids']]
    del raw
    effective = np.minimum(lengths, 128)

    def stats(v):
        return dict(min=int(min(v)), max=int(max(v)), mean=float(np.mean(v)),
                    median=float(np.median(v)), p90=float(np.percentile(v, 90)),
                    p95=float(np.percentile(v, 95)), total=int(sum(v)))

    tokens = dict(raw=stats(lengths), effective=stats(effective), at_limit=int(sum(effective == 128)),
                  truncated=sum(x > 128 for x in lengths), flatten=model._can_flatten_inputs(),
                  batches={})
    print('tokens', tokens, flush=True)
    investigation = dict(reuse=reuse, revision=prior['revision'], digest=fingerprint,
                         torch_threads=torch.get_num_threads(), mkldnn=torch.backends.mkldnn.enabled,
                         mkl=torch.backends.mkl.is_available(), attention=model[0].model.config._attn_implementation)
    query_texts = ['Phân khúc khách hàng', 'Chiến lược giá', 'Phân phối sản phẩm', 'Nghiên cứu thị trường']
    queries = np.array([current.embed_query(x) for x in query_texts])

    def ranking(v):
        x = np.asarray(v, dtype=np.float64)
        scores = (queries / np.linalg.norm(queries, axis=1, keepdims=True)) @ (
            x / np.linalg.norm(x, axis=1, keepdims=True)).T
        return np.argsort(-scores, axis=1, kind='stable')[:, :4].tolist()

    def idle():
        with stage('embedding_inference'):
            pass

    for key, fn in [('warm_property', lambda: current.model), ('stage', idle)]:
        start = clock()
        for _ in range(10000):
            fn()
        investigation[key+'_us'] = (clock()-start)*100
    probe = []
    key = None
    collect = False

    def monitor(_, args):
        m = bench.snapshot()
        for attempt in range(13):
            try:
                bench.guard(m, 32)
                break
            except MemoryError:
                if attempt == 12:
                    raise
                print('Memory pause', key, m, flush=True)
                time.sleep(2)
                m = bench.snapshot()
        probe.append((m['available'], m['rss']))
        if collect:
            mask = args[0]['attention_mask']
            used = int(mask.sum())
            slots = mask.numel()
            tokens['batches'].setdefault(key, []).append(dict(n=mask.shape[0], width=mask.shape[1],
                used=used, padded=slots-used, padding_pct=100*(1-used/slots)))

    handle = model.register_forward_pre_hook(monitor)
    key = 'A1'
    collect = True
    investigation['profile'], vectors = profile(model, full)
    collect = False
    assert sum(x['used'] for x in tokens['batches']['A1']) == int(effective.sum())
    print('profile', investigation['profile'], flush=True)
    exp.write(out, 'regression_investigation', investigation)
    exp.write(out, 'tokens_profile', tokens)
    reference = np.asarray(vectors, dtype=np.float64)
    validation = []
    for i in range(8):
        row = {}
        for k in (['A1', 'patch'] if i % 2 == 0 else ['patch', 'A1']):
            fn = pipeline._validate_chunks_and_embeddings if k == 'patch' else baseline_validation
            _, elapsed = exp.b.timed(fn, chunks, vectors)
            row[k] = dict(total=elapsed)
        validation.append(row)
    del vectors
    print('validation', summary(validation, 'patch'), flush=True)
    candidates = dict(validation=validation, validation_summary=summary(validation, 'patch'))
    exp.write(out, 'validation', candidates)
    cases = dict(A0=lambda x: old.embed_texts(x), A1=lambda x: current.embed_texts(x),
                 B=lambda x: grouped(current, x), C=lambda x: single_pass(model, x))
    for name, fn in cases.items():
        if name in ('B', 'C'):
            check = fn([c.content for c in sample])
            print('warmup', name, validate(reference[exp.b.sample_indices(820, 128)], check), flush=True)
            del check
    order = ['A0', 'A1', 'B', 'C']
    for subset in (sample, chunks):
        n = len(subset)
        texts = [c.content for c in subset]
        ref = reference if n == 820 else reference[exp.b.sample_indices(820, 128)]
        top = ranking(ref)
        rows = []
        for i in range(4):
            row = {}
            sequence = order if i % 2 == 0 else order[::-1]
            for key in sequence:
                gc.collect()
                probe.clear()
                collect = n == 820 and key not in tokens['batches']
                observations = []
                def observe(phase, info):
                    observations.append((phase, clock()))
                before = telemetry()
                bench.psutil.cpu_percent()
                gc.callbacks.append(observe)
                try:
                    start = clock()
                    result = cases[key](texts)
                    middle = clock()
                    validator = pipeline._validate_chunks_and_embeddings if key in ('B','C') else baseline_validation
                    validator(subset, result)
                    end = clock()
                finally:
                    gc.callbacks.remove(observe)
                system = bench.psutil.cpu_percent()
                after = telemetry()
                parity = validate(ref, result)
                match = ranking(result) == top
                del result
                row[key] = dict(inference=middle-start, validation=end-middle, total=end-start,
                    before=before, after=after, cpu_cores=(after['cpu_s']-before['cpu_s'])/(end-start),
                    system_cpu_pct=system, faults=after['faults']-before['faults'],
                    gc_s=sum(b[1]-a[1] for a,b in zip(observations[::2],observations[1::2])),
                    min_available=min(x[0] for x in probe), sampled_peak=max(x[1] for x in probe),
                    ranking_match=match, **parity)
                print(n, i+1, key, round(end-start,4), match, flush=True)
                exp.write(out, f'run_{n}_{i+1}_{key}', row[key])
                if collect:
                    exp.write(out, 'tokens_' + key, tokens['batches'][key])
                collect = False
            rows.append(row)
            exp.write(out, f'pair_{n}_{i+1}', row)
            if i == 1 and n == 128:
                order = ['B','C','A0','A1']
        scores = {k: summary(rows,k) for k in order}
        print('medians', n, scores, flush=True)
        record = dict(rows=rows, summaries=scores, inference={k:summary(rows,k,metric='inference') for k in order})
        if n == 128:
            candidates['sample'] = record
            exp.write(out, 'optimization_candidates', candidates)
            order = ['A0', 'A1', 'B', 'C']
        else:
            assert original == digest(chunks)
            record['metadata_intact'] = True
            exp.write(out, 'final_paired_benchmark', record)
    handle.remove()
    exp.write(out, 'token_length_analysis', tokens)


if __name__ == '__main__':
    run(Path(sys.argv[1]))

"""Windows D6 offline CPU run. Execute directly with the service venv and -B."""
import ctypes
import gc
import json
import os
import shutil
import statistics
import uuid
from pathlib import Path

import psutil
import benchmark_rag as b

DATA = Path(os.environ.get('D6_DATA_DIR', 'C:/RAG_Data'))
MIB = 2**20
PROCESS = psutil.Process()
SIZES = (16, 32, 64)
TOL = 1e-5


def snapshot():
    # MEMORYSTATUSEX starts with two DWORDs followed by seven DWORDLONGs.
    state = (ctypes.c_uint64 * 8)()
    state[0] = ctypes.sizeof(state)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(state):
        raise ctypes.WinError()
    proc = PROCESS.memory_info()
    return dict(total=state[1], available=state[2], used_pct=state[0] >> 32,
                commit_available=state[4], rss=proc.rss, peak_rss=proc.peak_wset,
                private=proc.private)


def guard(mem, extra_mib):
    if (mem['available'] < (192 + extra_mib) * MIB or
            mem['commit_available'] < (768 + 2 * extra_mib) * MIB):
        raise MemoryError('MEMORY_LIMIT')


def schedule(sizes, repeats):
    if sorted(sizes) != list(SIZES) or repeats < 1:
        raise ValueError('Expected batches 16, 32, 64 and positive repeats')
    return [sizes[i % 3:] + sizes[:i % 3] for i in range(repeats)]


def summary(runs, n, baseline=None):
    times = [r['seconds'] for r in runs if r['status'] == 'MEASURED']
    med = statistics.median(times) if times else None
    return dict(count=len(times), median=med, minimum=min(times, default=None),
                maximum=max(times, default=None),
                speedup=baseline / med if baseline and med else None,
                improvement_pct=100 * (baseline - med) / baseline if baseline and med else None,
                **(b.throughput(n, med) if med else b.throughput(0, 0)))


def validate(chunks, vectors, reference=None):
    import numpy as np
    b.validate_vectors(chunks, vectors)
    a = np.asarray(vectors, dtype=np.float64)
    norms = np.linalg.norm(a, axis=1)
    error = float(abs(norms - 1).max())
    result = dict(vectors=len(a), dimension=a.shape[1], max_norm_error=error,
                  validation='PASS' if error <= TOL else 'FAIL')
    if reference is not None:
        cosine = (a * reference).sum(axis=1) / (norms * np.linalg.norm(reference, axis=1))
        delta = float(abs(a - reference).max())
        result.update(min_cosine=float(cosine.min()), max_abs_diff=delta)
        if delta > TOL or cosine.min() < 1 - TOL:
            result['validation'] = 'FAIL'
    return result, a


def measure(embedder, chunks, size, reference=None, retain=False):
    gc.collect()
    before = snapshot()
    record = dict(batch=size, sample=len(chunks), before=before, seconds=None,
                  status='MEMORY_LIMIT', validation='NOT MEASURED')
    low = [before['available']]
    peak = [before['rss']]

    def check(*_):
        mem = snapshot()
        low.append(mem['available'])
        peak.append(mem['rss'])
        guard(mem, 2 * min(size, len(chunks)))

    saved = None
    try:
        check()
        texts = [c.content for c in chunks]
        hook = embedder.model[0].register_forward_pre_hook(check)
        try:
            vectors, elapsed = b.timed(embedder.embed_texts, texts, batch_size=size)
        finally:
            hook.remove()
        record.update(seconds=elapsed, status='MEASURED')
        (metrics, matrix), duration = b.timed(validate, chunks, vectors, reference)
        record.update(metrics, validation_seconds=duration)
        if retain and metrics['validation'] == 'PASS':
            saved = matrix
    except (MemoryError, RuntimeError) as exc:
        if isinstance(exc, RuntimeError) and not any(
                term in str(exc).lower() for term in ('allocate memory', 'out of memory', 'bad_alloc')):
            record.update(status='FAILED', validation='FAIL', error=type(exc).__name__)
        else:
            record.update(status='MEMORY_LIMIT')
    after = snapshot()
    record.update(after=after, min_available=min(*low, after['available']),
                  sampled_peak_rss=max(*peak, after['rss']))
    print(size, len(chunks), record['status'], record['seconds'], after, flush=True)
    return record, saved


def run(base, batches):
    from huggingface_hub.constants import HF_HUB_CACHE
    cache = Path(HF_HUB_CACHE) / ('models--' + b.DEFAULT_EMBEDDING_MODEL.replace('/', '--'))
    pdf = DATA / 'DoAn_Marketing_ML_273tr_test.pdf'
    dataset = b.ROOT / 'tests/rag_evaluation/retrieval_benchmark.json'
    spec = json.loads(dataset.read_text(encoding='utf8'))
    base.update(start=snapshot(), hardware=b.hardware(), disk_free=shutil.disk_usage(DATA).free,
                cache_bytes=sum(p.stat().st_size for p in cache.rglob('*') if p.is_file()),
                revision=b.cached_revision(), model=b.DEFAULT_EMBEDDING_MODEL,
                dataset_sha256=b.sha256(dataset), queries=len(spec['queries']), pdf_sha256=b.sha256(pdf))
    if not base['revision'] or base['pdf_sha256'] != spec['documents'][0]['sha256']:
        raise ValueError('Check PDF and cache')
    pages = b.parse_pdf(pdf)
    chunks = b.chunk_pages(pages, str(uuid.UUID(int=1)), chunk_size=750, chunk_overlap=120)
    base.update(pages=len(pages), chunks=len(chunks), chunk_size=750, overlap=120, normalize=True)
    del pages
    gc.collect()
    if len(chunks) != 820:
        raise ValueError('Expected 820 chunks')
    embedder, base['object_seconds'] = b.timed(b.LocalEmbedder, b.DEFAULT_EMBEDDING_MODEL)
    base['before_torch'] = snapshot()
    print(base, flush=True)
    guard(base['before_torch'], 160)
    import importlib
    torch, base['torch_import_seconds'] = b.timed(importlib.import_module, 'torch')
    base.update(torch=torch.__version__, threads=torch.get_num_threads(),
                interop=torch.get_num_interop_threads(), cuda=torch.cuda.is_available(),
                before_load=snapshot())
    print(base['before_load'], flush=True)
    guard(base['before_load'], 192)
    if base['before_load']['commit_available'] < 2048 * MIB:
        raise MemoryError
    model, base['load_seconds'] = b.timed(lambda: embedder.model)
    base.update(device=str(model.device), max_length=model.max_seq_length,
                tokenizer=type(model.tokenizer).__name__, after_load=snapshot())
    if base['device'] != 'cpu':
        raise RuntimeError('CPU required')
    for name, count in [('first', 1), ('warm', 1), ('small', 8)]:
        base[name], _ = measure(embedder, chunks[:count], 32)
        if base[name]['status'] == 'MEMORY_LIMIT':
            raise MemoryError
    indices = b.sample_indices(len(chunks), 128)
    sample = [chunks[i] for i in indices]
    batches.update(indices=indices, threads=base['threads'], order=schedule(SIZES, 3),
                   warmup={}, tolerance=TOL)
    reference = None
    for size in (32, 16, 64):
        row, matrix = measure(embedder, sample, size, reference, reference is None)
        batches['warmup'][size] = row
        if matrix is not None:
            reference = matrix
            batches['reference'] = size
    for order in batches['order']:
        for size in order:
            row, _ = measure(embedder, sample, size, reference)
            batches['runs'][size].append(row)
    base['full'], _ = measure(embedder, chunks, 32)
    full = base['full']
    if full['status'] == 'MEASURED':
        base['local_seconds'] = (base['object_seconds'] + base['torch_import_seconds'] +
                                 base['load_seconds'] + full['seconds'] + full['validation_seconds'])
    base['status'] = full['status']


def write(out, base, batches):
    runs = batches['runs']
    baseline = summary(runs[32], 128)['median']
    batches['summary'] = {s: summary(rows, 128, baseline) for s, rows in runs.items()}
    lines = ['# D6 CPU embedding', '', 'Full document: ' + base['status'],
             'Warm sample: 128 evenly spaced chunks. Times in seconds. Memory in bytes.',
             'Guard: 192 MiB physical + 2 MiB per item, 768 MiB commit + twice the increment.',
             'Load uses a separate 192 MiB physical allowance and 2 GiB commit floor.',
             'RSS peak_wset is cumulative. Sampled peaks include batch boundaries only.',
             'Inference includes memory probes. Validation is timed separately.',
             'Position-wise comparison to warmup. Tolerance 1e-5 allows float32 rounding',
             'for norm error, cosine deficit and absolute component difference.',
             'Local sum includes torch import, object, lazy load, full warm inference and validation.',
             '', '|Batch|Runs|Median|Chunks/s|ms/chunk|Speedup|', '|---|---|---|---|---|---|']
    for size, stats in batches['summary'].items():
        values = [stats[k] for k in ('count', 'median', 'chunks_per_second',
                                     'milliseconds_per_chunk', 'speedup')]
        lines.append(f'|{size}|' + '|'.join('NOT MEASURED' if v is None else f'{v:.5g}'
                                            for v in values) + '|')
    for name, obj in [('embedding_baseline', base), ('batch_benchmark', batches)]:
        raw = json.dumps(obj, indent=2, allow_nan=False)
        (out / (name + '.json')).write_text(raw, encoding='utf8')
        lines.extend(['', '## ' + name, '~~~json', raw, '~~~'])
    (out / 'batch_benchmark_report.md').write_text('\n'.join(lines) + '\n', encoding='utf8')


if __name__ == '__main__':
    out = DATA / 'D6_Performance' / ('run_' + uuid.uuid4().hex[:10])
    out.mkdir()
    print(out, flush=True)
    base = dict(status='NOT MEASURED')
    batches = dict(runs={s: [] for s in SIZES})
    try:
        run(base, batches)
    except MemoryError:
        base['status'] = 'MEMORY_LIMIT'
    finally:
        base['end'] = snapshot()
        write(out, base, batches)
        print(base['status'], base['end'])

"""D6 offline CPU benchmark against the pinned original embedder."""
import gc
import hashlib
import json
import multiprocessing
import uuid

import benchmark_batches as bench
from app.rag import embedder as module

b = bench.b
OLD = bench.DATA / 'D6_Performance/run_fe2ae9a54c'
THREADS = (4, 1, 2, 8)


def configure(torch, n):
    if type(n) is not int or n not in THREADS:
        raise ValueError('Unsupported CPU thread count')
    torch.set_num_threads(n)
    if torch.get_num_threads() != n:
        raise RuntimeError('Unexpected thread count')


def write(out, name, data):
    with (out / (name + '.json')).open('x', encoding='utf8') as f:
        json.dump(data, f, indent=2, allow_nan=False)


def inputs():
    prior = json.loads((OLD / 'embedding_baseline.json').read_text())
    ids = json.loads((OLD / 'batch_benchmark.json').read_text())['indices']
    pdf = bench.DATA / 'DoAn_Marketing_ML_273tr_test.pdf'
    if b.sha256(pdf) != prior['pdf_sha256'] or b.cached_revision() != prior['revision']:
        raise ValueError('Source or cache mismatch')
    pages = b.parse_pdf(pdf)
    chunks = b.chunk_pages(pages, str(uuid.UUID(int=1)), chunk_size=750, chunk_overlap=120)
    if len(chunks) != 820 or ids != b.sample_indices(820, 128):
        raise ValueError('Sample mismatch')
    metadata = [(c.thesis_id, c.page_number, c.chunk_index, c.content) for c in chunks]
    digest = hashlib.sha256(json.dumps(metadata).encode()).hexdigest()
    return chunks, [chunks[i] for i in ids], digest, prior


def start(sample, prior, implementation=module):
    import importlib
    gc.collect()
    bench.guard(bench.snapshot(), 160)
    embed, obj_time = b.timed(implementation.get_embedder)
    if embed.model_name != prior['model'] or embed._model is not None:
        raise ValueError('Expected lazy default model')
    torch, torch_time = b.timed(importlib.import_module, 'torch')
    if torch.get_num_threads() != 4:
        raise ValueError('Unexpected default')
    configure(torch, 4)
    mem = bench.snapshot()
    bench.guard(mem, 192)
    if mem['commit_available'] < 2048 * bench.MIB:
        raise MemoryError
    calls = []
    st, st_time = b.timed(importlib.import_module, 'sentence_transformers')
    original = st.SentenceTransformer.__init__

    def counted(self, *args, **kwargs):
        calls.append(1)
        original(self, *args, **kwargs)

    st.SentenceTransformer.__init__ = counted
    try:
        model, load_time = b.timed(lambda: embed.model)
        if str(model.device) != 'cpu' or model.max_seq_length != 128:
            raise ValueError('Model mismatch')
        reuse = []
        for i in range(3):
            current = implementation.get_embedder()
            row, _ = bench.measure(current, sample[:1], 32)
            row.update(same_embedder=current is embed, same_model=current.model is model)
            reuse.append(row)
    finally:
        st.SentenceTransformer.__init__ = original
    info = dict(object_s=obj_time, torch_import_s=torch_time, load_s=load_time,
                sentence_transformers_import_s=st_time, constructors=len(calls), requests=reuse, torch=torch.__version__,
                interop=torch.get_num_interop_threads(), dtype=str(next(model.parameters()).dtype),
                tokenizer=type(model.tokenizer).__name__, revision=prior['revision'],
                hardware=b.hardware(), before_load=mem, cuda=torch.cuda.is_available())
    print('reuse', len(calls), load_time, flush=True)
    return torch, embed, info


def worker(out, channel, after):
    chunks, sample, digest, prior = inputs()
    torch, embed, info = start(sample, prior, module if after else baseline_module())
    phase = 'after' if after else 'before'
    write(out, phase + '_reuse', info)
    reference, full_ref = channel.recv() if after else (None, None)
    sizes = (4,) if after else THREADS
    data = dict(chunk_digest=digest, pdf_sha256=prior['pdf_sha256'], runs={}, warmup={},
                interop=info['interop'], sample=128, batch=32, tolerance=bench.TOL)
    for n in sizes:
        configure(torch, n)
        row, matrix = bench.measure(embed, sample, 32, reference, reference is None)
        data['warmup'][n] = row
        if reference is None:
            if matrix is None:
                raise MemoryError
            reference = matrix
        data['runs'][n] = []
    for i in range(3):
        for n in sizes[i:] + sizes[:i]:
            configure(torch, n)
            row, _ = bench.measure(embed, sample, 32, reference)
            row.update(threads=torch.get_num_threads(), round=i+1)
            data['runs'][n].append(row)
    configure(torch, 4)
    med = bench.summary(data['runs'][4], 128)['median']
    data['summary'] = {n: bench.summary(rows, 128, med) for n, rows in data['runs'].items()}
    write(out, phase + '_sample', data)
    full, matrix = bench.measure(embed, chunks, 32, full_ref, not after)
    write(out, phase + '_full', full)
    if not after:
        channel.send((reference, matrix))


def main():
    out = bench.DATA / 'D6_Performance' / ('run12_' + uuid.uuid4().hex[:10])
    out.mkdir()
    print(out, flush=True)
    for after in (False, True):
        parent, child = multiprocessing.Pipe()
        proc = multiprocessing.Process(target=worker, args=(out, child, after))
        proc.start()
        child.close()
        if after:
            parent.send(refs)
        else:
            refs = parent.recv()
        proc.join()
        parent.close()
        if proc.exitcode:
            raise RuntimeError('Benchmark worker failed')
    paired(out)
    save_report(out)


def baseline_module():
    """Load only the reviewed D6 pre-change embedder blob, never a moving branch."""
    import subprocess
    import types

    blob = '658ed8788ada48758749cc99b3ffb0ee19306825'
    source = subprocess.check_output(['git', 'cat-file', 'blob', blob], cwd=b.ROOT)
    previous = types.ModuleType('d6_previous_embedder')
    exec(compile(source, 'D6/old/embedder.py', 'exec'), previous.__dict__)
    return previous


def paired(out):
    _, sample, digest, prior = inputs()
    old = baseline_module().get_embedder()
    torch, current, info = start(sample, prior)
    # Share the same weights only inside this benchmark. No second model load.
    old._model = current.model
    variants = dict(before=old, after=current)
    result = dict(chunk_digest=digest, threads=torch.get_num_threads(), interop=info['interop'],
                  batch=32, warmup={}, runs=dict(before=[], after=[]))
    ref = None
    for phase, embed in variants.items():
        row, mat = bench.measure(embed, sample, 32, ref, ref is None)
        result['warmup'][phase] = row
        if ref is None:
            if mat is None:
                raise MemoryError
            ref = mat
    for i in range(4):
        for phase in list(variants)[::(-1 if i % 2 else 1)]:
            row, _ = bench.measure(variants[phase], sample, 32, ref)
            row.update(round=i + 1, phase=phase)
            result['runs'][phase].append(row)
    pre = bench.summary(result['runs']['before'], 128)
    post = bench.summary(result['runs']['after'], 128, pre['median'])
    result.update(before=pre, after=post)
    if pre['count'] == post['count'] == 4:
        result['seconds_saved'] = pre['median'] - post['median']
    write(out, 'paired', result)


def report(out):
    def read(name):
        return json.loads((out / (name + '.json')).read_text(encoding='utf8'))

    reuse = {p: read(p + '_reuse') for p in ('before', 'after')}
    before, after = read('before_sample'), read('after_sample')
    full = {p: read(p + '_full') for p in reuse}
    same = all(before[k] == after[k] for k in ('chunk_digest', 'pdf_sha256', 'interop'))
    same &= all(reuse['before'][k] == reuse['after'][k]
                for k in ('torch', 'dtype', 'tokenizer', 'revision'))
    write(out, 'cpu_threads_benchmark', before)
    write(out, 'model_reuse_results', reuse)
    lines = ['# D6 · Prompt 12 · CPU embedding', '',
             'Intel i5-8265U, 4 nhân / 8 luồng, RAM 7,89 GiB, PyTorch ' + reuse['before']['torch']
             + ', inter-op 4, float32, CPU. CUDA không khả dụng.',
             b.DEFAULT_EMBEDDING_MODEL + ' @ ' + reuse['before']['revision'],
             'PDF Marketing 273 trang, 820 chunk (750/120), 384 chiều, normalize, max length 128.',
             'Prompt 11 · median 128 chunk, batch 16 / 32 / 64 lần lượt 8,8046 / 8,1300 / 8,1882 s.',
             '', '## CPU threads · MEASURED', '',
             'Batch 32, cùng 128 vị trí của Prompt 11. Warm-up từng cấu hình, 3 vòng xoay thứ tự,'
             ' một model trong process trước sửa. Chỉ đổi intra-op trong benchmark.',
             '', '|Threads|Các lượt (s)|Median (s)|Chunks/s|ms/chunk|RSS mẫu tối đa (MiB)|Speedup|',
             '|---:|---|---:|---:|---:|---:|---:|']
    for n, stats in before['summary'].items():
        rows = before['runs'][n]
        times = ', '.join(f"{r['seconds']:.4f}" if r['seconds'] else r['status'] for r in rows)
        peak = max(r['sampled_peak_rss'] for r in rows) / bench.MIB
        values = [stats[k] for k in ('median', 'chunks_per_second', 'milliseconds_per_chunk')]
        lines.append(f'|{n}|{times}|' + '|'.join(fmt(v) for v in values)
                     + f"|{peak:.1f}|{fmt(stats['speedup'])}|")
    lines += ['', '## Cold start và reuse', '',
              '|Process|Import torch (s)|Import ST (s)|Load (s)|3 lần 1 chunk (s)|Constructor|',
              '|---|---:|---:|---:|---|---:|']
    for phase, item in reuse.items():
        calls = ', '.join(fmt(r['seconds']) for r in item['requests'])
        lines.append(f"|{phase}|{item['torch_import_s']:.4f}|{item['sentence_transformers_import_s']:.4f}"
                     f"|{item['load_s']:.4f}|{calls}|{item['constructors']}|")
    lines += ['', 'Các lần gọi dùng get_embedder trong cùng process. Đếm constructor thật, không gọi HTTP.'
              ' Mỗi worker có cache riêng. Import ST tách khỏi load, khác cách gộp tại Prompt 11.',
              '', '## Trước và sau · 4 threads', '',
              '|Chunk|Trước (s)|Sau (s)|Tiết kiệm (s)|Speedup|Cải thiện (%)|Chunks/s trước → sau|RSS mẫu MiB trước → sau|',
              '|---:|---:|---:|---:|---:|---:|---|---|']
    metrics = dict(metadata_and_settings_match=same, after_sample=after, full=full)
    for count in (128, 820):
        sets = [d['runs']['4'] for d in (before, after)] if count == 128 else [[r] for r in full.values()]
        pre, post = [bench.summary(rows, count) for rows in sets]
        baseline = pre['median']
        comparison = bench.summary(sets[1], count, baseline)
        saved = baseline - post['median'] if baseline and post['median'] else None
        metrics[count] = dict(before=pre, after=comparison, seconds_saved=saved)
        vals = [baseline, post['median'], saved, comparison['speedup'], comparison['improvement_pct']]
        rates = ' → '.join(fmt(s['chunks_per_second']) for s in (pre, post))
        rss = ' → '.join(fmt(max(r['sampled_peak_rss'] for r in rows) / bench.MIB) for rows in sets)
        lines.append(f'|{count}|' + '|'.join(map(fmt, vals)) + f'|{rates}|{rss}|')
    pair = read('paired')
    metrics['paired'] = pair
    same &= pair['chunk_digest'] == before['chunk_digest']
    metrics['metadata_and_settings_match'] = same
    write(out, 'before_after_metrics', metrics)
    checked = [r for d in (before, after, pair) for rows in d['runs'].values() for r in rows] + [full['after']]
    valid = same and all(r['validation'] == 'PASS' and 'min_cosine' in r for r in checked)
    lines += ['', '128 dùng median 3 lượt, 820 chỉ 1 lượt mỗi process. Chỉ đo warm embed_texts với'
              ' kiểm tra RAM tại biên batch. Validation tách riêng. RSS lấy mẫu có thể bỏ sót đỉnh.'
              ' Đỉnh working set toàn process trước/sau (MiB) '
              + ' / '.join(fmt(r['after']['peak_rss'] / bench.MIB) for r in full.values()) + '.',
              '', '## Tính nhất quán', '',
              'SHA-256 chuỗi có thứ tự gồm thesis, trang, index, nội dung (bỏ UUID ngẫu nhiên),'
              f' PDF và cấu hình khớp = {same}. Validation tổng hợp = {valid}.',
              'So sánh theo vị trí với warm-up 4 threads trước sửa và full trước sửa.'
              ' Cho phép sai số float32 1e-5 cho norm, 1 − cosine và từng thành phần.']
    if valid:
        lines.append(f"Cosine nhỏ nhất {min(r['min_cosine'] for r in checked):.16g}, "
                     f"max abs diff {max(r['max_abs_diff'] for r in checked):.6g}, "
                     f"max norm error {max(r['max_norm_error'] for r in checked):.6g}.")
    lines += ['', '## Đối chứng trên cùng model warm', '',
              '4 cặp AB, BA, AB, BA. A dùng embedder từ HEAD d95b29f, B dùng bản sửa.'
              ' Cùng trọng số trong RAM, 4 threads, 128 chunk. Warm-up riêng mỗi bên.',
              '', '|Bản|4 lượt (s)|Median (s)|Chunks/s|RSS mẫu tối đa (MiB)|',
              '|---|---|---:|---:|---:|']
    for phase, rows in pair['runs'].items():
        times = ', '.join(fmt(r['seconds']) for r in rows)
        peak = max(r['sampled_peak_rss'] for r in rows) / bench.MIB
        lines.append(f"|{phase}|{times}|{fmt(pair[phase]['median'])}|"
                     f"{fmt(pair[phase]['chunks_per_second'])}|{peak:.1f}|")
    lines += ['', f"Tiết kiệm {fmt(pair.get('seconds_saved'))} s, speedup {fmt(pair['after']['speedup'])}×,"
              f" cải thiện {fmt(pair['after']['improvement_pct'])}%.",
              'Mỗi cặp so vector theo vị trí với warm-up A. Sai số tổng hợp phía trên bao gồm đối chứng.',
              '', '## Phạm vi', '',
              'Chưa đo Gemini, DomainContext thực, database và tổng ingest. Không suy ra tốc độ end-to-end.'
              ' Không kiểm soát được tải nền, nhiệt độ CPU hoặc file cache của Windows.']
    return lines


def fmt(value):
    return 'NOT MEASURED' if value is None else f'{value:.4f}'


def save_report(out, notes=''):
    lines = report(out)
    with (out / 'optimization_report.md').open('x', encoding='utf8') as f:
        f.write('\n'.join(lines) + '\n' + notes)


if __name__ == '__main__':
    main()

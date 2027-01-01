"""Local RAG stage profiling. Never connects to a provider or database."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import statistics
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
# Restrict model resolution to the existing cache before importing model libraries.
os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['TRANSFORMERS_OFFLINE'] = '1'
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
sys.dont_write_bytecode = True

from app.rag.chunker import chunk_pages
from app.rag.pdf_parser import parse_pdf
from app.rag.embedder import DEFAULT_EMBEDDING_MODEL, MODEL_REVISION, LocalEmbedder
from app.rag.pipeline import _validate_chunks_and_embeddings


def timed(fn, *args, **kwargs):
    start = time.perf_counter()
    value = fn(*args, **kwargs)
    return value, time.perf_counter() - start


def throughput(count, seconds):
    return {'chunks_per_second': count / seconds if seconds > 0 else None,
            'milliseconds_per_chunk': seconds * 1000 / count if count > 0 else None}


def sample_indices(total, count):
    if total <= 0 or count <= 0:
        return []
    n = min(total, count)
    if n == 1:
        return [0]
    return [i * (total - 1) // (n - 1) for i in range(n)]


def memory():
    try:
        import psutil
        return {'available_bytes': psutil.virtual_memory().available,
                'process_rss_bytes': psutil.Process().memory_info().rss}
    except ImportError:
        return {'available_bytes': None, 'process_rss_bytes': None}


def hardware():
    cpu = platform.processor()
    if sys.platform == 'win32':
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                r'HARDWARE\DESCRIPTION\System\CentralProcessor\0') as key:
                cpu = winreg.QueryValueEx(key, 'ProcessorNameString')[0].strip()
        except OSError:
            pass
    try:
        import psutil
        return {'cpu': cpu, 'physical_cores': psutil.cpu_count(logical=False),
                'logical_processors': psutil.cpu_count(),
                'total_ram_bytes': psutil.virtual_memory().total}
    except ImportError:
        return {'cpu': cpu, 'physical_cores': None, 'logical_processors': os.cpu_count(),
                'total_ram_bytes': None}


def cached_revision():
    try:
        from huggingface_hub import try_to_load_from_cache
        entry = try_to_load_from_cache(DEFAULT_EMBEDDING_MODEL, 'modules.json', revision=MODEL_REVISION)
        if isinstance(entry, str):
            return Path(entry).parent.name
    except ImportError:
        pass
    return None


def validate_vectors(chunks, vectors):
    _validate_chunks_and_embeddings(chunks, vectors)
    return len(vectors)


def version(package):
    try:
        return importlib.metadata.version(package)
    except importlib.metadata.PackageNotFoundError:
        return None


def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def stage(seconds=None, status='NOT MEASURED', **extra):
    return dict(seconds=seconds, status=status, **extra)


def measured(seconds, **extra):
    return stage(seconds, 'MEASURED', **extra)


def profile(pdf, count=128, full=False, repeats=1, min_ram_gib=1.5):
    pdf = Path(pdf)
    if not pdf.is_file():
        raise FileNotFoundError('PDF not found')
    if pdf.stat().st_size == 0:
        raise ValueError('PDF is empty')
    if count < 1 or repeats < 1 or min_ram_gib < 0:
        raise ValueError('Invalid benchmark parameters')
    stages = {k: stage() for k in ('parsing_preprocessing', 'chunking', 'model_init',
              'first_inference', 'warm_inference', 'validation', 'domain_context', 'database_upsert')}
    runs = []
    pages = chunks = None
    for _ in range(repeats):
        pages, parse_sec = timed(parse_pdf, pdf)
        chunks, chunk_sec = timed(chunk_pages, pages, str(uuid.UUID(int=1)),
                                 chunk_size=750, chunk_overlap=120)
        runs.append((parse_sec, chunk_sec))
    if not chunks:
        raise ValueError('PDF has no chunks')
    for i, key in enumerate(('parsing_preprocessing', 'chunking')):
        values = [r[i] for r in runs]
        stages[key] = measured(statistics.median(values), runs=repeats,
                               min_seconds=min(values), max_seconds=max(values))
    lengths = [len(c.content) for c in chunks]
    result = {'pdf_sha256': sha256(pdf), 'pages': len(pages),
              'pages_with_text': sum(bool(p.text.strip()) for p in pages),
              'characters': sum(len(p.text) for p in pages), 'chunks': len(chunks),
              'pages_with_chunks': len({c.page_number for c in chunks}),
              'chunks_per_page': len(chunks) / len(pages),
              'chunk_length': {'mean': statistics.mean(lengths), 'min': min(lengths), 'max': max(lengths)},
              'empty_chunks': sum(not c.content.strip() for c in chunks),
              'invalid_pages': sum(not 1 <= c.page_number <= len(pages) for c in chunks),
              'settings': {'model': DEFAULT_EMBEDDING_MODEL, 'dimension': 384, 'chunk_size': 750,
                           'overlap': 120, 'batch_size': 32, 'normalize': True, 'top_k': 4},
              'versions': {p: version(p) for p in ('torch', 'sentence-transformers', 'transformers', 'pypdf', 'PyMuPDF')},
              'python': sys.version.split()[0], 'hardware': hardware(),
              'model_cache_revision': cached_revision(), 'stages': stages, 'memory_before_model': memory(),
              'scope': 'full' if full else 'sample', 'notes': []}
    available = result['memory_before_model']['available_bytes']
    if available is None or available < min_ram_gib * 2**30:
        result['notes'].append('Model skipped: available RAM below threshold or unavailable.')
    else:
        # Check cache without downloading, and time the actual lazy load separately.
        try:
            from huggingface_hub import try_to_load_from_cache
            if not isinstance(try_to_load_from_cache(DEFAULT_EMBEDDING_MODEL, 'modules.json', revision=MODEL_REVISION), str):
                raise FileNotFoundError('Model cache unavailable')
            embedder, object_sec = timed(LocalEmbedder, model_name=DEFAULT_EMBEDDING_MODEL)
            result['embedder_object_seconds'] = object_sec
            model, init_sec = timed(lambda: embedder.model)
            stages['model_init'] = measured(init_sec, kind='actual lazy model load; process already warm')
            result['device'] = str(model.device)
            result['max_sequence_length'] = model.max_seq_length
            import torch
            result['torch_threads'] = torch.get_num_threads()
            result['torch_interop_threads'] = torch.get_num_interop_threads()
            result['cuda_available'] = torch.cuda.is_available()
            first, first_sec = timed(embedder.embed_texts, [chunks[0].content])
            stages['first_inference'] = measured(first_sec, count=1)
            validate_vectors(chunks[:1], first)
            del first
            indices = list(range(len(chunks))) if full else sample_indices(len(chunks), count)
            selected = [chunks[i] for i in indices]
            vectors, infer_sec = timed(embedder.embed_texts, [c.content for c in selected])
            stages['warm_inference'] = measured(infer_sec, count=len(selected), **throughput(len(selected), infer_sec))
            valid, validate_sec = timed(validate_vectors, selected, vectors)
            stages['validation'] = measured(validate_sec, valid_vectors=valid)
            result['memory_after_model'] = memory()
        except (ImportError, OSError, RuntimeError, ValueError) as exc:
            result['notes'].append('Embedding measurement incomplete: ' + type(exc).__name__)
    result['measured_stage_seconds'] = sum(s['seconds'] for s in stages.values() if s['seconds'] is not None)
    total = result['measured_stage_seconds']
    result['measured_stage_percent'] = {
        k: 100 * s['seconds'] / total if s['seconds'] is not None and total > 0 else None
        for k, s in stages.items()
    }
    return result


def write_reports(result, output):
    output = Path(output).resolve()
    if output == ROOT or ROOT in output.parents:
        raise ValueError('Reports must be outside the repository')
    output.mkdir(parents=True, exist_ok=True)
    paths = [output / 'baseline_metrics.json', output / 'baseline_report.md']
    if any(p.exists() for p in paths):
        raise FileExistsError('Report already exists; choose a new output directory')
    rows = ['# RAG local baseline', '', '| Stage | Seconds | Status |', '|---|---:|---|']
    for name, item in result['stages'].items():
        seconds = '—' if item['seconds'] is None else f"{item['seconds']:.6f}"
        rows.append(f"| {name} | {seconds} | {item['status']} |")
    rows += ['', f"Pages: {result['pages']}; chunks: {result['chunks']}; scope: {result['scope']}",
             '', f"Hardware: {result.get('hardware', 'not recorded')}",
             f"Memory before model: {result.get('memory_before_model', 'not recorded')}",
             f"Cached revision: {result.get('model_cache_revision')}",
             f"Characters: {result.get('characters')}; chunk lengths: {result.get('chunk_length')}",
             f"Measured stage sum: {result.get('measured_stage_seconds')} seconds (partial baseline)",
             '', *result['notes'], '', 'No end-to-end measurement. No provider or database calls.']
    with paths[0].open('x', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2, allow_nan=False)
    with paths[1].open('x', encoding='utf-8') as f:
        f.write('\n'.join(rows) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pdf', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--sample', type=int, default=128)
    parser.add_argument('--repeats', type=int, default=1)
    parser.add_argument('--full', action='store_true')
    parser.add_argument('--min-ram-gib', type=float, default=1.5)
    args = parser.parse_args()
    result = profile(args.pdf, args.sample, args.full, args.repeats, args.min_ram_gib)
    write_reports(result, args.output)
    print(json.dumps({'pages': result['pages'], 'chunks': result['chunks'],
                      'stages': result['stages'], 'notes': result['notes']}, indent=2))


if __name__ == '__main__':
    main()

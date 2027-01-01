"""Offline A/B comparison. Production stays unchanged. Run from ai-service/."""
import argparse
import hashlib
import json
import os
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))


def grouped(encoder, texts):
    """Use the original encoder with contiguous length buckets, restore positions."""
    if len(texts) < 64:
        return encoder.embed_texts(texts, batch_size=32)
    model = encoder.model
    limit = model.max_seq_length
    # Lengths only affect batching. The original model always tokenizes its actual inputs.
    encoded = model.tokenizer(texts, truncation=True, max_length=limit,
                              padding=False, return_attention_mask=False)
    sizes = [len(item) for item in encoded["input_ids"]]
    if len(sizes) != len(texts):
        raise ValueError("Tokenizer count mismatch")
    order = sorted(range(len(texts)), key=sizes.__getitem__)
    result = [None] * len(texts)
    # Avoid disrupting the full-length tail. Split off short batches only.
    position = 0
    while position < len(order):
        end = min(position + 32, len(order))
        if sizes[order[end - 1]] >= limit:
            end = len(order)
        indices = order[position:end]
        vectors = encoder.embed_texts([texts[i] for i in indices], batch_size=32)
        for i, vec in zip(indices, vectors, strict=True):
            result[i] = vec
        position = end
    return result


def validate(a, b):
    import numpy as np
    a, b = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    if a.ndim != 2 or a.shape != b.shape or a.shape[1] != 384:
        raise ValueError("Shape mismatch")
    for mat in (a, b):
        if not np.isfinite(mat).all() or not np.allclose(np.linalg.norm(mat, axis=1), 1, rtol=0, atol=1e-5):
            raise ValueError("Invalid vector")
    cosine = (a*b).sum(axis=1) / (np.linalg.norm(a, axis=1)*np.linalg.norm(b, axis=1))
    diff = float(np.abs(a-b).max())
    if diff > 1e-5 or cosine.min() < 1-1e-5:
        raise ValueError("Vector parity failed")
    return dict(max_diff=diff, min_cosine=float(cosine.min()))


def main():
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--pairs", type=int, default=4, choices=[2, 4, 6, 8])
    args = parser.parse_args()
    if args.out.exists():
        parser.error("Choose a new output path")
    from app.rag.pdf_parser import parse_pdf
    from app.rag.chunker import chunk_pages
    from app.rag.embedder import get_embedder, DEFAULT_EMBEDDING_MODEL
    from uuid import uuid4
    pages = parse_pdf(args.pdf)
    texts = [x.content for x in chunk_pages(pages=pages, thesis_id=str(uuid4()),
                                            chunk_size=750, chunk_overlap=120)]
    if (len(pages), len(texts)) != (273, 820):
        raise ValueError("Different corpus. Check parser and PDF.")
    encoder = get_embedder()
    if encoder.model_name != DEFAULT_EMBEDDING_MODEL or encoder.model.max_seq_length != 128:
        raise ValueError("Unexpected model or length")
    import torch
    if encoder.model.device.type != "cpu":
        raise ValueError("Expected CPU")
    rows = []
    def run(key):
        start = time.perf_counter()
        output = encoder.embed_texts(texts, batch_size=32) if key == "A" else grouped(encoder, texts)
        return time.perf_counter() - start, output
    encoder.embed_texts(texts[:32], batch_size=32)
    for i in range(args.pairs):
        order = "AB" if i % 2 == 0 else "BA"
        measured = {k: run(k) for k in order}
        check = validate(measured["A"][1], measured["B"][1])
        row = dict(order=order, A=measured["A"][0], B=measured["B"][0], **check)
        rows.append(row)
        print(row, flush=True)
        del measured
    wins = sum(r["B"] < r["A"] for r in rows)
    change = statistics.median(100*(1-r["B"]/r["A"]) for r in rows)
    report = dict(pdf_sha256=hashlib.sha256(args.pdf.read_bytes()).hexdigest(),
                  chunks=len(texts), model=encoder.model_name, threads=torch.get_num_threads(),
                  torch=str(torch.__version__), batch=32, pairs=rows, wins=wins,
                  median_paired_gain_percent=change,
                  candidate_for_review=len(rows)>=4 and wins>=.75*len(rows) and change>=5)
    args.out.parent.mkdir(exist_ok=True, parents=True)
    with args.out.open("x", encoding="utf8") as f:
        json.dump(report, f, indent=2)
    print("B wins:", wins, "median paired gain (%):", change)


if __name__ == "__main__":
    main()

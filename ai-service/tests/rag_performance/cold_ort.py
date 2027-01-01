"""Fresh-process cold starts, with a 32-chunk parity probe and no persisted vectors."""
import json
import multiprocessing
import sys
from pathlib import Path
from time import perf_counter

from benchmark_ort import bench, exp, session, validate, wait_for_memory
from export_minilm import MODEL, REVISION


def worker(pipe, folder, backend, texts, level, threads):
    import numpy as np
    before = wait_for_memory(144, 2800)
    start = perf_counter()
    import torch
    torch.set_num_threads(4)
    imported = perf_counter()
    wait_for_memory(80, 2300)
    ready = perf_counter()
    if backend == "A":
        embedder = exp.module.LocalEmbedder(MODEL)
        model = embedder.model
        assert str(model.device) == "cpu" and model.max_seq_length == 128
    else:
        from huggingface_hub import try_to_load_from_cache
        from transformers import AutoTokenizer
        from sentence_transformers.sentence_transformer.modules.pooling import Pooling
        root = Path(try_to_load_from_cache(MODEL, "tokenizer.json", revision=REVISION)).parent
        assert root.name == REVISION
        tokenizer = AutoTokenizer.from_pretrained(str(root), local_files_only=True)
        pool = Pooling.load(str(root), subfolder="1_Pooling", local_files_only=True).eval()
        engine = session(folder / "encoder.onnx", level, threads)
    loaded = perf_counter()
    bench.guard(bench.snapshot(), 32)
    with torch.inference_mode():
        if backend == "A":
            vectors = embedder.embed_texts(texts)
        else:
            inputs = tokenizer(texts, padding=True, truncation="longest_first",
                               max_length=128, return_tensors="pt")
            ids = inputs["input_ids"]
            types = inputs.get("token_type_ids", torch.zeros_like(ids))
            result, = engine.run(None, dict(input_ids=ids.numpy(), token_type_ids=types.numpy(),
                                            attention_mask=inputs["attention_mask"].numpy()))
            inputs["token_embeddings"] = torch.from_numpy(result)
            matrix = pool(inputs)["sentence_embedding"]
            vectors = torch.nn.functional.normalize(matrix, p=2, dim=1).tolist()
    stop = perf_counter()
    stats = dict(before=before, after=bench.snapshot(), torch_s=imported-start,
                 init_s=loaded-ready, import_and_init_s=loaded-ready+imported-start,
                 first_batch_s=stop-loaded)
    pipe.send((stats, np.asarray(vectors)))
    pipe.close()


def main(folder, out):
    config = json.loads((out/"selected.json").read_text())
    _, sample, _, _ = exp.inputs()
    texts = [c.content for c in sample[:32]]
    details, vectors = {}, {}
    for key in "AB":
        reader, writer = multiprocessing.Pipe(False)
        child = multiprocessing.Process(target=worker, args=(
            writer, folder, key, texts, config["level"], config["threads"]))
        child.start()
        writer.close()
        with reader:
            details[key], vectors[key] = reader.recv()
        child.join()
        if child.exitcode:
            raise RuntimeError("Cold worker failed")
        print(key, details[key], flush=True)
    details["first_batch_parity"] = validate(vectors["A"], vectors["B"])
    exp.write(out, "cold", details)


if __name__ == "__main__":
    root = Path(sys.argv[1])
    main(root, root/sys.argv[2])

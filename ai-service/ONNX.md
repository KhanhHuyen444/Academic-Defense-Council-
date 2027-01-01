# Embedding CPU FP32 cho RAG

Chạy PowerShell từ thư mục `ai-service`. Mặc định là PyTorch. Dịch vụ không tải model, không export và không tự chuyển backend khi xử lý request. Mọi worker phải được cấp cache Hugging Face của `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, revision `e8f8c211226b894fcb81acc59f3b34ba3efd5f42`. Bản ONNX dùng tokenizer và cấu hình mean pooling từ cache đó, không nạp trọng số encoder PyTorch.

## Cài đặt và cấp artifact

Dùng môi trường Python riêng cho triển khai ONNX. Đã thử trên Windows x64, Python 3.13 và PyTorch CPU. Nếu chỉ dùng PyTorch, cài `requirements.txt` như cũ.

```powershell
python -m pip install -r requirements-onnx.txt
```

Trên máy chuẩn bị được phép tải model, dùng lệnh sau nếu chưa có snapshot. Chạy cùng tài khoản và cùng cache với bước export. Với máy offline, cấp sẵn snapshot này qua cache Hugging Face, giữ cả các tệp mà liên kết trong snapshot trỏ tới.

```powershell
python -c "from huggingface_hub import snapshot_download; from app.rag.embedder import DEFAULT_EMBEDDING_MODEL, MODEL_REVISION; print(snapshot_download(DEFAULT_EMBEDDING_MODEL, revision=MODEL_REVISION, allow_patterns=['*.json','*.txt','*.model','model.safetensors']))"
```

Kiểm tra SHA-256 của model.safetensors phải bằng hằng SOURCE trong app/rag/onnx_encoder.py. Dùng Python 3.13 x64, NumPy và PyTorch CPU cùng phiên bản với môi trường đo khi cần tái lập. Chạy export với kiểm tra assert được bật.

Đặt `encoder.onnx`, `weights.bin` và `export.json` cùng một thư mục chỉ đọc nằm ngoài repo. Graph tham chiếu tên tương đối `weights.bin`. Không đổi tên hoặc thay file khi dịch vụ đang chạy. Bản xuất Prompt 12C đã có đủ ba file.

Nếu cần tái xuất, chạy riêng trên máy có cache đầy đủ. Dùng môi trường build với các dependency trên và thư mục đầu ra mới.

```powershell
python -m pip install onnx==1.24.0 ml_dtypes==0.7.0 psutil
$bundle = Join-Path $env:LOCALAPPDATA 'D6Models\minilm-fp32'
New-Item -ItemType Directory -Path $bundle -ErrorAction Stop
python -B tests/rag_performance/export_minilm.py $bundle
```

## Bật và kiểm tra

Thay giá trị `$bundle` bằng thư mục artifact đã cấp nếu không tự export. Cấu hình thuộc process sẽ khởi động dịch vụ.

```powershell
$env:EMBEDDING_ONNX_DIR = $bundle
$env:EMBEDDING_BACKEND = 'onnx'
$env:EMBEDDING_ONNX_INTRA_OP_THREADS = '4'
python -B -c "from app.rag.embedder import get_embedder; e=get_embedder(); print(e.model.session.get_providers(), len(e.embed_query('Kiểm tra')))"
```

Kết quả cần có `CPUExecutionProvider` và 384. Runtime kiểm tra metadata, SHA-256 đã ghim trong `app/rag/onnx_encoder.py`, kiểu và kích thước I/O. Khi hash không khớp, kiểm tra nguồn và phiên bản công cụ export. Không cập nhật hash chỉ để bỏ qua lỗi. Graph dùng opset 20 và `com.microsoft.Attention`. Không cần package `onnx` trên máy chỉ chạy inference.

Có thể bỏ biến intra-op để dùng mặc định ORT hoặc đặt số nguyên dương không vượt quá số CPU logic. Inter-op bằng 1. Giá trị 4 là cấu hình thử nghiệm trên i5-8265U. Khởi động lại process dịch vụ sau khi đổi cấu hình. Để quay về PyTorch, đặt `$env:EMBEDDING_BACKEND = 'pytorch'` rồi khởi động lại với cache trọng số gốc.

## Đối chứng offline trên Windows

Cài psutil trong môi trường benchmark. Có thể đặt `$env:D6_DATA_DIR` trỏ tới thư mục dữ liệu bên ngoài repo (mặc định C:/RAG_Data). Cần DoAn_Marketing_ML_273tr_test.pdf ở thư mục này và embedding_baseline.json, batch_benchmark.json trong D6_Performance/run_fe2ae9a54c bên dưới. Chỉ cần các tệp này để tái đo, không cần để export hoặc chạy dịch vụ.

Cần cả hai backend, `psutil`, PDF Marketing và baseline Prompt 11 theo bố trí dữ liệu cục bộ của `tests/rag_performance/benchmark_threads.py`. Chọn thư mục kết quả mới ngoài repo.

```powershell
$out = Join-Path $env:TEMP ("d6-ort-" + [guid]::NewGuid())
python -B tests/rag_performance/benchmark_production.py $bundle $out --threads 4
```

Chương trình giữ hai worker để đo AB/BA tuần tự. Kiểm tra các file `summary_*.json`, `pair_*.json`, `environment.json` và `queries.json`. So khớp cả top 4 ONNX trên tài liệu PyTorch. Không gọi DB hay Gemini.

Mỗi worker dịch vụ có một instance mặc định, phiên ORT và thread pool riêng. Bắt đầu từ một worker, theo dõi RAM, commit và tải CPU trước khi tăng số worker. Không suy ra sức tải nhiều request từ benchmark tuần tự. Không đưa bộ artifact, cache hay kết quả đo vào Git.

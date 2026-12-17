"""Tải các mô hình về một lần. Lần tạo giọng có thể chạy ngoại tuyến."""
from huggingface_hub import snapshot_download

snapshot_download("csukuangfj2/sherpa-onnx-zipformer-vi-30M-int8-2026-02-09",
                  revision="83e140db6d23fbb8480fd5fb868f74ab80e7092c",
                  allow_patterns=["*.onnx", "tokens.txt", "README.md"],
                  local_dir="asr30")
snapshot_download("Systran/faster-whisper-small",
                  revision="536b0662742c02347bc0e980a01041f333bce120",
                  allow_patterns=["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"],
                  local_dir="whisper-small")

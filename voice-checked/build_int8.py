"""Tạo bản INT8 thử nghiệm chỉ cho các phép nhân ma trận cố định của vector_estimator."""
from pathlib import Path
import os
from huggingface_hub import hf_hub_download
from onnxruntime.quantization import quantize_dynamic, QuantType
dest=Path("nano-int8")
dest.mkdir(exist_ok=True)
for name in ("text_encoder.onnx","duration_predictor.onnx","codec_decoder.onnx","constants.npz","config.json","vector_estimator.onnx"):
    src=Path(hf_hub_download("pnnbao-ump/VieNeu-TTS-v3-Nano",name,revision="58743fbdfbc6675cfdbe7b6f6d75489660cb16d9"))
    target=dest/name
    if name=="vector_estimator.onnx":
        quantize_dynamic(str(src),str(target),weight_type=QuantType.QInt8,op_types_to_quantize=["MatMul","Gemm"],per_channel=True)
        print("Vector estimator, original / INT8 (MB):",src.stat().st_size/1e6,target.stat().st_size/1e6)
    elif not target.exists():
        target.symlink_to(os.path.relpath(src,dest))

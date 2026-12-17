#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
input="$(realpath "${1:-$here/vieneu-worker/sample.json}")"
output="$(realpath -m "${2:-$here/outputs}")"
cd "$here"
py="${VOICE_PYTHON:-$here/.venv/bin/python}"
if [[ ! -x "$py" ]]; then
  python3.12 -m venv .venv
  "$py" -m pip install -r requirements.txt
fi
if [[ ! -s nano-int8/vector_estimator.onnx ]]; then "$py" build_int8.py; fi
if [[ ! -s asr30/encoder.int8.onnx || ! -s whisper-small/model.bin ]]; then "$py" get_models.py; fi
export HF_HUB_OFFLINE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
exec "$py" voice.py --request "$input" --output "$output"

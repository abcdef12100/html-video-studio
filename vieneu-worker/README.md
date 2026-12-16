# VieNeu voice worker

Independent wrapper for [VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS), CPU v3 Turbo, WAV and MP3.

This public development branch contains only source code and a fixed non-sensitive test sentence. Never upload personal text, cloned voices, tokens, or confidential audio here.

The hosted GitHub Actions workflow is only a software smoke test. Test audio is downloadable as a workflow artifact. Production synthesis should run on a separately provisioned worker with a private output repository or private storage; this connection is not configured yet.

Local use (Python 3.11 and ffmpeg required):
```sh
python -m pip install vieneu
python vieneu-worker/voice.py --request vieneu-worker/sample.json --output outputs/test
```

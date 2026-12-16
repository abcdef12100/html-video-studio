# VieNeu worker — verified operating notes

## Reuse before rebuilding
- This branch already contains a working CPU VieNeu v3 Turbo smoke test. Do not recreate it or install unpinned versions.
- Entry point: `vieneu-worker/voice.py`; input example: `vieneu-worker/sample.json`.
- Known-good dependency combination from run 49834705275: Python 3.11, vieneu==3.8.7, tokenizers==0.22.2, FFmpeg.
- The model cache is approximately 327 MB. Existing workflow cache key: `vieneu-v3turbo-smoke-v1`.
- Public hosted Actions is for development/testing, not a general production voice service.
- Never put private text, audio, voice references or secrets on the public branch.

## Verified result
- Workflow: `.github/workflows/vieneu-smoke.yml`.
- Successful run: https://github.com/abcdef12100/html-video-studio/actions/runs/49834705275
- Test WAV: 2.56 seconds; artifact also contained MP3. Artifact retention is 7 days, not permanent.
- Approximately 67 seconds from job setup to artifact upload on the successful cold run. The synthesis step included model loading; no measured 60-second audio benchmark yet.
- Failures resolved: tokenizers 1.0 API incompatibility; missing FFmpeg. Artifact upload now runs even on failure.

## Not yet delivered
- A prebuilt, portable, checksummed runtime on Releases (verify redistribution licenses and portability before publishing).
- Warm/batch speed benchmarks.
- Production worker and authenticated private result storage.
- Do not describe these as complete or assume that other agents have received this document.

## Handoff convention
Record only verified reusable facts, source/run evidence, constraints, open issues and next action; update on a real change. Keep private operational coordination in the designated private shared knowledge store. No raw chat dumps or tokens.

# Vietnamese voice generation

Muse, Antigravity and other agents can use the same command on the vieneu-voice-worker branch of abcdef12100/html-video-studio. Use Linux x86-64 with VNNI and Python 3.12. Allow downloads on first use.

From the repository root run `bash voice-checked/run.sh /absolute/input.json /absolute/output-dir`. Omit both arguments for a public sample. Input is a JSON object with text or scenes containing text and optional pause in seconds. Use Minh Quân by default. Keep private data and generated files outside Git.

Require exit code 0 and status.json status completed. Resolve the MP3 under the output directory using folder and mp3 from status.json. Code 2 means needs_review. Inspect report.json and listen to the flagged sections. Never publish an unverified take. See voice-checked/README.md for setup and limitations.

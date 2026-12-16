# HTML Video Studio — Não AI × Tay Chân GitHub

Cloud-native, zero-dependency HTML5-to-MP4 rendering pipeline powered by GitHub Actions, Native Chrome DevTools Protocol (CDP), FFmpeg, GitHub Pages, and GitHub Releases.

## Live Links

- **Interactive Studio & Benchmark (GitHub Pages):** https://abcdef12100.github.io/html-video-studio/
- **Latest Full HD MP4 (GitHub Releases CDN):** https://github.com/abcdef12100/html-video-studio/releases/latest/download/demo-turbo.mp4

## Architecture (0 `npm install` • 0% Local CPU)

- `scene.html`: Self-contained `1080×1920` 5-act cinema HTML5 demo with pure-JS 3D perspective geodesic core, deterministic seeded particle field, SVG energy-packet pipeline, 36-band 120 BPM visualizer, and frame-exact `window.__renderFrame(frame, fps, totalFrames)` hook.
- `audio.mjs`: Pure Node.js 48kHz stereo PCM synthesizer generating beat-synced 120 BPM chords, sub-bass, kick, hi-hats, and act-transition chimes (`audio.wav`).
- `render.mjs`: Zero-dependency multi-worker renderer using Node 22+ built-in `WebSocket` and `fetch` to drive parallel `--headless=new` Chrome instances over CDP and pipe MJPEG frames directly into `ffmpeg` H.264 chunks. Supports distributed `SHARD_INDEX` / `SHARD_TOTAL` sharding across matrix runners.
- `.github/workflows/render.yml`: Supports `fast` (1× 4-vCPU multi-worker runner), `matrix` (4 parallel runners = 16 Chrome workers), and `benchmark` (runs both head-to-head), generates a 2×2 `storyboard.jpg`, runs `ffprobe` + `blackdetect` QC, writes `$GITHUB_STEP_SUMMARY`, publishes GitHub Releases, and deploys GitHub Pages.
- `index.html`: Interactive GitHub Pages dashboard with live timeline scrubbing, video player, storyboard preview, and real-time `benchmark.json` viewer.
- `studio.sh`: One-command controller (`push`, `render`, `status`).

## Quick Usage

```bash
# Trigger head-to-head benchmark (Single 4-Core vs 4-Runner Matrix)
./studio.sh render benchmark 15

# Fast single-runner render with custom title/subtitle
./studio.sh render fast 15 "TIÊU ĐỀ MỚI" "Render tự động trên GitHub"

# Check recent runs and live URLs
./studio.sh status
```

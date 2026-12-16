# HTML Video Studio

Render animated HTML/CSS/Canvas scenes deterministically into `output.mp4` (H.264) on GitHub Actions (`ubuntu-latest`) with zero local rendering load.

## Files

- `scene.html`: Self-contained `720x1280` vertical animated scene exposing `window.__renderFrame(frame, fps, totalFrames)`. Supports `?title=...&subtitle=...` URL parameters and live browser preview.
- `render.mjs`: Headless Chromium frame driver (`playwright-core`) piping deterministic PNG frames into `ffmpeg` (`libx264`, `yuv420p`) and saving the midpoint frame as `preview.png`.
- `.github/workflows/render.yml`: GitHub Actions workflow triggered on `push` to `main` or manually via `workflow_dispatch`.

## Manual Trigger (`workflow_dispatch`)

```bash
gh workflow run render.yml \
  --repo abcdef12100/html-video-studio \
  -f title="VIDEO TEST" \
  -f subtitle="Render trên GitHub Actions" \
  -f duration="5" \
  -f fps="30"
```

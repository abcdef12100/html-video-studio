#!/usr/bin/env bash
set -euo pipefail

REPO="abcdef12100/html-video-studio"
PAGES_URL="https://abcdef12100.github.io/html-video-studio/"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'EOF'
Usage:
  ./studio.sh push
  ./studio.sh render [mode=fast|benchmark|matrix] [duration=15] [title] [subtitle]
  ./studio.sh status
EOF
}

cmd_push() {
  local msg="${1:-Update HTML Video Studio}"
  git add -A
  if ! git diff --cached --quiet; then
    git commit -m "$msg"
    git push origin main
  else
    echo "Nothing new to commit; local matches main."
  fi
}

cmd_render() {
  local mode="${1:-fast}"
  local duration="${2:-15}"
  local title="${3:-NÃO AI × TAY CHÂN GITHUB}"
  local subtitle="${4:-Biến Code HTML thành Video Full HD trên Cloud}"

  # Push local changes with [skip ci] so only our explicit workflow_dispatch runs
  cmd_push "Update studio before render [skip ci]"

  local before_id
  before_id="$(gh run list --repo "$REPO" --workflow render.yml --limit 1 --json databaseId --jq '.[0].databaseId // 0')"

  echo "Dispatching render.yml (mode=$mode, duration=${duration}s)..."
  gh workflow run render.yml \
    --repo "$REPO" \
    --ref main \
    -f mode="$mode" \
    -f duration="$duration" \
    -f title="$title" \
    -f subtitle="$subtitle"

  local run_id=""
  for _ in $(seq 1 15); do
    run_id="$(gh run list --repo "$REPO" --workflow render.yml --event workflow_dispatch --limit 1 --json databaseId --jq '.[0].databaseId // ""')"
    if [ -n "$run_id" ] && [ "$run_id" != "$before_id" ]; then
      break
    fi
    sleep 2
  done

  if [ -z "$run_id" ] || [ "$run_id" = "$before_id" ]; then
    echo "Could not locate newly triggered run ID." >&2
    exit 1
  fi

  echo "Watching Actions Run #$run_id: https://github.com/$REPO/actions/runs/$run_id"
  gh run watch "$run_id" --repo "$REPO" --interval 5 --exit-status

  mkdir -p out
  gh release download --repo "$REPO" -p "*" -D out --clobber
  echo ""
  echo "=== Render Complete ==="
  ls -lh out/
  echo "GitHub Pages: $PAGES_URL"
  echo "Direct MP4:   https://github.com/$REPO/releases/latest/download/demo-turbo.mp4"
  if [ -f out/benchmark.json ]; then
    cat out/benchmark.json
  fi
}

cmd_status() {
  echo "=== Recent Runs ($REPO) ==="
  gh run list --repo "$REPO" --limit 5
  echo ""
  echo "=== Latest Release ==="
  gh release view --repo "$REPO" --json tagName,url,publishedAt 2>/dev/null || echo "No releases yet."
  echo "GitHub Pages: $PAGES_URL"
}

subcmd="${1:-}"
shift || true
case "$subcmd" in
  push) cmd_push "$@" ;;
  render) cmd_render "$@" ;;
  status) cmd_status ;;
  *) usage; exit 1 ;;
esac

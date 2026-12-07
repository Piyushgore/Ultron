#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
STATE_DIR="${ULTRON_AGENT_STATE_DIR:-$HOME/.ultron-agent}"

echo "==> Preparing ULTRON Local Computer Agent in $STATE_DIR (user: $(whoami))"
if [ "$(id -u)" -eq 0 ]; then
  echo "ERROR: Do not run as root. Run as your logged-in desktop user." >&2
  exit 1
fi

mkdir -p "$STATE_DIR" "$STATE_DIR/browser-profile"
chmod 700 "$STATE_DIR" "$STATE_DIR/browser-profile"

if [ ! -f "$STATE_DIR/config.json" ]; then
  cp "$SCRIPT_DIR/config.template.json" "$STATE_DIR/config.json"
  chmod 600 "$STATE_DIR/config.json"
  echo "==> Created $STATE_DIR/config.json (edit backendUrl and agentToken before starting)"
else
  chmod 600 "$STATE_DIR/config.json"
  echo "==> Keeping existing $STATE_DIR/config.json"
fi

echo "==> Building agent TypeScript bundle..."
cd "$REPO_ROOT"
npm run agent:build

echo "==> Checking system and runtime dependencies (no system packages will be installed automatically)..."
node -r "$REPO_ROOT/tests/alias-loader.cjs" "$REPO_ROOT/.agent-dist/agent/cli.js" check-deps || true

echo ""
echo "If any dependency above shows ok: false, install it manually:"
echo "  - Playwright browser binary (if not installed): npx playwright install chromium"
echo "  - Python packages in venv ($STATE_DIR/venv): $STATE_DIR/venv/bin/python -m pip install pyautogui pillow python-xlib"
echo "  - wmctrl (for window focus/listing): sudo apt install -y wmctrl"
echo ""
echo "No persistent background service was enabled."

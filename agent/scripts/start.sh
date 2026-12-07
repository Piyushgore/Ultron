#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

cd "$REPO_ROOT"
if [ ! -f "$REPO_ROOT/.agent-dist/agent/cli.js" ]; then
  npm run agent:build
fi

exec node -r "$REPO_ROOT/tests/alias-loader.cjs" "$REPO_ROOT/.agent-dist/agent/cli.js" start

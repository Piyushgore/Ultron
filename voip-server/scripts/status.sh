#!/usr/bin/env bash
set -euo pipefail
systemctl --user status ultron-voip.service --no-pager || true
echo ""
curl -fsS http://127.0.0.1:3478/health || echo "Health endpoint unreachable on 127.0.0.1:3478"
echo ""

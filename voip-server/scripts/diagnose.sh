#!/usr/bin/env bash
set -euo pipefail

CFG_FILE="${HOME}/.ultron-voip/config.json"

echo "=== ULTRON VoIP Diagnostics ==="
echo "Node: $(command -v node || echo 'MISSING') ($(node -v 2>/dev/null || echo 'n/a'))"
echo "Systemd active: $(systemctl --user is-active ultron-voip.service 2>/dev/null || echo 'inactive')"
echo "Systemd enabled: $(systemctl --user is-enabled ultron-voip.service 2>/dev/null || echo 'disabled')"
echo "Config exists: $([ -f "${CFG_FILE}" ] && echo 'yes' || echo 'no')"

echo -n "Local /health: "
curl -fsS http://127.0.0.1:3478/health 2>/dev/null || echo "UNREACHABLE"
echo ""

if [ -f "${CFG_FILE}" ]; then
  ADMIN_TOKEN="$(node -e "const fs=require('fs');console.log(JSON.parse(fs.readFileSync('${CFG_FILE}','utf8')).adminToken||'');")"
  if [ -n "${ADMIN_TOKEN}" ]; then
    echo -n "Authenticated /admin/status: "
    curl -fsS -H "Authorization: Bearer ${ADMIN_TOKEN}" http://127.0.0.1:3478/admin/status 2>/dev/null || echo "FAILED"
    echo ""
    echo -n "Tailnet UDP Media Check (/admin/tailnet-check): "
    curl -fsS -H "Authorization: Bearer ${ADMIN_TOKEN}" http://127.0.0.1:3478/admin/tailnet-check 2>/dev/null || echo "FAILED"
    echo ""
  fi
fi

if command -v tailscale >/dev/null 2>&1; then
  echo "Tailscale: installed"
  tailscale status --self 2>/dev/null || echo "Tailscale not logged in or daemon stopped."
  tailscale serve status 2>/dev/null || echo "Tailscale Serve not configured."
else
  echo "Tailscale: NOT installed (required for secure remote HTTPS/WSS from Android)."
fi

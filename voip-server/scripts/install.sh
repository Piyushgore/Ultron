#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE_BIN="$(command -v node)"
CFG_DIR="${HOME}/.ultron-voip"
CFG_FILE="${CFG_DIR}/config.json"
SYSTEMD_USER_DIR="${HOME}/.config/systemd/user"
SERVICE_FILE="${SYSTEMD_USER_DIR}/ultron-voip.service"

mkdir -p "${CFG_DIR}" "${SYSTEMD_USER_DIR}"
chmod 700 "${CFG_DIR}"

if [ ! -f "${CFG_FILE}" ]; then
  VOIP_SECRET="$(openssl rand -hex 32)"
  ADMIN_TOKEN="$(openssl rand -hex 32)"
  cat > "${CFG_FILE}" <<EOF
{
  "host": "127.0.0.1",
  "port": 3478,
  "voipSecret": "${VOIP_SECRET}",
  "adminToken": "${ADMIN_TOKEN}"
}
EOF
  chmod 600 "${CFG_FILE}"
  echo "Created ${CFG_FILE} (mode 600) with newly generated secrets."
else
  chmod 600 "${CFG_FILE}"
  echo "Preserved existing ${CFG_FILE}."
fi

sed -e "s|__NODE_BIN__|${NODE_BIN}|g" -e "s|__REPO_DIR__|${REPO_DIR}|g" \
  "${REPO_DIR}/voip-server/scripts/ultron-voip.service.template" > "${SERVICE_FILE}"

systemctl --user daemon-reload
systemctl --user enable ultron-voip.service
systemctl --user restart ultron-voip.service

echo "Installed and started user systemd service: ultron-voip.service"
echo "To auto-start even before desktop login, run: sudo loginctl enable-linger ${USER}"

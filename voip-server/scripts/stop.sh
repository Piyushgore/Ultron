#!/usr/bin/env bash
set -euo pipefail
systemctl --user stop ultron-voip.service
echo "ultron-voip.service stopped."

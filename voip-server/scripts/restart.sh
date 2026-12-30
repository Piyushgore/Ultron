#!/usr/bin/env bash
set -euo pipefail
systemctl --user restart ultron-voip.service
systemctl --user status ultron-voip.service --no-pager

#!/usr/bin/env bash
set -euo pipefail
systemctl --user start ultron-voip.service
systemctl --user status ultron-voip.service --no-pager

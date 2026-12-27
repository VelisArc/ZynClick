#!/bin/bash
set -euo pipefail

cd /srv/zynclick/backend
exec ./docker-entrypoint.sh

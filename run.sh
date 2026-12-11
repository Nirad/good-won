#!/bin/sh
# Lance la phase 2 autorun + le serveur local. Ctrl+C arrête les deux.
set -e
cd "$(dirname "$0")"
python3 autorun.py &
AUTORUN_PID=$!
trap 'kill $AUTORUN_PID 2>/dev/null || true' INT TERM EXIT
python3 server.py

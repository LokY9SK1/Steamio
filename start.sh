#!/usr/bin/env bash
# SteamIO launcher for macOS / Linux
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] python3 not found. Install Python 3 (https://www.python.org/downloads/)"
  exit 1
fi
echo "Starting SteamIO at http://127.0.0.1:8737 (Ctrl+C to stop)"
python3 server/app.py

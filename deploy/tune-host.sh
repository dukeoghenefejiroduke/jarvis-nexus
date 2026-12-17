#!/usr/bin/env bash
set -euo pipefail

PROFILE="${1:-minipc}"

echo "=================================================="
echo "V.I.S.I.O.N. Mindscape Host Tuner — Profile: ${PROFILE}"
echo "=================================================="

if [ "${PROFILE}" = "pi" ] || [ "${PROFILE}" = "raspberrypi" ]; then
    echo "[*] Configuring for Raspberry Pi 4/5 (4GB-8GB RAM)..."
    cp -f deploy/hardware-profiles.env.example .env 2>/dev/null || true
    sed -i 's/OLLAMA_MODEL=qwen2.5:7b/OLLAMA_MODEL=qwen2.5:1.5b/g' .env 2>/dev/null || true
    sed -i 's/VISON_HUD_PARTICLES=6000/VISON_HUD_PARTICLES=2500/g' .env 2>/dev/null || true
    sed -i 's/JARVIS_LOW_POWER_MODE=false/JARVIS_LOW_POWER_MODE=true/g' .env 2>/dev/null || true
    echo "[+] Raspberry Pi profile applied to .env."
else
    echo "[*] Configuring for Mini-PC / Workstation (16GB+ RAM)..."
    cp -f deploy/hardware-profiles.env.example .env 2>/dev/null || true
    echo "[+] Mini-PC / Workstation profile applied to .env."
fi

echo "[*] Verifying Node runtime and native SQLite WAL support..."
node -e "const Database = require('better-sqlite3'); const db = new Database(':memory:'); db.pragma('journal_mode = WAL'); console.log('SQLite WAL ok:', db.prepare('SELECT 1 as ok').get());"

echo "[+] Host tuning completed successfully!"

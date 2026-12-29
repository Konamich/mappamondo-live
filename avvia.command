#!/bin/bash
# Doppio clic: avvia il Mappamondo Live. Se il server si ferma, riparte da solo.
# Finché questa finestra è aperta il Mac non va in stop (lo schermo può spegnersi).
cd "$(dirname "$0")" || exit 1
if curl -s -m 3 -o /dev/null http://localhost:8765/api/status; then
  echo "Il mappamondo è già acceso."; open "http://localhost:8765"; exit 0
fi
caffeinate -i -w $$ &
(until curl -s -m 2 -o /dev/null http://localhost:8765/api/status; do sleep 1; done; open "http://localhost:8765") &
trap 'exit 0' INT TERM
while true; do
  python3 server/server.py
  echo "Il server si è fermato: riparto tra 3 secondi (Ctrl+C per uscire)…"
  sleep 3
done

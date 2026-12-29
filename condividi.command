#!/bin/bash
# Doppio clic: avvia il mappamondo e crea un link pubblico da mandare ad altre persone.
# Il link funziona finché questa finestra resta aperta e il Mac è acceso.
cd "$(dirname "$0")"

if ! curl -s -o /dev/null http://localhost:8765/api/status; then
  echo "Avvio il server del mappamondo…"
  python3 server/server.py > /tmp/mappamondo-server.log 2>&1 &
  SERVER_PID=$!
  trap 'kill $SERVER_PID 2>/dev/null' EXIT
  until curl -s -o /dev/null http://localhost:8765/api/status; do sleep 1; done
fi

LOG=$(mktemp)
./tools/cloudflared tunnel --no-autoupdate --url http://localhost:8765 > "$LOG" 2>&1 &
TUNNEL_PID=$!
trap 'kill $TUNNEL_PID $SERVER_PID 2>/dev/null; rm -f "$LOG"' EXIT

echo "Creo il link pubblico…"
until URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOG" | head -1) && [ -n "$URL" ]; do sleep 1; done
until grep -q "Registered tunnel connection" "$LOG"; do sleep 1; done

IP=$(ipconfig getifaddr en0)
echo ""
echo "=============================================================="
echo "  Link da condividere:   $URL"
[ -n "$IP" ] && echo "  Dal telefono a casa:  http://$IP:8765"
echo "=============================================================="
echo "  Il link è anche copiato negli appunti."
echo "  Chiudi questa finestra (o premi Ctrl+C) per spegnere il link."
echo ""
printf "%s" "$URL" | pbcopy
open "$URL"
wait $TUNNEL_PID

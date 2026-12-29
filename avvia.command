#!/bin/bash
# Doppio clic per avviare il Mappamondo Voli Live
cd "$(dirname "$0")"
(sleep 2; open "http://localhost:8765") &
python3 server.py

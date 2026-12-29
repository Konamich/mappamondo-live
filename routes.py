"""
Tratte dei voli (aeroporto di partenza e di arrivo) per nominativo, da
"standing-data" di Virtual Radar Server: un archivio aperto con le rotte dei
voli di linea di tutto il mondo. Viene scaricato una volta ogni 3 giorni
(circa 7 MB) e poi consultato in memoria, senza limiti di richieste.
"""
import csv
import io
import os
import threading
import time
import zipfile

import ground

URL = "https://codeload.github.com/vradarserver/standing-data/zip/refs/heads/main"
_lock = threading.Lock()
_routes = {}    # nominativo -> "LIRF-EGLL" (ICAO, anche con scali)
_airports = {}  # ICAO -> [iata, nome, città, paese, lat, lon]
_loaded_at = 0
_state = {"status": "da caricare", "routes": 0}


def _load():
    global _routes, _airports, _loaded_at
    os.makedirs(ground.CACHE_DIR, exist_ok=True)
    path = os.path.join(ground.CACHE_DIR, "standing-data.zip")
    if not os.path.exists(path) or time.time() - os.path.getmtime(path) > 3 * 86400:
        _state["status"] = "scarico l'archivio delle tratte…"
        st, _, b = ground.curl(URL, timeout=180)
        if st == 200 and b[:2] == b"PK":
            with open(path, "wb") as f:
                f.write(b)
        elif not os.path.exists(path):
            raise RuntimeError(f"archivio tratte non disponibile (HTTP {st})")
    _state["status"] = "leggo le tratte…"
    routes, airports = {}, {}
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if not name.endswith(".csv"):
                continue
            if "/routes/schema-01/" in name:
                txt = z.read(name).decode("utf-8-sig", errors="replace")
                for row in csv.reader(io.StringIO(txt)):
                    if len(row) >= 5 and row[0] != "Callsign" and row[4]:
                        routes[row[0].upper()] = row[4]
            elif "/airports/schema-01/" in name:
                txt = z.read(name).decode("utf-8-sig", errors="replace")
                for r in csv.DictReader(io.StringIO(txt)):
                    try:
                        airports[r["ICAO"] or r["Code"]] = [r["IATA"], r["Name"], r["Location"], r["CountryISO2"],
                                                           round(float(r["Latitude"]), 4), round(float(r["Longitude"]), 4)]
                    except Exception:
                        pass
    with _lock:
        _routes, _airports = routes, airports
    _loaded_at = time.time()
    _state.update(status="pronto", routes=len(routes))
    print(f"[tratte] {len(routes)} tratte, {len(airports)} aeroporti")


def loop():
    while True:
        try:
            if time.time() - _loaded_at > 3 * 86400:
                _load()
        except Exception as e:
            _state["status"] = f"errore: {e}"[:200]
            print("[tratte] errore:", e)
            time.sleep(600)
            continue
        time.sleep(3600)


def lookup(callsigns):
    """{nominativo: ["LIRF", "EGLL", ...]} + gli aeroporti citati."""
    out, aps = {}, {}
    with _lock:
        for cs in callsigns[:30000]:
            r = _routes.get(cs.strip().upper())
            if not r:
                continue
            codes = r.split("-")
            out[cs] = codes
            for c in codes:
                if c in _airports:
                    aps[c] = _airports[c]
    return {"routes": out, "airports": aps, "status": _state["status"]}


def status():
    return dict(_state)


def start():
    threading.Thread(target=loop, daemon=True).start()

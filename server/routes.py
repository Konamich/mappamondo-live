"""
Tratte dei voli (aeroporto di partenza e di arrivo) per nominativo, da
"standing-data" di Virtual Radar Server: un archivio aperto con le rotte dei
voli di linea di tutto il mondo. Viene scaricato una volta ogni 3 giorni
(circa 7 MB) e poi consultato in memoria, senza limiti di richieste.
"""
import csv
import io
import json
import os
import sqlite3
import threading
import time
import urllib.parse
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


# ---- cloud: l'archivio diventa un file preparato durante l'installazione, quasi senza memoria né processore
DB = os.path.join(ground.ROOT, "data", "routes.db")


def build():
    """python3 server/routes.py build"""
    import urllib.request
    req = urllib.request.Request(URL, headers={"User-Agent": ground.UA})
    raw = urllib.request.urlopen(req, timeout=120).read()
    if os.path.exists(DB):
        os.remove(DB)
    db = sqlite3.connect(DB)
    db.executescript("CREATE TABLE r(c TEXT PRIMARY KEY, l TEXT) WITHOUT ROWID; CREATE TABLE a(c TEXT PRIMARY KEY, d TEXT) WITHOUT ROWID;")
    used = set()
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for name in z.namelist():
            if "/routes/schema-01/" in name and name.endswith(".csv"):
                rows = [(x[0].upper(), x[4]) for x in csv.reader(io.StringIO(z.read(name).decode("utf-8-sig", "replace")))
                        if len(x) >= 5 and x[0] != "Callsign" and x[4]]
                used.update(c for _, l in rows for c in l.split("-"))
                db.executemany("INSERT OR REPLACE INTO r VALUES(?,?)", rows)
        for name in z.namelist():
            if "/airports/schema-01/" in name and name.endswith(".csv"):
                for x in csv.DictReader(io.StringIO(z.read(name).decode("utf-8-sig", "replace"))):
                    code = x["ICAO"] or x["Code"]
                    if code in used:
                        d = [x["IATA"], x["Name"], x["Location"], x["CountryISO2"], round(float(x["Latitude"]), 4), round(float(x["Longitude"]), 4)]
                        db.execute("INSERT OR REPLACE INTO a VALUES(?,?)", (code, json.dumps(d, ensure_ascii=False)))
    db.commit()
    print("tratte:", db.execute("SELECT count(*) FROM r").fetchone()[0], "aeroporti:", db.execute("SELECT count(*) FROM a").fetchone()[0])
    db.close()


def lookup_db(callsigns):
    """Come lookup(), ma dal file preparato. None se il file non c'è."""
    if not os.path.exists(DB):
        return None
    db = sqlite3.connect(f"file:{urllib.parse.quote(DB)}?mode=ro", uri=True)
    try:
        def get(table, keys):
            out = {}
            for i in range(0, len(keys), 500):
                part = keys[i:i + 500]
                out.update(db.execute(f"SELECT * FROM {table} WHERE c IN ({','.join('?' * len(part))})", part))
            return out
        found = {c: l.split("-") for c, l in get("r", sorted({c.strip().upper() for c in callsigns[:30000]})).items()}
        aps = get("a", sorted({c for l in found.values() for c in l}))
        return {"routes": found, "airports": {c: json.loads(d) for c, d in aps.items()}, "status": "pronto"}
    finally:
        db.close()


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


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["build"]:
        build()

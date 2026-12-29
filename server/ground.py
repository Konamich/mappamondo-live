"""
Fonti live per navi, treni, trasporto urbano e satelliti.

Ogni fonte gira in un thread che la interroga con un intervallo rispettoso
dei limiti del servizio e tiene in memoria l'ultimo stato normalizzato:

  record = {id, kind, sub, lat, lon, spd (m/s), hdg (gradi o None), t (epoch s),
            name, src, ...campi extra mostrati nella scheda}

kind: ship | train | transit
"""
import base64
import json
import math
import os
import struct
import threading
import time
import urllib.parse
import zlib
from datetime import datetime, timezone

UA = "live-world-globe/1.0"
ROOT = os.path.dirname(os.path.abspath(__file__))
# DATA_DIR: dove salvare la cache
DATA_DIR = os.environ.get("DATA_DIR") or ROOT
CACHE_DIR = os.path.join(DATA_DIR, "cache")

curl = None  # impostato da server.py

# Modalità cloud (macchina gratuita, 1/10 di processore): il server tiene solo le fonti
# che i telefoni non possono leggere da soli; tutto il resto l'app lo prende direttamente.
LITE = os.environ.get("LITE", "1" if os.environ.get("RENDER") else "") == "1"


MAX_ON_PHONE = 4000  # navi per risposta


def iso2ts(s):
    if not s:
        return None
    try:
        s = s.strip().replace("Z", "+00:00")
        if " +0000 UTC" in s:  # formato aisstream "2024-05-25 11:44:56.590143316 +0000 UTC"
            s = s.split(".")[0].split(" +")[0] + "+00:00"
            s = s.replace(" ", "T", 1)
        return datetime.fromisoformat(s).timestamp()
    except Exception:
        return None


def bearing(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


COMPASS = {"N": 0, "NE": 45, "E": 90, "SE": 135, "S": 180, "SW": 225, "W": 270, "NW": 315}


def ship_sub(t):
    try:
        t = int(t or 0)
    except Exception:
        return "altro"
    if 70 <= t <= 79:
        return "cargo"
    if 80 <= t <= 89:
        return "tanker"
    if 60 <= t <= 69:
        return "passeggeri"
    if t == 30:
        return "pesca"
    if t in (36, 37):
        return "diporto"
    return "altro"


class Source:
    """Fonte interrogata periodicamente."""
    name = "?"
    interval = 30

    def __init__(self):
        self.records = {}
        self.ok_at = 0
        self.error = None
        self.lock = threading.Lock()

    def fetch(self):
        raise NotImplementedError

    def loop(self):
        while True:
            try:
                recs = self.fetch()
                if recs is not None:
                    with self.lock:
                        self.records = recs
                    self.ok_at = time.time()
                    self.error = None
            except Exception as e:
                self.error = str(e)[:200]
                print(f"[{self.name}] errore: {e}")
            time.sleep(self.interval)

    def snapshot(self):
        with self.lock:
            return list(self.records.values())

    def status(self):
        return {"name": self.name, "count": len(self.records), "ok_at": int(self.ok_at), "error": self.error}


def getjson(url, headers=None, data=None, timeout=40):
    st, h, b = curl(url, headers=headers, data=data, timeout=timeout)
    if st != 200:
        raise RuntimeError(f"HTTP {st}")
    return json.loads(b)


# ---------------------------------------------------------------- navi: Digitraffic (Finlandia / Baltico)
class DigitrafficAIS(Source):
    name = "Digitraffic AIS (Baltico)"
    interval = 30
    H = {"Digitraffic-User": "live-world-globe"}

    def __init__(self):
        super().__init__()
        self.meta = {}
        self.meta_at = 0

    def fetch(self):
        if time.time() - self.meta_at > 900:
            for v in getjson("https://meri.digitraffic.fi/api/ais/v1/vessels", self.H):
                self.meta[v["mmsi"]] = v
            self.meta_at = time.time()
        j = getjson("https://meri.digitraffic.fi/api/ais/v1/locations", self.H)
        out = {}
        for f in j["features"]:
            p = f["properties"]
            lon, lat = f["geometry"]["coordinates"]
            m = self.meta.get(p["mmsi"], {})
            hdg = p.get("heading")
            cog = p.get("cog")
            sog = p.get("sog")
            out[str(p["mmsi"])] = {
                "id": str(p["mmsi"]), "kind": "ship", "sub": ship_sub(m.get("shipType")),
                "lat": lat, "lon": lon,
                "spd": (sog or 0) * 0.514444 if sog is not None and sog < 102 else 0,
                "hdg": cog if cog is not None and cog < 360 else (hdg if hdg is not None and hdg < 360 else None),
                "t": (p.get("timestampExternal") or 0) / 1000, "name": (m.get("name") or "").strip(),
                "src": "Digitraffic (Finlandia)", "mmsi": p["mmsi"], "imo": m.get("imo"),
                "callsign": m.get("callSign"), "shipType": m.get("shipType"),
                "dest": (m.get("destination") or "").strip(), "navStat": p.get("navStat"),
                "draught": (m.get("draught") or 0) / 10 or None,
                "dims": [m.get("referencePointA"), m.get("referencePointB"), m.get("referencePointC"), m.get("referencePointD")],
                "trueHdg": hdg if hdg is not None and hdg < 360 else None,
            }
        return out


# ---------------------------------------------------------------- navi: Norvegia (Kystverket, dati aperti NLOD)
class NorwayAIS(Source):
    name = "Kystverket (Norvegia)"
    interval = 180

    def fetch(self):
        j = getjson("https://kystdatahuset.kystverket.no/ws/api/ais/realtime/geojson", timeout=60)
        out = {}
        for f in j["features"]:
            p, c = f["properties"], f["geometry"]["coordinates"]
            if not c:
                continue
            lon, lat = c[-1] if isinstance(c[0], list) else c
            cog, sog, th = p.get("cog"), p.get("speed"), p.get("true_heading")
            key = str(p["mmsi"])
            out[key] = {
                "id": key, "kind": "ship", "sub": ship_sub(p.get("ship_type")), "lat": lat, "lon": lon,
                "spd": sog * 0.514444 if sog and sog < 102 else 0,
                "hdg": cog if cog is not None and cog < 360 else (th if th and th < 360 else None),
                "t": iso2ts((p.get("date_time_utc") or "") + "+00:00") or time.time(), "name": (p.get("ship_name") or "").strip(),
                "src": "Kystverket (NLOD)", "mmsi": p["mmsi"], "imo": p.get("imo") or None, "callsign": p.get("callsign"),
                "shipType": p.get("ship_type"), "dest": (p.get("destination") or "").strip(), "navStat": p.get("status"),
                "draught": p.get("draught") or None, "dims": [p.get("length"), 0, p.get("breadth"), 0],
                "trueHdg": th if th and th < 360 else None,
            }
        return out


# ---------------------------------------------------------------- websocket minimale (usato per i fulmini)
def ws_send(s, payload, op):
    mask = os.urandom(4)
    n = len(payload)
    hdr = bytes([0x80 | op])
    if n < 126:
        hdr += bytes([0x80 | n])
    elif n < 65536:
        hdr += bytes([0x80 | 126]) + struct.pack(">H", n)
    else:
        hdr += bytes([0x80 | 127]) + struct.pack(">Q", n)
    s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))


def ws_parse(buf, pos=0):
    """Un messaggio websocket da buf[pos:]: (fine, tipo, contenuto, nuova posizione) oppure None."""
    have = len(buf) - pos
    if have < 2:
        return None
    b0, b1 = buf[pos], buf[pos + 1]
    n, i = b1 & 0x7F, 2
    if n == 126:
        if have < 4:
            return None
        n, i = int.from_bytes(buf[pos + 2:pos + 4], "big"), 4
    elif n == 127:
        if have < 10:
            return None
        n, i = int.from_bytes(buf[pos + 2:pos + 10], "big"), 10
    if b1 & 0x80:
        i += 4  # il server non dovrebbe mascherare, ma nel caso salta la maschera
    if have < i + n:
        return None
    return bool(b0 & 0x80), b0 & 0x0F, bytes(buf[pos + i:pos + i + n]), pos + i + n


# ---------------------------------------------------------------- treni: Finlandia (VR, Digitraffic)
class FinlandTrains(Source):
    name = "Digitraffic treni (Finlandia)"
    interval = 15

    def __init__(self):
        super().__init__()
        self.prev = {}

    def fetch(self):
        j = getjson("https://rata.digitraffic.fi/api/v1/train-locations/latest",
                    {"Digitraffic-User": "live-world-globe"})
        out = {}
        for tr in j:
            lon, lat = tr["location"]["coordinates"]
            num = tr["trainNumber"]
            key = f"fi{num}"
            hdg = None
            pv = self.prev.get(key)
            if pv and (abs(pv[0] - lat) + abs(pv[1] - lon)) > 0.0003:
                hdg = bearing(pv[0], pv[1], lat, lon)
                self.prev[key] = (lat, lon, hdg)
            elif pv:
                hdg = pv[2]
            else:
                self.prev[key] = (lat, lon, None)
            out[key] = {"id": key, "kind": "train", "sub": "finlandia", "lat": lat, "lon": lon,
                        "spd": (tr.get("speed") or 0) / 3.6, "hdg": hdg, "t": iso2ts(tr.get("timestamp")),
                        "name": f"Treno {num}", "src": "Digitraffic / VR", "operator": "VR (Finlandia)",
                        "trainNumber": num, "departureDate": tr.get("departureDate")}
        return out


# ---------------------------------------------------------------- treni: Amtrak, VIA Rail, Brightline (Amtraker)
class Amtraker(Source):
    name = "Amtraker (Amtrak, VIA, Brightline)"
    interval = 30

    def fetch(self):
        j = getjson("https://api-v3.amtraker.com/v3/trains")
        out = {}
        for lst in j.values():
            for t in lst:
                if t.get("trainState") not in ("Active",) or t.get("lat") is None:
                    continue
                key = "us" + t["trainID"]
                stations = t.get("stations") or []
                nxt = next((s for s in stations if s.get("status") == "Enroute"), None)
                delay = None
                if nxt and nxt.get("arr") and nxt.get("schArr"):
                    a, b = iso2ts(nxt["arr"]), iso2ts(nxt["schArr"])
                    if a and b:
                        delay = round((a - b) / 60)
                out[key] = {
                    "id": key, "kind": "train", "sub": "nordamerica", "lat": t["lat"], "lon": t["lon"],
                    "spd": (t.get("velocity") or 0) * 0.44704, "hdg": COMPASS.get(t.get("heading")),
                    "t": iso2ts(t.get("lastValTS")) or time.time(),
                    "name": f"{t.get('routeName')} {t.get('trainNum')}", "src": "Amtraker",
                    "operator": t.get("provider"), "route": t.get("routeName"), "trainNumber": t.get("trainNum"),
                    "from": t.get("origName"), "to": t.get("destName"),
                    "next": nxt.get("name") if nxt else None,
                    "nextEta": nxt.get("arr") if nxt else None, "delay": delay,
                    "stops": [{"n": s.get("name"), "sch": s.get("schArr") or s.get("schDep"),
                               "eta": s.get("arr") or s.get("dep"), "st": s.get("status")} for s in stations],
                }
        return out


# ---------------------------------------------------------------- Norvegia: Entur (treni, bus, tram, traghetti)
class Entur(Source):
    name = "Entur (Norvegia)"
    interval = 20
    Q = ('{ vehicles { vehicleId lastUpdated location { latitude longitude } bearing speed mode '
         'line { publicCode lineName } operator { name } destinationName originName delay '
         'occupancyStatus monitored } }')

    def fetch(self):
        j = getjson("https://api.entur.io/realtime/v2/vehicles/graphql",
                    {"ET-Client-Name": "liveworld-globe", "Content-Type": "application/json"},
                    data=json.dumps({"query": self.Q}))
        out = {}
        now = time.time()
        for v in j["data"]["vehicles"]:
            t = iso2ts(v.get("lastUpdated"))
            loc = v.get("location") or {}
            if not t or now - t > 900 or loc.get("latitude") is None:
                continue
            mode = v.get("mode")
            kind, sub = {"RAIL": ("train", "norvegia"), "FERRY": ("ship", "passeggeri"),
                         "TRAM": ("transit", "tram"), "METRO": ("transit", "metro")}.get(mode, ("transit", "bus"))
            line = v.get("line") or {}
            key = "no" + v["vehicleId"]
            spd = v.get("speed")
            out[key] = {
                "id": key, "kind": kind, "sub": sub, "lat": loc["latitude"], "lon": loc["longitude"],
                "spd": spd / 3.6 if spd else 0, "hdg": v.get("bearing"), "t": t,
                "name": f"{line.get('publicCode') or ''} {v.get('destinationName') or ''}".strip(),
                "src": "Entur (Norvegia)", "mode": mode, "line": line.get("publicCode"),
                "lineName": line.get("lineName"), "operator": (v.get("operator") or {}).get("name"),
                "from": v.get("originName"), "to": v.get("destinationName"),
                "delay": round(v["delay"] / 60) if v.get("delay") is not None else None,
            }
        return out


# ---------------------------------------------------------------- Boston: MBTA (bus, metro, tram, treni, traghetti)
class MBTA(Source):
    name = "MBTA (Boston)"
    interval = 12

    def fetch(self):
        j = getjson("https://api-v3.mbta.com/vehicles?include=route,trip")
        routes = {r["id"]: r["attributes"] for r in j.get("included", []) if r["type"] == "route"}
        trips = {r["id"]: r["attributes"] for r in j.get("included", []) if r["type"] == "trip"}
        out = {}
        for v in j["data"]:
            a = v["attributes"]
            if a.get("latitude") is None:
                continue
            rid = (v["relationships"].get("route", {}).get("data") or {}).get("id")
            tid = (v["relationships"].get("trip", {}).get("data") or {}).get("id")
            r = routes.get(rid, {})
            trip = trips.get(tid, {})
            rtype = r.get("type")
            kind, sub = {0: ("transit", "tram"), 1: ("transit", "metro"), 2: ("train", "boston"),
                         4: ("ship", "passeggeri")}.get(rtype, ("transit", "bus"))
            key = "us-mbta" + v["id"]
            label = r.get("short_name") or r.get("long_name") or rid
            out[key] = {
                "id": key, "kind": kind, "sub": sub, "lat": a["latitude"], "lon": a["longitude"],
                "spd": a.get("speed") or 0, "hdg": a.get("bearing"), "t": iso2ts(a.get("updated_at")),
                "name": f"{label} → {trip.get('headsign') or ''}".strip(" →"), "src": "MBTA (Boston)",
                "operator": "MBTA", "line": label, "lineName": r.get("long_name"),
                "to": trip.get("headsign"), "status": a.get("current_status"),
                "occupancy": a.get("occupancy_status"), "vehicleLabel": a.get("label"),
            }
        return out


SOURCES = {
    "digitraffic_ais": DigitrafficAIS(),
    "no_ais": NorwayAIS(),
    "fi_trains": FinlandTrains(),
    "amtraker": Amtraker(),
    "entur": Entur(),
    "mbta": MBTA(),
}


_threads = {}


def _spawn(key):
    t = threading.Thread(target=SOURCES[key].loop, daemon=True, name=f"src-{key}")
    _threads[key] = t
    t.start()


def start():
    for k in SOURCES:
        _spawn(k)


def watchdog():
    """Riavvia le fonti il cui thread si è fermato per un errore imprevisto."""
    for k, t in list(_threads.items()):
        if not t.is_alive():
            print(f"[watchdog] {SOURCES[k].name} si era fermata: la riavvio")
            _spawn(k)


def compact(recs, kind):
    """Lista compatta: [id, sub, lat, lon, spd, hdg, t, name, da, a, partenza ms, arrivo ms]."""
    out = []
    for r in recs:
        if r["kind"] != kind:
            continue
        out.append([r["id"], r["sub"], round(r["lat"], 4), round(r["lon"], 4), round(r.get("spd") or 0, 1),
                    None if r.get("hdg") is None else round(r["hdg"]), int(r.get("t") or 0), r.get("name") or "",
                    r.get("from") or None, r.get("to") or r.get("dest") or None, r.get("depT"), r.get("arrT"), r.get("delay")])
    return out


def layer(kind, near=None):
    """Tutti i mezzi di un tipo; near=(lat, lon, gradi) limita alla zona inquadrata."""
    if kind == "balloon" and "sondehub" in SOURCES:
        SOURCES["sondehub"].ensure()
    recs = []
    for s in SOURCES.values():
        recs.extend(s.snapshot())
    if near:
        la, lo, d = near
        dx = d / max(0.2, math.cos(math.radians(la)))
        recs = [r for r in recs if abs(r["lat"] - la) < d and abs((r["lon"] - lo + 540) % 360 - 180) < dx]
    total = len(recs)
    if kind == "ship" and total > MAX_ON_PHONE:  # sul telefono bastano: prima le navi di linea e in movimento
        big = {"cargo": 0, "tanker": 0, "passeggeri": 0}
        recs = [r for r in recs if r["kind"] == "ship"]
        total = len(recs)
        # l'ordine per codice (mescolato) è stabile: da una richiesta all'altra restano le stesse navi
        recs.sort(key=lambda r: (big.get(r["sub"], 1) + ((r.get("spd") or 0) < 0.5), zlib.crc32(r["id"].encode())))
        recs = recs[:MAX_ON_PHONE]
    items = compact(recs, kind)
    return {"now": int(time.time()), "items": items, "partial": bool(near) or len(items) < total and kind == "ship", "total": total}


def find(obj_id):
    for s in SOURCES.values():
        if hasattr(s, "find"):
            r = s.find(obj_id) if obj_id.startswith("it") else None
            if r:
                return r
            continue
        with s.lock:
            r = s.records.get(obj_id)
        if r:
            return r
    return None


def status():
    return [s.status() for s in SOURCES.values()]


# ---------------------------------------------------------------- satelliti: TLE CelesTrak con cache su disco
SAT_GROUPS = {"stations", "visual", "gnss", "weather", "starlink", "science", "geo"}


def tle(group):
    if group not in SAT_GROUPS:
        raise ValueError("gruppo non valido")
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = os.path.join(CACHE_DIR, f"tle-{group}.txt")
    fresh = os.path.exists(path) and time.time() - os.path.getmtime(path) < 4 * 3600
    if not fresh:
        st, _, b = curl(f"https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=tle", timeout=60)
        if st == 200 and b.lstrip()[:1] and b"\n1 " in b:
            with open(path, "wb") as f:
                f.write(b)
        elif os.path.exists(path):
            os.utime(path, None)  # CelesTrak chiede di non riscaricare: riusa la copia
        else:
            raise RuntimeError(f"CelesTrak HTTP {st}: {b[:120]!r}")
    with open(path, "rb") as f:
        return f.read()


def finland_train(num, date):
    st, _, b = curl(f"https://rata.digitraffic.fi/api/v1/trains/{urllib.parse.quote(date)}/{int(num)}",
                    headers={"Digitraffic-User": "live-world-globe"})
    if st != 200:
        return {}
    arr = json.loads(b)
    if not arr:
        return {}
    t = arr[0]
    rows = t.get("timeTableRows", [])
    names = station_names()
    stops = []
    for r in rows:
        if not r.get("trainStopping") or not r.get("commercialStop"):
            continue
        if r["type"] == "ARRIVAL" or r is rows[0]:
            stops.append({"n": names.get(r["stationShortCode"], r["stationShortCode"]),
                          "sch": r.get("scheduledTime"), "eta": r.get("actualTime") or r.get("liveEstimateTime"),
                          "st": "Departed" if r.get("actualTime") else "Enroute",
                          "late": r.get("differenceInMinutes")})
    nxt = next((s for s in stops if s["st"] == "Enroute"), None)
    return {"type": f"{t.get('trainType')} {t.get('trainNumber')}", "category": t.get("trainCategory"),
            "operator": t.get("operatorShortCode", "").upper(),
            "from": stops[0]["n"] if stops else None, "to": stops[-1]["n"] if stops else None,
            "next": nxt["n"] if nxt else None, "nextEta": nxt["eta"] if nxt else None,
            "delay": nxt.get("late") if nxt else None, "stops": stops}


_stations = {}


def station_names():
    if not _stations:
        try:
            for s in getjson("https://rata.digitraffic.fi/api/v1/metadata/stations",
                             {"Digitraffic-User": "live-world-globe"}):
                _stations[s["stationShortCode"]] = s["stationName"].replace(" asema", "")
        except Exception:
            pass
    return _stations

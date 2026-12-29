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
import socket
import ssl
import struct
import threading
import time
import urllib.parse
from datetime import datetime, timezone

UA = "live-world-globe/1.0"
ROOT = os.path.dirname(os.path.abspath(__file__))
# DATA_DIR: dove salvare cache e configurazione (utile in cloud con un disco persistente)
DATA_DIR = os.environ.get("DATA_DIR") or ROOT
CONFIG_PATH = os.path.join(DATA_DIR, "config.json")
CACHE_DIR = os.path.join(DATA_DIR, "cache")

curl = None  # impostato da server.py

# Modalità cloud (macchina gratuita, 1/10 di processore): il server tiene solo le fonti
# che i telefoni non possono leggere da soli; tutto il resto l'app lo prende direttamente.
LITE = os.environ.get("LITE", "1" if os.environ.get("RENDER") else "") == "1"


def load_config():
    try:
        with open(CONFIG_PATH) as f:
            return json.load(f)
    except Exception:
        return {}


def save_config(cfg):
    with open(CONFIG_PATH, "w") as f:
        json.dump(cfg, f, indent=2)
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except Exception:
        pass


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


# ---------------------------------------------------------------- navi: aisstream.io (mondo, serve chiave gratuita)
class AISStream(Source):
    name = "aisstream.io (mondo)"

    def __init__(self):
        super().__init__()
        self.static = {}
        self.key = None
        self.msgs = 0
        self.connected = False

    def status(self):
        s = super().status()
        s.update(connected=self.connected, has_key=bool(self.key), msgs=self.msgs)
        return s

    def loop(self):
        while True:
            self.key = load_config().get("aisstream_key") or os.environ.get("AISSTREAM_API_KEY")
            if not self.key:
                self.connected = False
                time.sleep(3)
                continue
            try:
                self.run_ws()
            except Exception as e:
                self.error = str(e)[:200]
                print(f"[aisstream] disconnesso: {e}")
            self.connected = False
            time.sleep(10)

    def run_ws(self):
        host = "stream.aisstream.io"
        try:
            ctx = ssl.create_default_context(cafile="/etc/ssl/cert.pem")
        except Exception:
            ctx = ssl.create_default_context()
        s = ctx.wrap_socket(socket.create_connection((host, 443), timeout=30), server_hostname=host)
        k = base64.b64encode(os.urandom(16)).decode()
        s.sendall((f"GET /v0/stream HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                   f"Sec-WebSocket-Key: {k}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = s.recv(4096)
            if not chunk:
                raise RuntimeError("handshake fallito")
            buf += chunk
        head, buf = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise RuntimeError(head.split(b"\r\n")[0].decode())
        sub = {"APIKey": self.key, "BoundingBoxes": [[[-90, -180], [90, 180]]],
               "FilterMessageTypes": ["PositionReport", "StandardClassBPositionReport",
                                      "ExtendedClassBPositionReport", "ShipStaticData", "StaticDataReport"]}
        self._send(s, json.dumps(sub).encode(), 1)
        self.connected = True
        self.error = None
        print("[aisstream] connesso, ricevo navi da tutto il mondo")
        s.settimeout(90)
        frag = b""
        last_prune = time.time()
        while True:
            while True:
                fr = self._parse(buf)
                if fr:
                    break
                chunk = s.recv(262144)
                if not chunk:
                    raise RuntimeError("connessione chiusa (chiave non valida?)")
                buf += chunk
            fin, op, payload, buf = fr
            if op == 9:
                self._send(s, payload, 10)
                continue
            if op == 8:
                raise RuntimeError("chiuso dal server: " + payload[2:].decode(errors="replace"))
            if op in (0, 1, 2):
                frag += payload
                if not fin:
                    continue
                msg, frag = frag, b""
                try:
                    self.handle(json.loads(msg))
                except Exception:
                    pass
            if time.time() - last_prune > 60:
                last_prune = time.time()
                cut = time.time() - 1800
                with self.lock:
                    for kk in [kk for kk, r in self.records.items() if r["t"] < cut]:
                        del self.records[kk]
                    if len(self.static) > 120000:  # anagrafica navi: tieni solo quelle visibili
                        self.static = {m: v for m, v in self.static.items() if str(m) in self.records}
                self.ok_at = time.time()

    @staticmethod
    def _send(s, payload, op):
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

    @staticmethod
    def _parse(buf):
        if len(buf) < 2:
            return None
        fin = buf[0] & 0x80
        op = buf[0] & 0x0F
        n = buf[1] & 0x7F
        i = 2
        if n == 126:
            if len(buf) < 4:
                return None
            n = struct.unpack(">H", buf[2:4])[0]
            i = 4
        elif n == 127:
            if len(buf) < 10:
                return None
            n = struct.unpack(">Q", buf[2:10])[0]
            i = 10
        if buf[1] & 0x80:
            i += 4  # il server non dovrebbe mascherare, ma nel caso salta la maschera
        if len(buf) < i + n:
            return None
        return bool(fin), op, buf[i:i + n], buf[i + n:]

    def handle(self, m):
        self.msgs += 1
        typ = m.get("MessageType")
        md = m.get("MetaData", {})
        mmsi = str(md.get("MMSI") or "")
        if not mmsi:
            return
        body = m.get("Message", {}).get(typ, {})
        if typ in ("ShipStaticData", "StaticDataReport"):
            st = self.static.setdefault(mmsi, {})
            if typ == "ShipStaticData":
                dim = body.get("Dimension") or {}
                eta = body.get("Eta") or {}
                st.update(name=(body.get("Name") or "").strip(), shipType=body.get("Type"),
                          callsign=(body.get("CallSign") or "").strip(), imo=body.get("ImoNumber") or None,
                          dest=(body.get("Destination") or "").strip(),
                          draught=body.get("MaximumStaticDraught"),
                          dims=[dim.get("A"), dim.get("B"), dim.get("C"), dim.get("D")],
                          eta=f"{eta.get('Day', 0):02d}/{eta.get('Month', 0):02d} {eta.get('Hour', 0):02d}:{eta.get('Minute', 0):02d}" if eta.get("Month") else None)
            else:
                ra, rb = body.get("ReportA") or {}, body.get("ReportB") or {}
                if ra.get("Valid") and ra.get("Name"):
                    st["name"] = ra["Name"].strip()
                if rb.get("Valid"):
                    dim = rb.get("Dimension") or {}
                    st.update(shipType=rb.get("ShipType"), callsign=(rb.get("CallSign") or "").strip(),
                              dims=[dim.get("A"), dim.get("B"), dim.get("C"), dim.get("D")])
            with self.lock:
                r = self.records.get(mmsi)
                if r:
                    r.update(st)
                    r["sub"] = ship_sub(r.get("shipType"))
            return
        lat, lon = md.get("latitude"), md.get("longitude")
        if lat is None or lon is None or abs(lat) > 90 or abs(lon) > 180:
            return
        sog, cog, th = body.get("Sog"), body.get("Cog"), body.get("TrueHeading")
        st = self.static.get(mmsi, {})
        rec = {
            "id": mmsi, "kind": "ship", "sub": ship_sub(st.get("shipType")), "lat": lat, "lon": lon,
            "spd": sog * 0.514444 if sog is not None and sog < 102 else 0,
            "hdg": cog if cog is not None and cog < 360 else (th if th is not None and th < 360 else None),
            "trueHdg": th if th is not None and th < 360 else None,
            "t": iso2ts(md.get("time_utc")) or time.time(),
            "name": st.get("name") or (md.get("ShipName") or "").strip(),
            "src": "aisstream.io", "mmsi": int(mmsi), "navStat": body.get("NavigationalStatus"),
        }
        rec.update({k: v for k, v in st.items() if k != "name"})
        with self.lock:
            self.records[mmsi] = rec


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
    "aisstream": AISStream(),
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
    return {"now": int(time.time()), "items": compact(recs, kind), "partial": bool(near)}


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

"""
Eventi naturali, meteo e spazio:

  - Fulmini in tempo reale (Blitzortung, websocket)
  - Terremoti (USGS, ultime 24 h)
  - Cicloni tropicali con traiettoria (GDACS)
  - Incendi, vulcani, tempeste, ghiacci (NASA EONET)
  - Allerte tornado e temporali severi (NWS, solo USA) + segnalazioni tornado di oggi (SPC)
  - Griglia meteo globale: temperatura, vento, nuvolosità (Open-Meteo)
  - Lanci di razzi (Launch Library 2)
  - Aeroporti principali (OurAirports)
Le immagini (nuvole, radar, precipitazioni) sono servite da server.py con cache.
"""
import base64
import csv
import io
import json
import os
import socket
import ssl
import threading
import time

import ground

_lock = threading.Lock()


def _cache_file(name, ttl, fn, binary=False):
    """Scarica e conserva su disco; se la fonte non risponde riusa la copia vecchia."""
    os.makedirs(ground.CACHE_DIR, exist_ok=True)
    path = os.path.join(ground.CACHE_DIR, name)
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < ttl:
        with open(path, "rb") as f:
            return f.read()
    try:
        data = fn()
        if data:
            with open(path, "wb") as f:
                f.write(data)
            return data
    except Exception as e:
        print(f"[cache {name}] {e}")
    if os.path.exists(path):
        os.utime(path, None)
        with open(path, "rb") as f:
            return f.read()
    raise RuntimeError("dato non disponibile")


def _get(url, headers=None, timeout=40):
    st, _, b = ground.curl(url, headers=headers, timeout=timeout)
    if st != 200:
        raise RuntimeError(f"HTTP {st} {url[:60]}")
    return b


# ---------------------------------------------------------------- fulmini (Blitzortung)
class Lightning:
    name = "Blitzortung (fulmini)"

    def __init__(self):
        self.strikes = []  # (t, lat, lon)
        self.connected = False
        self.error = None
        self.lock = threading.Lock()

    @staticmethod
    def decode(s):
        # i messaggi sono compressi LZW sui caratteri
        if not s:
            return s
        e, c = {}, s[0]
        f, out, code = c, [c], 256
        for ch in s[1:]:
            a = ord(ch)
            if a < 256:
                a = ch
            elif a in e:
                a = e[a]
            else:
                a = f + c
            out.append(a)
            c = a[0]
            e[code] = f + c
            code += 1
            f = a
        return "".join(out)

    def loop(self):
        hosts = ["ws1.blitzortung.org", "ws8.blitzortung.org", "ws3.blitzortung.org", "ws5.blitzortung.org"]
        n = 0
        while True:
            host = hosts[n % len(hosts)]
            n += 1
            try:
                self.run(host)
            except Exception as e:
                self.error = str(e)[:200]
                print(f"[fulmini] {host}: {e}")
            self.connected = False
            time.sleep(10)

    def run(self, host):
        from ground import AISStream
        try:
            ctx = ssl.create_default_context(cafile="/etc/ssl/cert.pem")
        except Exception:
            ctx = ssl.create_default_context()
        s = ctx.wrap_socket(socket.create_connection((host, 443), timeout=30), server_hostname=host)
        k = base64.b64encode(os.urandom(16)).decode()
        s.sendall((f"GET / HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                   f"Origin: https://map.blitzortung.org\r\nSec-WebSocket-Key: {k}\r\n"
                   f"Sec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            ch = s.recv(4096)
            if not ch:
                raise RuntimeError("handshake fallito")
            buf += ch
        head, buf = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise RuntimeError(head.split(b"\r\n")[0].decode())
        AISStream._send(s, b'{"a":111}', 1)
        s.settimeout(120)
        self.connected = True
        self.error = None
        print(f"[fulmini] connesso a {host}")
        last_prune = time.time()
        while True:
            fr = AISStream._parse(buf)
            if not fr:
                ch = s.recv(65536)
                if not ch:
                    raise RuntimeError("connessione chiusa")
                buf += ch
                continue
            fin, op, p, buf = fr
            if op == 9:
                AISStream._send(s, p, 10)
                continue
            if op == 8:
                raise RuntimeError("chiuso dal server")
            if op != 1:
                continue
            try:
                m = json.loads(self.decode(p.decode("utf-8")))
                with self.lock:
                    self.strikes.append((m["time"] / 1e9, round(m["lat"], 4), round(m["lon"], 4)))
            except Exception:
                pass
            if time.time() - last_prune > 10:
                last_prune = time.time()
                cut = time.time() - 1800
                with self.lock:
                    i = 0
                    while i < len(self.strikes) and self.strikes[i][0] < cut:
                        i += 1
                    del self.strikes[:i]

    def since(self, t):
        with self.lock:
            return [x for x in self.strikes if x[0] > t]

    def status(self):
        return {"name": self.name, "count": len(self.strikes), "connected": self.connected, "error": self.error,
                "ok_at": int(time.time()) if self.connected else 0}


lightning = Lightning()


# ---------------------------------------------------------------- eventi (terremoti, cicloni, EONET, tornado)
def quakes():
    d = json.loads(_get("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson", timeout=90))
    out = []
    for f in d["features"]:
        p = f["properties"]
        lon, lat, depth = f["geometry"]["coordinates"]
        if p.get("mag") is None:
            continue
        out.append({"id": f["id"], "lat": lat, "lon": lon, "depth": depth, "mag": p["mag"], "place": p.get("place"),
                    "t": p["time"] / 1000, "tsunami": p.get("tsunami"), "alert": p.get("alert"),
                    "felt": p.get("felt"), "url": p.get("url"), "type": p.get("type")})
    return out


def cyclones():
    d = json.loads(_get("https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC", timeout=40))
    out = []
    now = time.time()
    for f in d.get("features", []):
        p = f["properties"]
        to = ground.iso2ts(p.get("todate")) or 0
        if now - to > 3 * 86400:
            continue
        lon, lat = f["geometry"]["coordinates"][:2]
        ev = {"id": f"TC{p['eventid']}", "name": p.get("eventname"), "lat": lat, "lon": lon,
              "alert": p.get("alertlevel"), "desc": p.get("htmldescription") or p.get("description"),
              "from": p.get("fromdate"), "to": p.get("todate"), "country": p.get("country"),
              "severity": (p.get("severitydata") or {}).get("severitytext"),
              "url": (p.get("url") or {}).get("report"), "track": []}
        try:
            g = json.loads(_get(f"https://www.gdacs.org/gdacsapi/api/polygons/getgeometry?eventtype=TC"
                                f"&eventid={p['eventid']}&episodeid={p['episodeid']}", timeout=30))
            pts = []
            for gf in g.get("features", []):
                gp = gf.get("properties", {})
                geom = gf.get("geometry") or {}
                if geom.get("type") == "Point" and gp.get("Class", "").startswith("Point"):
                    pts.append((gp.get("trackdate") or gp.get("polygondate") or "", geom["coordinates"][1],
                                geom["coordinates"][0], gp.get("Class"), gp.get("wind_speed") or gp.get("windspeed")))
            pts.sort()
            ev["track"] = [[round(a, 3), round(o, 3), 1 if "Forecast" in (c or "") else 0, w] for _, a, o, c, w in pts]
        except Exception as e:
            print("[cicloni] traccia:", e)
        out.append(ev)
    return out


EONET_CAT = {"wildfires": "incendio", "volcanoes": "vulcano", "severeStorms": "tempesta",
             "seaLakeIce": "ghiaccio", "floods": "alluvione", "dustHaze": "polvere",
             "landslides": "frana", "snow": "neve", "drought": "siccità", "tempExtremes": "temperature"}


def eonet():
    d = json.loads(_get("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=20", timeout=60))
    out = []
    for e in d["events"]:
        cat = e["categories"][0]["id"] if e.get("categories") else "?"
        geo = e.get("geometry") or []
        if not geo:
            continue
        last = geo[-1]
        c = last["coordinates"]
        if last["type"] != "Point":
            try:
                ring = c[0]
                c = [sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)]
            except Exception:
                continue
        out.append({"id": e["id"], "title": e["title"], "cat": EONET_CAT.get(cat, cat), "lat": c[1], "lon": c[0],
                    "t": ground.iso2ts(last.get("date")), "mag": last.get("magnitudeValue"),
                    "unit": last.get("magnitudeUnit"),
                    "src": (e.get("sources") or [{}])[0].get("url"),
                    "track": [[g["coordinates"][1], g["coordinates"][0]] for g in geo if g["type"] == "Point"][-60:]})
    return out


def tornado():
    """Allerte NWS attive (USA) per tornado e temporali severi + segnalazioni SPC di oggi."""
    hdr = {"User-Agent": "live-world-globe (uso personale)", "Accept": "application/geo+json"}
    events = "Tornado Warning,Tornado Watch,Severe Thunderstorm Warning,Tornado Emergency"
    d = json.loads(_get("https://api.weather.gov/alerts/active?event=" + events.replace(" ", "%20"), hdr, 40))
    alerts = []
    for f in d.get("features", []):
        p = f["properties"]
        geom = f.get("geometry")
        polys = []
        if geom and geom["type"] == "Polygon":
            polys = [geom["coordinates"][0]]
        elif geom and geom["type"] == "MultiPolygon":
            polys = [pp[0] for pp in geom["coordinates"]]
        alerts.append({"id": p["id"], "event": p["event"], "area": p.get("areaDesc"), "sev": p.get("severity"),
                       "headline": p.get("headline"), "until": p.get("expires"), "sent": p.get("sent"),
                       "polys": [[[round(x, 3), round(y, 3)] for x, y in poly] for poly in polys]})
    reports = []
    try:
        txt = _get("https://www.spc.noaa.gov/climo/reports/today_torn.csv", timeout=30).decode("latin1")
        for row in csv.DictReader(io.StringIO(txt)):
            try:
                reports.append({"time": row.get("Time"), "f": row.get("F_Scale"), "loc": row.get("Location"),
                                "state": row.get("State"), "lat": float(row["Lat"]), "lon": float(row["Lon"]),
                                "comments": row.get("Comments")})
            except Exception:
                pass
    except Exception as e:
        print("[tornado] SPC:", e)
    return {"alerts": alerts, "reports": reports}


# ---------------------------------------------------------------- griglia meteo (Open-Meteo)
GRID_STEP = 15  # gradi (Open-Meteo: max 600 punti al minuto)


def weather_grid():
    def fetch():
        lats = list(range(-75, 76, GRID_STEP))
        lons = list(range(-180, 180, GRID_STEP))
        pts = [(a, o) for a in lats for o in lons]
        out = []
        for i in range(0, len(pts), 100):
            chunk = pts[i:i + 100]
            url = ("https://api.open-meteo.com/v1/forecast?latitude=" + ",".join(str(a) for a, _ in chunk) +
                   "&longitude=" + ",".join(str(o) for _, o in chunk) +
                   "&current=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,weather_code"
                   "&wind_speed_unit=ms")
            d = json.loads(_get(url, timeout=60))
            if isinstance(d, dict):
                d = [d]
            for (a, o), r in zip(chunk, d):
                c = r.get("current") or {}
                out.append([a, o, c.get("temperature_2m"), c.get("wind_speed_10m"), c.get("wind_direction_10m"),
                            c.get("cloud_cover"), c.get("precipitation"), c.get("weather_code")])
            time.sleep(1)
        return json.dumps({"step": GRID_STEP, "lats": lats, "lons": lons, "t": time.time(), "p": out}).encode()
    return _cache_file("wx-grid.json", 3600, fetch)


# ---------------------------------------------------------------- lanci di razzi
def launches():
    def fetch():
        d = json.loads(_get("https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=25&hide_recent_previous=true",
                            timeout=60))
        out = []
        for l in d.get("results", []):
            pad = l.get("pad") or {}
            try:
                lat, lon = float(pad.get("latitude")), float(pad.get("longitude"))
            except Exception:
                continue
            m = l.get("mission") or {}
            rk = ((l.get("rocket") or {}).get("configuration") or {})
            out.append({"id": l["id"], "name": l.get("name"), "net": l.get("net"),
                        "status": (l.get("status") or {}).get("name"),
                        "statusAbbrev": (l.get("status") or {}).get("abbrev"),
                        "provider": (l.get("launch_service_provider") or {}).get("name"),
                        "rocket": rk.get("full_name") or rk.get("name"),
                        "mission": m.get("name"), "missionDesc": m.get("description"),
                        "orbit": (m.get("orbit") or {}).get("name"),
                        "pad": pad.get("name"), "location": (pad.get("location") or {}).get("name"),
                        "lat": lat, "lon": lon, "image": l.get("image"),
                        "webcast": l.get("webcast_live"),
                        "vid": [v.get("url") for v in (l.get("vidURLs") or [])][:2]})
        return json.dumps(out).encode()
    return _cache_file("launches.json", 1800, fetch)


# ---------------------------------------------------------------- aeroporti
def airports():
    def fetch():
        txt = _get("https://davidmegginson.github.io/ourairports-data/airports.csv", timeout=90).decode("utf-8")
        out = []
        for r in csv.DictReader(io.StringIO(txt)):
            if r["type"] not in ("large_airport", "medium_airport") or r.get("scheduled_service") != "yes":
                continue
            if not r.get("iata_code"):
                continue
            out.append([r["iata_code"], r["ident"], r["name"], round(float(r["latitude_deg"]), 4),
                        round(float(r["longitude_deg"]), 4), r["municipality"], r["iso_country"],
                        1 if r["type"] == "large_airport" else 0])
        return json.dumps(out).encode()
    return _cache_file("airports.json", 30 * 86400, fetch)


# ---------------------------------------------------------------- stato
_ev_cache = {}


def cached_json(key, ttl, fn):
    now = time.time()
    with _lock:
        hit = _ev_cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    try:
        val = json.dumps(fn()).encode()
    except Exception:
        if hit:
            return hit[1]
        raise
    with _lock:
        _ev_cache[key] = (now, val)
    return val


def start():
    threading.Thread(target=lightning.loop, daemon=True).start()

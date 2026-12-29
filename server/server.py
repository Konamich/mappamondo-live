#!/usr/bin/env python3
"""
Server locale per il Mappamondo Voli Live.

Fa da proxy (con cache) verso le fonti dati reali, che non permettono
chiamate dirette dal browser:
  - OpenSky Network  -> posizioni di TUTTI gli aerei del mondo (ADS-B)
  - adsb.lol/adsb.fi -> dati live ad alta frequenza della zona inquadrata
                        (con tipo di aereo e immatricolazione)
  - adsbdb.com       -> rotta del volo (aeroporto di partenza / arrivo)
  - hexdb.io         -> dettagli aereo (modello, costruttore, proprietario)

  - Navi: Digitraffic (Baltico), Entur, MBTA e aisstream.io (mondo, chiave gratuita)
  - Treni: Digitraffic/VR, Amtraker (Amtrak, VIA Rail, Brightline), Entur, MBTA
  - Bus, tram e metro: Entur (Norvegia), MBTA (Boston)
  - Satelliti: CelesTrak (orbite calcolate in tempo reale nel browser)

Avvio:   python3 server.py        poi apri http://localhost:8765

Facoltativo: con un account gratuito OpenSky (API client) i dati globali
si aggiornano molto più spesso:
  OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... python3 server.py
"""
import gzip
import json
import os
import socket
import subprocess
import shutil
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

import extra
import ground
import routes
import world

PORT = int(os.environ.get("PORT", "8765"))
# 0.0.0.0 = raggiungibile anche dal telefono sulla stessa rete Wi-Fi
HOST = os.environ.get("HOST", "0.0.0.0")
ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(os.path.dirname(ROOT), "web")
UA = "live-flight-globe/1.0"

CLIENT_ID = os.environ.get("OPENSKY_CLIENT_ID")
CLIENT_SECRET = os.environ.get("OPENSKY_CLIENT_SECRET")
# Anonimo: ~400 crediti/giorno, una chiamata globale costa 4 -> ogni 15 min.
# Con account: 4000 crediti/giorno -> ogni 90 s.
GLOBAL_INTERVAL = 90 if CLIENT_ID else 900


def http_py(url, headers=None, data=None, timeout=45):
    """Come curl() ma senza processi esterni: per il cloud, dove i certificati di Python sono a posto."""
    if isinstance(data, str):
        data = data.encode()
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, "Accept-Encoding": "gzip", **(headers or {})})
    try:
        r = urllib.request.urlopen(req, timeout=timeout, context=_ssl_ctx)
    except urllib.error.HTTPError as e:
        r = e
    with r:
        body = r.read()
        hdrs = {k.lower(): v for k, v in r.headers.items()}
        if hdrs.get("content-encoding") == "gzip":
            body = gzip.decompress(body)
        return r.status, hdrs, body


_ssl_ctx = ssl.create_default_context()


def curl(url, headers=None, data=None, timeout=45):
    """HTTP GET/POST via curl (evita problemi di certificati SSL di Python su macOS)."""
    if ground.LITE or not shutil.which("curl"):
        return http_py(url, headers, data, timeout)
    cmd = ["curl", "-s", "-L", "--compressed", "-m", str(timeout), "-A", UA,
           "-D", "-", "-o", "-", url]
    for k, v in (headers or {}).items():
        cmd += ["-H", f"{k}: {v}"]
    if data is not None:
        cmd += ["--data", data]
    out = subprocess.run(cmd, capture_output=True, timeout=timeout + 5).stdout
    # separa header e body (possono esserci più blocchi header per redirect)
    status, hdrs, body = 0, {}, out
    while body.startswith(b"HTTP/"):
        head, _, body = body.partition(b"\r\n\r\n")
        lines = head.decode("latin1").split("\r\n")
        status = int(lines[0].split()[1])
        hdrs = {}
        for ln in lines[1:]:
            if ":" in ln:
                k, v = ln.split(":", 1)
                hdrs[k.strip().lower()] = v.strip()
    return status, hdrs, body


# ---------------------------------------------------------------- OpenSky
class OpenSky:
    def __init__(self):
        self.lock = threading.Lock()
        self.data = None          # bytes JSON
        self.fetched_at = 0
        self.next_at = 0
        self.remaining = None
        self.error = None
        self.token = None
        self.gz = (0, b"")
        self.token_exp = 0
        self.disk = os.path.join(ground.CACHE_DIR, "opensky.json")
        try:  # riparte subito con l'ultima fotografia, se recente (e risparmia crediti)
            at = os.path.getmtime(self.disk)
            if time.time() - at < 1500:
                with open(self.disk, "rb") as f:
                    self.data = f.read()
                self.fetched_at = at
                self.next_at = at + GLOBAL_INTERVAL
        except OSError:
            pass

    def _auth(self):
        if not CLIENT_ID:
            return {}
        if time.time() > self.token_exp - 60:
            st, _, body = curl(
                "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token",
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                data=urllib.parse.urlencode({
                    "grant_type": "client_credentials",
                    "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET}))
            j = json.loads(body)
            self.token = j["access_token"]
            self.token_exp = time.time() + j.get("expires_in", 1800)
        return {"Authorization": f"Bearer {self.token}"}

    def loop(self):
        while True:
            if time.time() >= self.next_at:
                self.refresh()
            time.sleep(2)

    def refresh(self):
        try:
            st, h, body = curl("https://opensky-network.org/api/states/all?extended=1",
                               headers=self._auth())
            rem = h.get("x-rate-limit-remaining")
            if rem is not None:
                self.remaining = int(rem)
            if st == 200 and body.startswith(b"{"):
                with self.lock:
                    self.data = body
                    self.fetched_at = time.time()
                    self.error = None
                try:
                    os.makedirs(ground.CACHE_DIR, exist_ok=True)
                    with open(self.disk + ".tmp", "wb") as f:
                        f.write(body)
                    os.replace(self.disk + ".tmp", self.disk)
                except OSError:
                    pass
                interval = GLOBAL_INTERVAL
                # se i crediti scarseggiano rallenta
                if self.remaining is not None and self.remaining < 40:
                    interval = max(interval, 3600)
                self.next_at = time.time() + interval
                print(f"[opensky] ok, {len(body)//1024} KB, crediti rimasti: {self.remaining}")
            else:
                retry = int(h.get("x-rate-limit-retry-after-seconds", "600"))
                self.error = f"OpenSky HTTP {st}"
                self.next_at = time.time() + min(max(retry, 60), 3600)
                print(f"[opensky] HTTP {st}, riprovo tra {retry}s")
        except Exception as e:  # rete assente ecc.
            self.error = str(e)
            self.next_at = time.time() + 120
            print("[opensky] errore:", e)


opensky = OpenSky()
STARTED = time.time()

# Fonti live ADS-B (stesso formato readsb). Hanno limiti di richieste:
# le alterniamo e, se una risponde 429, la mettiamo in pausa quanto chiede.
LIVE_SOURCES = [
    {"name": "adsb.lol", "point": "https://api.adsb.lol/v2/point/{lat}/{lon}/{r}",
     "hex": "https://api.adsb.lol/v2/hex/{hex}", "mil": "https://api.adsb.lol/v2/mil",
     "sqk": "https://api.adsb.lol/v2/sqk/{sqk}", "block": 0},
    {"name": "adsb.fi", "point": "https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{r}",
     "hex": "https://opendata.adsb.fi/api/v2/hex/{hex}", "mil": "https://opendata.adsb.fi/api/v2/mil",
     "sqk": "https://opendata.adsb.fi/api/v2/sqk/{sqk}", "block": 0},
]
_rr = [0]
_live_lock = threading.Lock()


_AC = ("hex", "flight", "r", "t", "desc", "ownOp", "lat", "lon", "alt_baro", "alt_geom", "gs", "track", "true_heading",
       "baro_rate", "geom_rate", "squawk", "category", "emergency", "dbFlags", "seen_pos")


def slim(a):
    """Solo i campi che l'app mostra: meno della metà dei dati sul telefono."""
    o = {k: a[k] for k in _AC if a.get(k) not in (None, "", "none", 0) or k == "gs" and k in a}
    if o.get("alt_baro") not in (None, "ground"):
        o.pop("alt_geom", None)
    if "track" in o:
        o.pop("true_heading", None)
        o["track"] = round(o["track"])
    if "baro_rate" in o:
        o.pop("geom_rate", None)
    for k in ("lat", "lon"):
        if k in o:
            o[k] = round(o[k], 4)
    if "flight" in o:
        o["flight"] = o["flight"].strip()
    if isinstance(o.get("gs"), float):
        o["gs"] = round(o["gs"])
    return o


def live_get(kind, **kw):
    n = len(LIVE_SOURCES)
    for i in range(n):
        src = LIVE_SOURCES[(_rr[0] + i) % n]
        with _live_lock:  # mai più di una richiesta al secondo per fonte
            now = time.time()
            if now < src["block"]:
                continue
            wait = max(0, src.get("next", 0) - now)
            if wait > 6:
                continue
            src["next"] = now + wait + 1.1
        if wait:
            time.sleep(wait)
        try:
            st, h, b = curl(src[kind].format(**kw), timeout=12)
        except Exception as e:
            print(f"[{src['name']}] {e}")
            continue
        if st == 429:
            ra = h.get("retry-after", "")
            wait = int(ra) if ra.isdigit() else 60
            src["block"] = time.time() + max(wait, 30)
            print(f"[{src['name']}] limite di richieste raggiunto, pausa di {wait}s")
            continue
        if st == 200 and b.startswith(b"{"):
            _rr[0] = (_rr[0] + 1) % n
            j = json.loads(b)
            ac = j.get("ac") or j.get("aircraft") or []
            return json.dumps({"now": j.get("now"), "ac": [slim(a) for a in ac], "src": src["name"]}, separators=(",", ":")).encode()
    return None


# ---------------------------------------------------------------- piccola cache
_cache = {}
_cache_lock = threading.Lock()


_key_locks = {}


def cached(key, ttl, fn, stale=600):
    """Cache con una sola richiesta alla volta per chiave.

    Se la fonte non risponde (errore o None) restituisce l'ultimo dato buono,
    finché non è più vecchio di `stale` secondi oltre la scadenza."""
    def fresh():
        with _cache_lock:
            return _cache.get(key)
    hit = fresh()
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    with _cache_lock:
        lock = _key_locks.setdefault(key, threading.Lock())
    with lock:
        hit = fresh()  # nel frattempo un'altra richiesta può averlo scaricato
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
        try:
            val = fn()
        except Exception:
            val = None
            if not hit:
                raise
        if val is None:
            return hit[1] if hit and time.time() - hit[0] < ttl + stale else None
        with _cache_lock:
            _cache[key] = (time.time(), val)
            if len(_cache) > 3000:
                for k in sorted(_cache, key=lambda k: _cache[k][0])[:1000]:
                    _cache.pop(k, None)
                    _key_locks.pop(k, None)
        return val


STATIC_GZ = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
             ".json": "application/json", ".webmanifest": "application/manifest+json"}
_gz = {}  # file della pagina già compressi


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 40  # una connessione muta non può tenere occupato il server
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".webmanifest": "application/manifest+json", ".js": "text/javascript"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB, **kw)

    def log_message(self, fmt, *args):
        # solo gli errori: un registro infinito riempirebbe il disco
        if len(args) > 1 and str(args[1]).startswith("5"):
            super().log_message(fmt, *args)

    def end_headers(self):
        if self.path.startswith("/api/"):
            # l'app può stare su un altro indirizzo (es. GitHub Pages): i dati sono pubblici
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Expose-Headers", "X-Fetched-At, X-Next-At, X-Credits, X-Error")
        elif self.path.startswith(("/vendor/", "/img/", "/icons/")):
            self.send_header("Cache-Control", "public, max-age=604800")
        else:
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except (ConnectionError, TimeoutError, socket.timeout):
            self.close_connection = True  # il telefono ha chiuso o cambiato rete: normale

    def send_bytes(self, body, ctype, status=200, extra=None):
        if ground.LITE and self.path.startswith("/api/global") and len(body) > 100000 and "gzip" in (self.headers.get("Accept-Encoding") or ""):
            with opensky.lock:  # si comprime una volta sola per tutti
                if opensky.gz[0] != opensky.fetched_at:
                    opensky.gz = (opensky.fetched_at, gzip.compress(body, 6))
                body = opensky.gz[1]
            extra = {**(extra or {}), "Content-Encoding": "gzip", "Vary": "Accept-Encoding"}
            zipped = False
        else:
            zipped = len(body) > 1200 and ctype != "image/png" and "gzip" in (self.headers.get("Accept-Encoding") or "")
        if zipped:
            body = gzip.compress(body, 4 if ground.LITE else 6)
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        if zipped:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(body)

    def is_owner(self):
        """Solo chi usa il Mac stesso può cambiare le impostazioni (non il telefono né il link pubblico)."""
        if self.headers.get("Cf-Connecting-Ip") or self.headers.get("X-Forwarded-For"):
            return False
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def send_json(self, body, status=200, extra=None):
        if body is None:
            body, status = {"error": "dato non disponibile"}, 502
        if isinstance(body, (dict, list)):
            body = json.dumps(body, separators=(",", ":")).encode()
        self.send_bytes(body, "application/json", status, {"Cache-Control": "no-store", **(extra or {})})

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        p = u.path
        try:
            if p == "/api/global":
                with opensky.lock:
                    data, at = opensky.data, opensky.fetched_at
                meta = {"X-Fetched-At": int(at), "X-Next-At": int(opensky.next_at),
                        "X-Credits": opensky.remaining if opensky.remaining is not None else "",
                        "X-Error": opensky.error or ""}
                if not data or q.get("since", [""])[0] == str(int(at)):
                    return self.send_json({"states": None, "same": bool(data)}, 200, meta)  # già sul telefono: niente da rimandare
                return self.send_json(data, 200, meta)

            if p == "/api/region":
                lat = round(float(q["lat"][0]))
                lon = round(float(q["lon"][0]))
                r = max(30, min(int(float(q.get("r", ["250"])[0])), 250))

                def f():
                    return live_get("point", lat=lat, lon=lon, r=r)
                b = cached(("reg", lat, lon, r), 6, f, stale=30)
                return self.send_json(b or b'{"ac":[]}')

            if p.startswith("/api/route/"):
                cs = urllib.parse.quote(p.rsplit("/", 1)[1].strip().upper())

                def f():
                    st, _, b = curl(f"https://api.adsbdb.com/v0/callsign/{cs}", timeout=15)
                    return b if st in (200, 404) else None  # gli errori temporanei non vanno in cache
                return self.send_json(cached(("route", cs), 3600, f, stale=86400) or {"response": "error"})

            if p.startswith("/api/aircraft/"):
                hx = urllib.parse.quote(p.rsplit("/", 1)[1].strip().upper())

                def f():
                    out = {}
                    st, _, b = curl(f"https://hexdb.io/api/v1/aircraft/{hx}", timeout=15)
                    if st == 200 and b.startswith(b"{"):
                        out["hexdb"] = json.loads(b)
                    st, _, b = curl(f"https://api.adsbdb.com/v0/aircraft/{hx}", timeout=15)
                    if st == 200 and b.startswith(b"{"):
                        out["adsbdb"] = json.loads(b).get("response")
                    return json.dumps(out).encode()
                return self.send_json(cached(("ac", hx), 86400, f))

            if p == "/api/airx":
                def f():
                    out = []
                    b = live_get("mil")
                    if b:
                        out += json.loads(b)["ac"]
                    seen = {a.get("hex") for a in out}
                    for sq in ("7700", "7600", "7500"):
                        time.sleep(1.2)
                        b = live_get("sqk", sqk=sq)
                        if b:
                            out += [a for a in json.loads(b)["ac"] if a.get("hex") not in seen]
                    return json.dumps({"now": time.time(), "ac": out}).encode()
                return self.send_json(cached("airx", 60, f))

            if p.startswith("/api/events/"):
                what = p.rsplit("/", 1)[1]
                fns = {"quakes": (world.quakes, 120), "cyclones": (world.cyclones, 900),
                       "eonet": (world.eonet, 1800), "tornado": (world.tornado, 120),
                       "launches": (lambda: json.loads(world.launches()), 600),
                       "airports": (lambda: json.loads(world.airports()), 86400)}
                if what not in fns:
                    return self.send_json({"error": "evento sconosciuto"}, 404)
                fn, ttl = fns[what]
                return self.send_json(world.cached_json(what, ttl, fn))

            if p == "/api/lightning":
                since = float(q.get("since", ["0"])[0])
                since = max(since, time.time() - 900)
                return self.send_json({"now": time.time(), "s": world.lightning.since(since)})

            if p == "/api/wx/grid":
                return self.send_json(world.weather_grid())

            if p == "/api/wx/radar":
                def f():
                    st, _, b = curl("https://api.rainviewer.com/public/weather-maps.json", timeout=20)
                    return b if st == 200 else None
                b = cached("rvmeta", 120, f)
                return self.send_json(b or b'{}')

            if p.startswith("/api/img/"):
                return self.send_img(p, q)

            if p.startswith("/api/sonde/"):
                serial = p.rsplit("/", 1)[1]
                return self.send_json(cached(("sonde", serial), 30, lambda: json.dumps(extra.sonde_track(serial)).encode()))

            if p.startswith("/api/layer/"):
                kind = p.rsplit("/", 1)[1]
                if kind not in ("ship", "train", "transit", "balloon"):
                    return self.send_json({"error": "tipo sconosciuto"}, 400)
                try:
                    la, lo, d = (float(x) for x in q["near"][0].split(","))
                    near = (la, lo, max(1.0, min(d, 90.0)))
                except (KeyError, ValueError):
                    near = None
                return self.send_json(ground.layer(kind, near))

            if p.startswith("/api/obj/"):
                oid = urllib.parse.unquote(p.split("/api/obj/", 1)[1])
                r = ground.find(oid)
                if not r:
                    return self.send_json({"error": "non trovato"}, 404)
                r = dict(r)
                if oid.startswith("fi") and r.get("kind") == "train":
                    r.update(cached(("fitrain", oid), 30,
                                    lambda: ground.finland_train(r["trainNumber"], r["departureDate"])) or {})
                return self.send_json(r)

            if p.startswith("/api/tle/"):
                g = p.rsplit("/", 1)[1]
                body = ground.tle(g)
                return self.send_bytes(body, "text/plain")

            if p == "/api/status":
                cfg = ground.load_config()
                return self.send_json({"sources": ground.status(), "lite": ground.LITE,
                                       "opensky": {"fetched": int(opensky.fetched_at), "credits": opensky.remaining,
                                                   "error": opensky.error},
                                       "lightning": world.lightning.status(),
                                       "ok": True, "uptime": int(time.time() - STARTED),
                                       "can_config": self.is_owner(),
                                       "aisstream_key_set": bool(cfg.get("aisstream_key") or os.environ.get("AISSTREAM_API_KEY"))})

            if p.startswith("/api/live/"):
                hx = urllib.parse.quote(p.rsplit("/", 1)[1].strip().lower())

                def f():
                    return live_get("hex", hex=hx)
                b = cached(("live", hx), 4, f)
                return self.send_json(b or b'{"ac":[]}')
        except Exception as e:
            return self.send_json({"error": str(e)}, 502)

        if p.startswith("/api/"):
            return self.send_json({"error": "non trovato"}, 404)
        # dalla cartella web/ si serve tutto tranne i file nascosti e gli elenchi di cartelle
        if any(part.startswith(".") for part in p.split("/")) or (p != "/" and p.endswith("/")):
            return self.send_json({"error": "non disponibile"}, 404)
        name = os.path.join(WEB, "index.html" if p == "/" else urllib.parse.unquote(p).lstrip("/"))
        ctype = STATIC_GZ.get(os.path.splitext(name)[1])
        if ctype and "gzip" in (self.headers.get("Accept-Encoding") or "") and os.path.realpath(name).startswith(os.path.realpath(WEB) + os.sep) and os.path.isfile(name):
            st = os.stat(name)
            tag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
            if self.headers.get("If-None-Match") == tag:
                self.send_response(304)
                self.send_header("ETag", tag)
                self.end_headers()
                return None
            hit = _gz.get(name)
            if not hit or hit[0] != tag:
                with open(name, "rb") as f:
                    hit = _gz[name] = (tag, gzip.compress(f.read(), 7))
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
            self.send_header("ETag", tag)
            self.send_header("Content-Length", str(len(hit[1])))
            self.end_headers()
            self.wfile.write(hit[1])
            return None
        return super().do_GET()

    def send_img(self, p, q):
        what = p.split("/")[3]
        if what == "clouds":
            size = "2048x1024" if q.get("s", [""])[0] == "m" else "4096x2048"  # telefono: immagine più leggera
            body = world._cache_file(f"clouds-{size}.png", 3600, lambda: world._get(
                f"https://clouds.matteason.co.uk/images/{size}/clouds-alpha.png", timeout=120))
        elif what == "precip":
            url = ("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap"
                   "&VERSION=1.3.0&LAYERS=IMERG_Precipitation_Rate_30min&CRS=EPSG:4326&BBOX=-90,-180,90,180"
                   "&WIDTH=2048&HEIGHT=1024&FORMAT=image/png&TRANSPARENT=true")
            body = world._cache_file("precip.png", 1800, lambda: world._get(url, timeout=120))
        elif what == "radar":
            # /api/img/radar/<path-hash>/<z>/<x>/<y>
            parts = p.split("/")
            h, z, x, y = parts[4], int(parts[5]), int(parts[6]), int(parts[7])
            if not h.isalnum() or z > 6:
                return self.send_json({"error": "parametri"}, 400)

            def f():
                st, _, b = curl(f"https://tilecache.rainviewer.com/v2/radar/{h}/256/{z}/{x}/{y}/2/1_1.png", timeout=20)
                return b if st == 200 else b""
            body = cached(("rv", h, z, x, y), 1800, f)
        else:
            return self.send_json({"error": "immagine sconosciuta"}, 404)
        if not body:
            return self.send_json({"error": "immagine non disponibile"}, 502)
        return self.send_bytes(body, "image/png", 200, {"Cache-Control": "max-age=600"})

    def do_POST(self):
        if self.path == "/api/routes":
            n = int(self.headers.get("Content-Length") or 0)
            try:
                cs = json.loads(self.rfile.read(min(n, 600000)) or b"{}").get("cs") or []
            except Exception:
                return self.send_json({"error": "richiesta non valida"}, 400)
            cs = [c for c in cs if isinstance(c, str)]
            if ground.LITE:
                found = routes.lookup_db(cs)
                return self.send_json(found, 200) if found else self.send_json({"error": "tratte non preparate"}, 404)
            return self.send_json(routes.lookup(cs))
        if self.path != "/api/config":
            return self.send_json({"error": "non trovato"}, 404)
        if not self.is_owner():
            return self.send_json({"error": "le impostazioni si cambiano solo dal Mac"}, 403)
        origin = self.headers.get("Origin")
        if origin and urllib.parse.urlparse(origin).netloc != self.headers.get("Host"):
            return self.send_json({"error": "richiesta da un altro sito rifiutata"}, 403)
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(min(n, 10000)) or b"{}")
        cfg = ground.load_config()
        key = (body.get("aisstream_key") or "").strip()
        if key:
            cfg["aisstream_key"] = key
        elif "aisstream_key" in body:
            cfg.pop("aisstream_key", None)
        ground.save_config(cfg)
        return self.send_json({"ok": True})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128


def watchdog(threads):
    """Ogni 30 secondi controlla che ogni lavoro in sottofondo sia vivo e riavvia chi si è fermato."""
    while True:
        time.sleep(30)
        try:
            ground.watchdog()
            for name, (t, target) in list(threads.items()):
                if not t.is_alive():
                    print(f"[watchdog] {name} si era fermato: lo riavvio")
                    t = threading.Thread(target=target, daemon=True)
                    t.start()
                    threads[name] = (t, target)
        except Exception as e:
            print("[watchdog]", e)


def main():
    ground.curl = curl
    extra.register()
    ground.start()
    threads = {}
    jobs = [("opensky", opensky.loop)]
    if not ground.LITE:
        jobs += [("fulmini", world.lightning.loop), ("tratte", routes.loop)]
    for name, target in jobs:
        t = threading.Thread(target=target, daemon=True)
        t.start()
        threads[name] = (t, target)
    threading.Thread(target=watchdog, args=(threads,), daemon=True).start()
    print(f"Mappamondo Live -> http://localhost:{PORT}   (OpenSky {'con account' if CLIENT_ID else 'anonimo'}, "
          f"globale ogni {GLOBAL_INTERVAL}s)", flush=True)
    if HOST != "127.0.0.1":
        try:
            ip = subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()
            if ip:
                print(f"Dal telefono (stessa rete Wi-Fi) -> http://{ip}:{PORT}", flush=True)
        except Exception:
            pass
    Server((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()

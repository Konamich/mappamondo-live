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
import json
import os
import subprocess
import threading
import time
import urllib.parse
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

import extra
import ground
import routes
import world

PORT = int(os.environ.get("PORT", "8765"))
# 0.0.0.0 = raggiungibile anche dal telefono sulla stessa rete Wi-Fi
HOST = os.environ.get("HOST", "0.0.0.0")
ROOT = os.path.dirname(os.path.abspath(__file__))
UA = "live-flight-globe/1.0"

CLIENT_ID = os.environ.get("OPENSKY_CLIENT_ID")
CLIENT_SECRET = os.environ.get("OPENSKY_CLIENT_SECRET")
# Anonimo: ~400 crediti/giorno, una chiamata globale costa 4 -> ogni 15 min.
# Con account: 4000 crediti/giorno -> ogni 90 s.
GLOBAL_INTERVAL = 90 if CLIENT_ID else 900


def curl(url, headers=None, data=None, timeout=45):
    """HTTP GET/POST via curl (evita problemi di certificati SSL di Python su macOS)."""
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
        self.token_exp = 0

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


def live_get(kind, **kw):
    n = len(LIVE_SOURCES)
    for i in range(n):
        src = LIVE_SOURCES[(_rr[0] + i) % n]
        if time.time() < src["block"]:
            continue
        st, h, b = curl(src[kind].format(**kw), timeout=20)
        if st == 429:
            wait = int(h.get("retry-after", "60"))
            src["block"] = time.time() + max(wait, 30)
            print(f"[{src['name']}] limite di richieste raggiunto, pausa di {wait}s")
            continue
        if st == 200 and b.startswith(b"{"):
            _rr[0] = (_rr[0] + 1) % n
            j = json.loads(b)
            ac = j.get("ac") or j.get("aircraft") or []
            return json.dumps({"now": j.get("now"), "ac": ac, "src": src["name"]}).encode()
    return None


# ---------------------------------------------------------------- piccola cache
_cache = {}
_cache_lock = threading.Lock()


def cached(key, ttl, fn):
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _cache_lock:
        _cache[key] = (now, val)
        if len(_cache) > 5000:
            for k in sorted(_cache, key=lambda k: _cache[k][0])[:1000]:
                _cache.pop(k, None)
    return val


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):
        if not self.path.startswith("/api/"):
            return
        super().log_message(fmt, *args)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            # la pagina va sempre ricaricata aggiornata (telefoni e browser la tengono in cache)
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def is_owner(self):
        """Solo chi usa il Mac stesso può cambiare le impostazioni (non il telefono né il link pubblico)."""
        if self.headers.get("Cf-Connecting-Ip") or self.headers.get("X-Forwarded-For"):
            return False
        return self.client_address[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1")

    def send_json(self, body, status=200, extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(body)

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
                if not data:
                    return self.send_json({"states": None, "pending": True}, 200, meta)
                return self.send_json(data, 200, meta)

            if p == "/api/region":
                lat = round(float(q["lat"][0]))
                lon = round(float(q["lon"][0]))
                r = min(int(float(q.get("r", ["250"])[0])), 250)

                def f():
                    return live_get("point", lat=lat, lon=lon, r=r)
                b = cached(("reg", lat, lon, r), 6, f)
                if b is None:
                    with _cache_lock:
                        _cache.pop(("reg", lat, lon, r), None)
                    b = b'{"ac":[]}'
                return self.send_json(b)

            if p.startswith("/api/route/"):
                cs = urllib.parse.quote(p.rsplit("/", 1)[1].strip().upper())

                def f():
                    st, _, b = curl(f"https://api.adsbdb.com/v0/callsign/{cs}", timeout=15)
                    return b if st in (200, 404) else b'{"response":"error"}'
                return self.send_json(cached(("route", cs), 3600, f))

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
                return self.send_json(ground.layer(kind))

            if p.startswith("/api/obj/"):
                oid = urllib.parse.unquote(p.split("/api/obj/", 1)[1])
                r = ground.find(oid)
                if not r:
                    return self.send_json({"error": "non trovato"}, 404)
                r = dict(r)
                if oid.startswith("fi") and r.get("kind") == "train":
                    r.update(cached(("fitrain", oid), 30,
                                    lambda: ground.finland_train(r["trainNumber"], r["departureDate"])))
                return self.send_json(r)

            if p.startswith("/api/tle/"):
                g = p.rsplit("/", 1)[1]
                body = ground.tle(g)
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(body)
                return

            if p == "/api/status":
                cfg = ground.load_config()
                return self.send_json({"sources": ground.status(),
                                       "opensky": {"fetched": int(opensky.fetched_at), "credits": opensky.remaining,
                                                   "error": opensky.error},
                                       "lightning": world.lightning.status(),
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

        if p == "/":
            self.path = "/index.html"
        elif p != "/index.html":  # serve solo la pagina, nessun altro file della cartella
            return self.send_json({"error": "non disponibile"}, 404)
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
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Cache-Control", "max-age=600")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path == "/api/routes":
            n = int(self.headers.get("Content-Length") or 0)
            try:
                cs = json.loads(self.rfile.read(min(n, 600000)) or b"{}").get("cs") or []
            except Exception:
                return self.send_json({"error": "richiesta non valida"}, 400)
            return self.send_json(routes.lookup([c for c in cs if isinstance(c, str)]))
        if self.path != "/api/config":
            return self.send_json({"error": "non trovato"}, 404)
        if not self.is_owner():
            return self.send_json({"error": "le impostazioni si cambiano solo dal Mac"}, 403)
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


if __name__ == "__main__":
    ground.curl = curl
    extra.register()
    ground.start()
    world.start()
    routes.start()
    threading.Thread(target=opensky.loop, daemon=True).start()
    mode = "account OpenSky" if CLIENT_ID else "anonimo"
    print(f"Mappamondo voli live -> http://localhost:{PORT}   (OpenSky {mode}, "
          f"globale ogni {GLOBAL_INTERVAL}s)")
    if HOST != "127.0.0.1":
        try:
            ip = subprocess.run(["ipconfig", "getifaddr", "en0"], capture_output=True, text=True).stdout.strip()
            if ip:
                print(f"Dal telefono (stessa rete Wi-Fi) -> http://{ip}:{PORT}")
        except Exception:
            pass
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()

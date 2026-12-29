"""
Altre fonti di mezzi live, registrate in ground.SOURCES:

  - Paesi Bassi (OVapi GTFS-realtime): bus, tram, metro e traghetti di tutto il paese
  - Helsinki (HSL, MQTT): tutti i mezzi pubblici, posizione ogni secondo
  - Italia (ViaggiaTreno): treni Trenitalia/regionali, posizione STIMATA tra le
    stazioni in base a orari reali e ritardo (non esiste un GPS pubblico)
  - Radiosonde (SondeHub): palloni sonda meteo in volo in tutto il mondo
"""
import html
import http.client
import json
import math
import os
import socket
import ssl
import struct
import threading
import time
import urllib.parse
from datetime import datetime
from zoneinfo import ZoneInfo

import ground
from ground import Source, bearing, iso2ts

BROWSER_UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")


def dist_m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371000 * math.asin(min(1, math.sqrt(a)))


def tls(host, port):
    try:
        ctx = ssl.create_default_context(cafile="/etc/ssl/cert.pem")
    except Exception:
        ctx = ssl.create_default_context()
    return ctx.wrap_socket(socket.create_connection((host, port), timeout=30), server_hostname=host)


# ---------------------------------------------------------------- protobuf minimale (GTFS-realtime)
def _varint(b, i):
    r = s = 0
    while True:
        x = b[i]
        i += 1
        r |= (x & 0x7F) << s
        s += 7
        if x < 0x80:
            return r, i


def pb(b):
    """Decodifica un messaggio protobuf in {campo: [valori]} (bytes per i sotto-messaggi)."""
    out = {}
    i, n = 0, len(b)
    while i < n:
        k, i = _varint(b, i)
        f, w = k >> 3, k & 7
        if w == 0:
            v, i = _varint(b, i)
        elif w == 1:
            v = struct.unpack("<d", b[i:i + 8])[0]
            i += 8
        elif w == 5:
            v = struct.unpack("<f", b[i:i + 4])[0]
            i += 4
        elif w == 2:
            ln, i = _varint(b, i)
            v = b[i:i + ln]
            i += ln
        else:
            break
        out.setdefault(f, []).append(v)
    return out


# ---------------------------------------------------------------- Paesi Bassi
class NLTransit(Source):
    name = "OVapi (Paesi Bassi)"
    interval = 30

    def __init__(self):
        super().__init__()
        self.lines = {}
        self.lines_at = 0
        self.prev = {}

    def load_lines(self):
        if time.time() - self.lines_at < 6 * 3600:
            return
        try:
            d = ground.getjson("http://v0.ovapi.nl/line/", timeout=60)
            lines = {}
            for v in d.values():
                lines.setdefault(v["LinePlanningNumber"], v)
            self.lines = lines
            self.lines_at = time.time()
        except Exception as e:
            print("[ovapi] linee non disponibili:", e)
            self.lines_at = time.time() - 5 * 3600

    def fetch(self):
        self.load_lines()
        st, _, b = ground.curl("http://gtfs.ovapi.nl/nl/vehiclePositions.pb", timeout=40)
        if st == 429:
            self.interval = 60
            return None
        if st != 200:
            raise RuntimeError(f"HTTP {st}")
        self.interval = 45 if ground.LITE else 30
        out = {}
        now = time.time()
        for ent in pb(b).get(2, []):
            e = pb(ent)
            if 4 not in e:
                continue
            eid = e[1][0].decode(errors="replace")
            v = pb(e[4][0])
            if 2 not in v:
                continue
            pos = pb(v[2][0])
            lat, lon = pos.get(1, [None])[0], pos.get(2, [None])[0]
            if not lat or not lon:
                continue
            t = v.get(5, [now])[0]
            parts = eid.split(":")
            agency = parts[1] if len(parts) > 2 else "?"
            lpn = parts[2] if len(parts) > 2 else ""
            info = self.lines.get(lpn) or {}
            tt = info.get("TransportType", "BUS")
            if tt == "BOAT":
                kind, sub = "ship", "passeggeri"
            else:
                kind, sub = "transit", {"TRAM": "tram", "METRO": "metro"}.get(tt, "bus")
            vid = "nl" + eid.split(":", 1)[-1].replace(":", "-")
            hdg, spd = None, 0.0
            pv = self.prev.get(vid)
            if pv and t > pv[2]:
                d = dist_m(pv[0], pv[1], lat, lon)
                if d > 5:
                    hdg = bearing(pv[0], pv[1], lat, lon)
                    spd = min(d / (t - pv[2]), 40)
                else:
                    hdg = pv[3]
            if pv and (pv[0], pv[1]) == (lat, lon):
                self.prev[vid] = pv
            else:
                self.prev[vid] = (lat, lon, t, hdg)
            pub = info.get("LinePublicNumber") or lpn
            out[vid] = {"id": vid, "kind": kind, "sub": sub, "lat": lat, "lon": lon, "spd": spd, "hdg": hdg,
                        "t": t, "name": f"{pub} {info.get('LineName', '')}".strip()[:60],
                        "src": "OVapi (Paesi Bassi)", "line": pub, "lineName": info.get("LineName"),
                        "operator": agency, "mode": tt.lower(), "country": "Paesi Bassi"}
        for k in [k for k, p in self.prev.items() if now - p[2] > 1800]:
            del self.prev[k]
        return out


# ---------------------------------------------------------------- Helsinki (MQTT)
HSL_MODES = {"bus": ("transit", "bus"), "ubus": ("transit", "bus"), "tram": ("transit", "tram"),
             "metro": ("transit", "metro"), "train": ("train", "helsinki"), "ferry": ("ship", "passeggeri"),
             "robot": ("transit", "bus")}


class HSL(Source):
    name = "HSL (Helsinki)"

    def __init__(self):
        super().__init__()
        self.connected = False
        self.msgs = 0

    def status(self):
        s = super().status()
        s.update(connected=self.connected, msgs=self.msgs)
        return s

    def loop(self):
        while True:
            try:
                self.run()
            except Exception as e:
                self.error = str(e)[:200]
                print("[hsl] disconnesso:", e)
            self.connected = False
            time.sleep(15)

    @staticmethod
    def _rl(n):
        out = b""
        while True:
            d = n % 128
            n //= 128
            out += bytes([d | (0x80 if n else 0)])
            if not n:
                return out

    @staticmethod
    def _str(s):
        b = s.encode()
        return struct.pack(">H", len(b)) + b

    def run(self):
        s = socket.create_connection(("mqtt.hsl.fi", 1883), timeout=30)  # dati pubblici, porta in chiaro
        cid = "globe-" + os.urandom(4).hex()
        var = self._str("MQTT") + bytes([4, 0x02]) + struct.pack(">H", 60)
        pay = self._str(cid)
        s.sendall(b"\x10" + self._rl(len(var + pay)) + var + pay)
        topic = "/hfp/v2/journey/ongoing/vp/#"
        body = struct.pack(">H", 1) + self._str(topic) + b"\x00"
        s.sendall(b"\x82" + self._rl(len(body)) + body)
        s.settimeout(60)
        self.connected = True
        self.error = None
        print("[hsl] connesso a mqtt.hsl.fi")
        buf = b""
        last_ping = last_prune = time.time()
        while True:
            # leggi un pacchetto
            while True:
                if len(buf) >= 2:
                    mult, ln, i = 1, 0, 1
                    ok = False
                    while i < len(buf) and i < 5:
                        d = buf[i]
                        ln += (d & 127) * mult
                        mult *= 128
                        i += 1
                        if not d & 128:
                            ok = True
                            break
                    if ok and len(buf) >= i + ln:
                        typ, pkt, buf = buf[0] >> 4, buf[i:i + ln], buf[i + ln:]
                        break
                chunk = s.recv(262144)
                if not chunk:
                    raise RuntimeError("connessione chiusa")
                buf += chunk
            if typ == 3:
                tl = struct.unpack(">H", pkt[:2])[0]
                self.handle(pkt[2:2 + tl].decode(errors="replace"), pkt[2 + tl:])
            now = time.time()
            if now - last_ping > 30:
                s.sendall(b"\xc0\x00")
                last_ping = now
            if now - last_prune > 30:
                last_prune = now
                self.ok_at = now
                with self.lock:
                    for k in [k for k, r in self.records.items() if now - r["t"] > 180]:
                        del self.records[k]

    def handle(self, topic, payload):
        self.msgs += 1
        try:
            vp = json.loads(payload)["VP"]
        except Exception:
            return
        lat, lon = vp.get("lat"), vp.get("long")
        if lat is None or lon is None:
            return
        tp = topic.split("/")
        mode = tp[6] if len(tp) > 6 else "bus"
        kind, sub = HSL_MODES.get(mode, ("transit", "bus"))
        vid = f"hsl{vp.get('oper')}-{vp.get('veh')}"
        head = urllib.parse.unquote(tp[11]) if len(tp) > 11 else ""
        line = vp.get("desi") or ""
        dl = vp.get("dl")
        rec = {"id": vid, "kind": kind, "sub": sub, "lat": lat, "lon": lon, "spd": vp.get("spd") or 0,
               "hdg": vp.get("hdg"), "t": iso2ts(vp.get("tst")) or time.time(),
               "name": f"{line} → {head}" if head else line, "src": "HSL (Helsinki)",
               "line": line, "dest": head, "mode": mode, "operator": vp.get("oper"),
               "vehicleLabel": vp.get("veh"), "delay": round(-dl / 60) if isinstance(dl, (int, float)) else None,
               "occupancy": vp.get("occu"), "start": vp.get("start"), "country": "Finlandia"}
        with self.lock:
            self.records[vid] = rec


class HSLFeed(Source):
    """Helsinki per la modalità cloud: una fotografia ogni 20 s invece di mille messaggi al secondo."""
    name = "HSL (Helsinki)"
    interval = 20

    def fetch(self):
        st, _, b = ground.curl("https://realtime.hsl.fi/realtime/vehicle-positions/v2/hsl", timeout=30)
        if st != 200:
            raise RuntimeError(f"HTTP {st}")
        out, now = {}, time.time()
        for ent in pb(b).get(2, []):
            v = pb(pb(ent).get(4, [b""])[0])
            if 2 not in v or 1 not in v:
                continue
            p, trip, t = pb(v[2][0]), pb(v[1][0]), v.get(5, [now])[0]
            if 1 not in p or now - t > 300:
                continue
            rid = trip.get(5, [b""])[0].decode()
            veh = pb(v[8][0]).get(1, [b"?"])[0].decode() if 8 in v else rid
            if rid.startswith("31M"):
                kind, sub, line = "transit", "metro", rid[2:4]
            elif rid.startswith("300"):
                kind, sub, line = "train", "helsinki", rid[4:]
            elif rid.startswith("1019"):
                kind, sub, line = "ship", "passeggeri", rid[1:].lstrip("0")
            else:
                line = rid[1:].lstrip("0")
                num = "".join(c for c in line if c.isdigit())
                kind, sub = "transit", "tram" if rid[:2] == "10" and num and int(num) <= 15 else "bus"
            vid = "hsl" + veh.replace("/", "-")
            out[vid] = {"id": vid, "kind": kind, "sub": sub, "lat": p[1][0], "lon": p[2][0], "spd": p.get(5, [0])[0],
                        "hdg": p.get(3, [None])[0], "t": t, "name": f"Linea {line}", "src": "HSL (Helsinki)", "line": line,
                        "vehicleLabel": veh, "country": "Finlandia"}
        return out


# ---------------------------------------------------------------- Italia (ViaggiaTreno, posizione stimata)
VT = "http://www.viaggiatreno.it/infomobilita/resteasy/viaggiatreno"
ROME = ZoneInfo("Europe/Rome")


_vt = threading.local()  # un collegamento aperto per ogni lavoro: molto più leggero che riaprirlo ogni volta


def _vt_request(path, timeout):
    for attempt in (0, 1):
        c = getattr(_vt, "c", None)
        if c is None:
            c = _vt.c = http.client.HTTPConnection("www.viaggiatreno.it", timeout=timeout)
        try:
            c.request("GET", VT.split("viaggiatreno.it", 1)[1] + path, headers={"User-Agent": BROWSER_UA})
            r = c.getresponse()
            return r.status, r.read()
        except (http.client.HTTPException, OSError):
            c.close()
            _vt.c = None
            if attempt:
                raise


def vt_get(path, timeout=20):
    st, b = _vt_request(path, timeout)
    if st == 204 or (st == 200 and not b.strip()):
        return None
    if st != 200:
        raise RuntimeError(f"ViaggiaTreno HTTP {st}")
    return json.loads(b)


def vt_now():
    return urllib.parse.quote(datetime.now(ROME).strftime("%a %b %d %Y %H:%M:%S GMT%z"))


def clean(s):
    return " ".join(html.unescape(str(s or "")).split())


def ms(t):
    return int(t * 1000) if t else None


class ItalyTrains(Source):
    name = "ViaggiaTreno (Italia, stimati)"

    def __init__(self):
        super().__init__()
        self.stations = {}   # cod -> (lat, lon, nome)
        self.hubs = []
        self.trains = {}     # key -> dati andamento
        self.discovered_at = 0
        self.req_err = 0

    def load_stations(self):
        path = os.path.join(ground.CACHE_DIR, "it-stations.json")
        if not os.path.exists(path):  # copia inclusa nel progetto: si parte subito
            path = os.path.join(ground.ROOT, "data", "it-stations.json")
        if os.path.exists(path):
            with open(path) as f:
                d = json.load(f)
        else:
            d = {"st": {}, "hubs": []}
            for reg in range(0, 23):
                try:
                    for s in vt_get(f"/elencoStazioni/{reg}") or []:
                        if not s.get("lat"):
                            continue
                        cod = s["codStazione"]
                        nome = (s.get("localita") or {}).get("nomeLungo") or cod
                        d["st"][cod] = [s["lat"], s["lon"], nome.title()]
                        if s.get("tipoStazione") == 1 and cod not in d["hubs"]:
                            d["hubs"].append(cod)
                except Exception as e:
                    print(f"[italia] regione {reg}: {e}")
                time.sleep(0.3)
            os.makedirs(ground.CACHE_DIR, exist_ok=True)
            if d["st"]:
                with open(path, "w") as f:
                    json.dump(d, f)
        self.stations = {k: tuple(v) for k, v in d["st"].items()}
        self.hubs = d["hubs"]
        print(f"[italia] {len(self.stations)} stazioni, {len(self.hubs)} stazioni principali")

    def discover_loop(self):
        while True:
            try:
                if self.stations:
                    self.discover()
                    time.sleep(600)
                    continue
            except Exception as e:
                print("[italia] ricerca treni:", e)
            time.sleep(15)

    def discover(self):
        ds = vt_now()
        found = 0
        for cod in self.hubs:
            for what in ("partenze", "arrivi"):
                try:
                    lst = vt_get(f"/{what}/{cod}/{ds}") or []
                except Exception:
                    time.sleep(2)
                    continue
                for t in lst:
                    orig = t.get("codOrigine")
                    if not orig or not t.get("numeroTreno"):
                        continue
                    key = f"{orig}/{t['numeroTreno']}/{t.get('dataPartenzaTreno')}"
                    if key not in self.trains:
                        self.trains[key] = {"next": 0}
                        found += 1
                time.sleep(0.25)
        self.discovered_at = time.time()
        print(f"[italia] scoperti {found} nuovi treni, totale {len(self.trains)}")

    def board(self, cod, what):
        """Tabellone di una stazione, ridotto ai campi che l'app mostra. what: partenze | arrivi."""
        dep = what == "partenze"
        side, zona = ("Partenza", "destinazione") if dep else ("Arrivo", "origine")
        rows = []
        for t in vt_get(f"/{what}/{cod}/{vt_now()}", timeout=9) or []:
            when = t.get("orarioPartenza" if dep else "orarioArrivo")
            if not when or not t.get("numeroTreno"):
                continue
            real, plan = (clean(t.get(f"binario{x}{side}Descrizione")) for x in ("Effettivo", "Programmato"))
            word = clean((t.get(f"compInStazione{side}") or [""])[0]).lower()  # "Partito", "Arrivato", "In stazione"
            prov = t.get("provvedimento") or 0
            orig, day = t.get("codOrigine"), t.get("dataPartenzaTreno")
            rows.append({"id": f"it{orig}-{t['numeroTreno']}-{day}" if orig and day else None,
                         "n": " ".join(str(t.get("compNumeroTreno") or t["numeroTreno"]).split()),
                         "to": clean(t.get(zona) or t.get(zona + "Estera")).title(), "t": when,
                         "late": t.get("ritardo"), "plat": real or plan, "sure": bool(real), "moved": bool(real and plan and real != plan),
                         "st": "gone" if word.startswith(("partit", "arrivat")) else "in" if word else "wait" if t.get("nonPartito") else "",
                         "alert": "sop" if prov == 1 else "var" if prov else ""})
        rows.sort(key=lambda r: r["t"])
        return {"id": cod, "at": int(time.time()), "rows": rows}

    def lookup(self, oid):
        """Un treno scelto dal tabellone, anche se non passa dalle stazioni principali e quindi non lo conoscevamo."""
        k = oid[2:].replace("-", "/", 2)
        tr = self.trains.get(k)
        if not (tr and tr.get("stops") and time.time() - tr.get("updated", 0) < 60):
            if tr is None:
                if len(self.trains) > 6000:
                    return {"state": "none"}
                self.trains[k] = {"next": 0}
            try:
                self.update(k)
            finally:
                if tr is None and not (self.trains.get(k) or {}).get("stops"):
                    self.trains.pop(k, None)
            tr = self.trains.get(k)
        stops = (tr or {}).get("stops")
        if not stops:
            return {"state": "none"}
        rec = self.find(oid)
        if rec and not tr.get("done"):
            return {"state": "run", "rec": rec}
        started = any(s["depR"] or s["arrR"] for s in stops)
        return {"state": "done" if started else "wait", "from": tr["from"], "to": tr["to"], "dep": ms(stops[0]["depP"])}

    def update(self, key):
        orig, num, dt = key.split("/")
        d = vt_get(f"/andamentoTreno/{orig}/{num}/{dt}")
        if not d:
            self.trains.pop(key, None)
            return
        stops = []
        for f in d.get("fermate") or []:
            st = self.stations.get(f.get("id"))
            if not st:
                continue
            stops.append({"id": f["id"], "n": (f.get("stazione") or st[2]).title(), "lat": st[0], "lon": st[1],
                          "arrP": (f.get("arrivo_teorico") or f.get("programmata") or 0) / 1000 or None,
                          "depP": (f.get("partenza_teorica") or f.get("programmata") or 0) / 1000 or None,
                          "arrR": (f.get("arrivoReale") or 0) / 1000 or None,
                          "depR": (f.get("partenzaReale") or 0) / 1000 or None,
                          "late": f.get("ritardo"), "plat": f.get("binarioEffettivoArrivoDescrizione")
                          or f.get("binarioProgrammatoArrivoDescrizione")})
        tr = self.trains.get(key)
        if tr is None:
            return
        tr.update({"cat": (d.get("categoria") or "").strip() or (d.get("compNumeroTreno") or "Treno").split()[0],
                   "num": d.get("numeroTreno"),
                   "from": (d.get("origine") or "").title(), "to": (d.get("destinazione") or "").title(),
                   "delay": d.get("ritardo") or 0, "last": (d.get("stazioneUltimoRilevamento") or "").title(),
                   "lastAt": (d.get("oraUltimoRilevamento") or 0) / 1000 or None,
                   "arrived": bool(d.get("arrivato")), "stops": stops,
                   "client": d.get("codiceCliente"), "updated": time.time()})
        if tr["arrived"] or (stops and stops[-1]["arrR"]):
            tr["done"] = time.time()

    def loop(self):
        try:
            self.load_stations()
        except Exception as e:
            self.error = str(e)[:200]
        if not getattr(self, "searching", False):  # la ricerca va in parallelo: i primi treni compaiono in pochi secondi
            self.searching = True
            threading.Thread(target=self.discover_loop, daemon=True).start()
        while True:
            try:
                if not self.stations:
                    time.sleep(300)
                    self.load_stations()
                    continue
                now = time.time()
                # via i treni arrivati e quelli di ieri rimasti senza "arrivo": altrimenti crescono all'infinito
                for k in [k for k, t in list(self.trains.items()) if (t.get("done") and now - t["done"] > 600)
                          or now * 1000 - float(k.rsplit("/", 1)[1] if k.rsplit("/", 1)[1].isdigit() else now * 1000) > 36 * 3600e3]:
                    self.trains.pop(k, None)
                todo = sorted((t.get("updated", 0), k) for k, t in list(self.trains.items()) if not t.get("done"))
                for _, k in todo[:60]:
                    try:
                        self.update(k)
                        self.req_err = 0
                    except Exception as e:
                        self.req_err += 1
                        self.error = str(e)[:200]
                        if self.req_err > 5:
                            time.sleep(60)
                    time.sleep(0.3)
                self.ok_at = time.time()
                self.error = None if self.req_err == 0 else self.error
            except Exception as e:
                self.error = str(e)[:200]
                print("[italia] errore:", e)
            time.sleep(1)

    def position(self, tr, now):
        """Posizione stimata: interpola tra l'ultima stazione lasciata e la successiva."""
        stops = tr.get("stops") or []
        if len(stops) < 2:
            return None
        delay = (tr.get("delay") or 0) * 60
        last = -1
        for i, s in enumerate(stops):
            if s["depR"] or s["arrR"]:
                last = i
        if last < 0:
            return None  # non ancora partito
        s0 = stops[last]
        if s0["arrR"] and not s0["depR"] and last > 0 or last == len(stops) - 1:
            # fermo in stazione (o arrivato)
            if last == len(stops) - 1 and now - (s0["arrR"] or now) > 300:
                return None
            nxt = stops[min(last + 1, len(stops) - 1)]
            return s0["lat"], s0["lon"], 0.0, bearing(s0["lat"], s0["lon"], nxt["lat"], nxt["lon"]) if nxt is not s0 else None, s0, nxt, "in stazione"
        s1 = stops[last + 1]
        t0 = s0["depR"] or s0["arrR"]
        t1 = (s1["arrP"] or s1["depP"] or t0 + 600) + delay
        if t1 <= t0 + 30:
            t1 = t0 + 120
        f = max(0.0, min(0.97, (now - t0) / (t1 - t0)))
        lat = s0["lat"] + (s1["lat"] - s0["lat"]) * f
        lon = s0["lon"] + (s1["lon"] - s0["lon"]) * f
        spd = dist_m(s0["lat"], s0["lon"], s1["lat"], s1["lon"]) / (t1 - t0)
        if f >= 0.97:
            spd = 0.0
        return lat, lon, spd, bearing(s0["lat"], s0["lon"], s1["lat"], s1["lon"]), s0, s1, "in viaggio"

    def snapshot(self):
        now = time.time()
        out = []
        for k, tr in list(self.trains.items()):
            if not tr.get("stops") or tr.get("done") and now - tr["done"] > 300:
                continue
            p = self.position(tr, now)
            if not p:
                continue
            lat, lon, spd, hdg, s0, s1, state = p
            out.append(self._rec(k, tr, lat, lon, spd, hdg, s0, s1, state, now))
        return out

    def _rec(self, k, tr, lat, lon, spd, hdg, s0, s1, state, now):
        cat = tr.get("cat") or "Treno"
        return {"id": "it" + k.replace("/", "-"), "kind": "train", "sub": "italia", "lat": lat, "lon": lon,
                "spd": spd, "hdg": hdg, "t": now, "name": f"{cat} {tr.get('num')} → {tr.get('to')}",
                "src": "ViaggiaTreno (posizione stimata)", "estimated": True,
                "type": f"{cat} {tr.get('num')}", "from": tr.get("from"), "to": tr.get("to"),
                "delay": tr.get("delay"), "last": tr.get("last"), "lastAt": tr.get("lastAt"),
                "next": s1["n"] if state == "in viaggio" else s0["n"], "state": state,
                "stops": [{"n": s["n"], "sch": ms(s["arrP"] or s["depP"]),
                           "eta": ms(s["arrR"] or s["depR"] or ((s["arrP"] or s["depP"]) + (tr.get("delay") or 0) * 60
                                                              if (s["arrP"] or s["depP"]) and (tr.get("delay") or 0) > 1 else None)),
                           "st": "Departed" if (s["depR"] or s["arrR"]) else "Enroute", "late": s["late"],
                           "plat": s["plat"]} for s in tr["stops"]],
                "nextEta": ms(((s1["arrP"] or s1["depP"]) or 0) + (tr.get("delay") or 0) * 60) if state == "in viaggio" and (s1["arrP"] or s1["depP"]) else None,
                "country": "Italia",
                "depT": ms(tr["stops"][0]["depR"] or tr["stops"][0]["depP"]),
                "arrT": ms(tr["stops"][-1]["arrR"] or ((tr["stops"][-1]["arrP"] or 0) + (tr.get("delay") or 0) * 60) or None)}

    def find(self, oid):
        k = oid[2:].replace("-", "/", 2)
        tr = self.trains.get(k)
        if not tr:
            return None
        p = self.position(tr, time.time())
        if not p:
            return None
        return self._rec(k, tr, *p, time.time())

    def status(self):
        s = super().status()
        s["count"] = sum(1 for t in list(self.trains.values()) if t.get("stops") and not t.get("done"))
        s["known"] = len(self.trains)
        return s


# ---------------------------------------------------------------- Radiosonde (SondeHub)
class SondeHub(Source):
    """SondeHub è mantenuto da volontari e chiede di non essere interrogato di continuo:
    si legge solo quando qualcuno accende lo strato, al massimo una volta all'ora."""
    name = "SondeHub (palloni sonda)"
    tried = 0

    def loop(self):
        while True:
            time.sleep(3600)

    def ensure(self):
        with self.lock:
            if time.time() - self.tried < 3600:
                return
            self.tried = time.time()
        try:
            recs = self.fetch()
            with self.lock:
                self.records = recs
            self.ok_at, self.error = time.time(), None
        except Exception as e:
            self.error = str(e)[:200]

    def fetch(self):
        d = ground.getjson("https://api.v2.sondehub.org/sondes?duration=2h", timeout=90)
        out = {}
        now = time.time()
        for serial, s in d.items():
            t = iso2ts(s.get("datetime")) or 0
            if now - t > 3600 or s.get("lat") is None:
                continue
            vv = s.get("vel_v") or 0
            alt = s.get("alt") or 0
            if now - t > 600 and alt < 3000:
                sub = "atterrati"
            else:
                sub = "salita" if vv >= 0 else "discesa"
            oid = "sonde" + serial
            out[oid] = {"id": oid, "kind": "balloon", "sub": sub, "lat": s["lat"], "lon": s["lon"],
                        "spd": s.get("vel_h") or 0, "hdg": s.get("heading"), "t": t,
                        "name": f"{s.get('type', 'Sonda')} {serial}", "src": "SondeHub",
                        "serial": serial, "alt": alt, "velV": vv, "temp": s.get("temp"),
                        "humidity": s.get("humidity"), "pressure": s.get("pressure"),
                        "model": s.get("subtype") or s.get("type"), "manufacturer": s.get("manufacturer"),
                        "freq": s.get("frequency"), "batt": s.get("batt"), "burst": s.get("burst_timer"),
                        "uploader": s.get("uploader_callsign"), "sats": s.get("sats")}
        return out


def sonde_track(serial):
    st, _, b = ground.curl("https://api.v2.sondehub.org/sonde/" + urllib.parse.quote(serial), timeout=40)
    if st != 200:
        return []
    pts = {}
    for f in json.loads(b):
        try:
            pts[f["datetime"]] = (f["lat"], f["lon"], f.get("alt") or 0)
        except Exception:
            pass
    arr = [pts[k] for k in sorted(pts)]
    step = max(1, len(arr) // 400)
    return [[round(a, 5), round(o, 5), round(h)] for a, o, h in arr[::step]]


def register():
    if ground.LITE:
        for k in [k for k in ground.SOURCES if k != "no_ais"]:
            del ground.SOURCES[k]
        nl = NLTransit()
        nl.interval = 45
        ground.SOURCES.update({"nl": nl, "hsl": HSLFeed(), "italia": ItalyTrains()})
        return
    ground.SOURCES.update({
        "nl": NLTransit(),
        "hsl": HSL(),
        "italia": ItalyTrains(),
        "sondehub": SondeHub(),
    })

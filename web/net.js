// Rete dell'app: una sola porta d'ingresso per tutti i dati, api(percorso).
//
//  1. prova il server (stesso indirizzo della pagina, o quello scelto nelle impostazioni);
//  2. se è spento, lento o senza quel dato, legge le fonti direttamente dal telefono;
//  3. se anche la fonte non risponde, tiene l'ultimo dato buono.
//
// Ogni richiesta ha un tempo massimo: niente può restare appeso per sempre.

const store = {
  get(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } },
  set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} },
};
export const net = { server: null, up: null, fails: 0, probedAt: 0, lastOk: 0, direct: {}, listeners: new Set() };
const changed = () => net.listeners.forEach(f => { try{ f(net); }catch(e){} });

async function http(url, {timeout = 15000, method = 'GET', headers, body, as = 'json', meta} = {}){
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try{
    const r = await fetch(url, {method, headers, body, signal: ctl.signal});
    if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), {status: r.status});
    if (as === 'json' && !/json/.test(r.headers.get('content-type') || 'json')) throw new Error('risposta non valida');
    const data = await r[as]();
    return meta ? {data, headers: r.headers} : data;
  } finally { clearTimeout(t); }
}

// ------------------------------------------------------------------ server
let booting = null, options = [''];
async function boot(){
  let cfg = {}; try{ cfg = await http('config.json', {timeout: 4000}); }catch(e){}
  const mine = store.get('globe-server');
  // prima il server scelto a mano, poi quello che ha servito la pagina, poi quello in cloud
  options = [...new Set([mine, '', cfg.server].filter(u => u != null).map(u => u.replace(/\/+$/, '')))];
  if (/\.github\.io$/.test(location.hostname)) options = options.filter(Boolean);
  net.server = options[0] || ''; net.cloud = !!cfg.server; net.site = cfg.site || ''; net.bootAt = Date.now();
  await probe();
}
let probing = null;
export function probe(){
  return probing ||= (async () => {
    net.probedAt = Date.now();
    const was = net.up;
    const list = net.up === false ? options : [net.server, ...options.filter(o => o !== net.server)];
    let ok = false;
    for (const o of list) try{
      const s = await http(o + '/api/status', {timeout: o ? 8000 : 4000});
      if (Array.isArray(s.sources)){ net.server = o; net.lite = !!s.lite; ok = true; break; }
    }catch(e){}
    net.up = ok;
    if (net.up) net.fails = 0;
    probing = null;
    if (was !== net.up) changed();
    return net.up;
  })();
}
export async function setServer(url){
  url = (url || '').trim().replace(/\/+$/, '');
  if (url && !/^https?:\/\//.test(url)) url = 'https://' + url;
  store.set('globe-server', url || null); booting = boot(); await booting; return net.up;
}

export async function api(path, opt = {}){
  await (booting ||= boot());
  if (!net.up && Date.now() - net.probedAt > 20000) probe();      // il server potrebbe essere tornato
  let err = null;
  // server in cloud: ha solo ciò che il telefono non può leggere da sé, il resto si prende dalle fonti
  if (net.up && net.lite){
    const lm = path.match(/^\/api\/layer\/(ship|train|transit)/);
    if (lm){
      const [a, b] = await Promise.allSettled([http(net.server + path, opt), layer(lm[1])]);
      if (a.status === 'rejected' && !a.reason?.status && ++net.fails >= 3){ net.up = false; changed(); } else if (a.value) net.fails = 0;
      if (!a.value && !b.value) throw a.reason;
      net.lastOk = Date.now();
      return {now: Date.now()/1000, items: [...(a.value?.items||[]), ...(b.value?.items||[])], partial: !a.value || !b.value || a.value.partial, total: a.value?.total};
    }
  }
  const mine = path.startsWith('/api/obj/') && /Open Waters/.test(recs.get(decodeURIComponent(path.slice(9)))?.src || '');   // navi lette dal telefono
  if (net.up && !mine && (!net.lite || !/^\/api\/(layer|events|lightning|tle|sonde|wx|route|aircraft)\b/.test(path))){
    try{
      const r = await http(net.server + path, opt);
      net.fails = 0; net.lastOk = Date.now();
      return r;
    }catch(e){
      err = e;
      if (!e.status && ++net.fails >= 2){ net.up = false; net.probedAt = Date.now(); changed(); }
      if (e.status && e.status < 500 && e.status !== 404 && e.status !== 429) throw e;
    }
  }
  const [p, q] = path.split('?');
  for (const [re, fn] of DIRECT){
    const m = p.match(re); if (!m) continue;
    const data = await fn(m, new URLSearchParams(q), opt);
    net.lastOk = Date.now();
    return opt.meta ? {data, headers: new Headers()} : data;
  }
  throw err || new Error('dato disponibile solo con il server');
}

// ------------------------------------------------------------------ fonti dirette (quelle che i browser possono leggere)
const mem = {};
function keep(key, ttl, fn){                        // una richiesta alla volta, e l'ultimo dato buono se la fonte cade
  const c = mem[key] ||= {at: 0, tried: 0};
  if (c.val !== undefined && Date.now() - c.at < ttl) return c.val;
  if (c.val !== undefined && Date.now() - c.tried < 10000) return c.val;
  if (key === 'sonde' && Date.now() - c.tried < 9e5) throw new Error('fonte a riposo');   // SondeHub chiede poche richieste
  return c.busy ||= (async () => {
    c.tried = Date.now();
    try{ c.val = await fn(c.val); c.at = Date.now(); net.direct[key] = {ok: c.at}; }
    catch(e){ net.direct[key] = {ok: c.at, error: String(e.message || e)}; if (c.val === undefined) throw e; }
    finally{ c.busy = null; }
    return c.val;
  })();
}
async function keepDisk(key, ttl, fn){              // come keep, ma sopravvive alla chiusura dell'app
  const s = store.get('net-' + key);
  if (s && Date.now() - s.at < ttl) return s.v;
  try{ const v = await keep(key, ttl, fn); store.set('net-' + key, {at: Date.now(), v}); return v; }
  catch(e){ if (s) return s.v; throw e; }
}
const ts = s => { const t = Date.parse(s); return isNaN(t) ? null : t/1000; };
const D2R = Math.PI/180;
const bearing = (a1,o1,a2,o2) => { const p1=a1*D2R,p2=a2*D2R,d=(o2-o1)*D2R;
  return (Math.atan2(Math.sin(d)*Math.cos(p2), Math.cos(p1)*Math.sin(p2)-Math.sin(p1)*Math.cos(p2)*Math.cos(d))/D2R+360)%360; };
const shipSub = t => { t = +t||0; return t>=70&&t<80?'cargo':t>=80&&t<90?'tanker':t>=60&&t<70?'passeggeri':t===30?'pesca':t===36||t===37?'diporto':'altro'; };
const HDG = {N:0,NE:45,E:90,SE:135,S:180,SW:225,W:270,NW:315};
const FI = {headers: {'Digitraffic-User': 'mappamondo-live'}, timeout: 25000};

const SRC = {
  async ais(){
    const meta = await keep('aisMeta', 9e5, async () => new Map((await http('https://meri.digitraffic.fi/api/ais/v1/vessels', FI)).map(v => [v.mmsi, v])));
    const j = await http('https://meri.digitraffic.fi/api/ais/v1/locations', FI);
    return j.features.map(f => { const p = f.properties, m = meta.get(p.mmsi) || {}, ok = h => h != null && h < 360 ? h : null;
      return {id:String(p.mmsi), kind:'ship', sub:shipSub(m.shipType), lat:f.geometry.coordinates[1], lon:f.geometry.coordinates[0],
        spd: p.sog != null && p.sog < 102 ? p.sog*.514444 : 0, hdg: ok(p.cog) ?? ok(p.heading), t:(p.timestampExternal||0)/1000,
        name:(m.name||'').trim(), src:'Digitraffic (Finlandia)', mmsi:p.mmsi, imo:m.imo, callsign:m.callSign, shipType:m.shipType,
        dest:(m.destination||'').trim(), navStat:p.navStat, draught:m.draught ? m.draught/10 : null, trueHdg:ok(p.heading),
        dims:[m.referencePointA,m.referencePointB,m.referencePointC,m.referencePointD]}; });
  },
  async fi(prev){
    const old = new Map((prev||[]).map(r => [r.id, r]));
    return (await http('https://rata.digitraffic.fi/api/v1/train-locations/latest', FI)).map(tr => {
      const [lon, lat] = tr.location.coordinates, id = 'fi'+tr.trainNumber, o = old.get(id);
      const moved = o && Math.abs(o.lat-lat)+Math.abs(o.lon-lon) > .0003;
      return {id, kind:'train', sub:'finlandia', lat, lon, spd:(tr.speed||0)/3.6, hdg: moved ? bearing(o.lat,o.lon,lat,lon) : o?.hdg ?? null,
        t:ts(tr.timestamp), name:'Treno '+tr.trainNumber, src:'Digitraffic / VR', operator:'VR (Finlandia)'}; });
  },
  async us(){
    const out = [];
    for (const l of Object.values(await http('https://api-v3.amtraker.com/v3/trains', {timeout:25000}))) for (const t of l){
      if (t.trainState !== 'Active' || t.lat == null) continue;
      const nx = (t.stations||[]).find(s => s.status === 'Enroute'), a = ts(nx?.arr), b = ts(nx?.schArr);
      out.push({id:'us'+t.trainID, kind:'train', sub:'nordamerica', lat:t.lat, lon:t.lon, spd:(t.velocity||0)*.44704, hdg:HDG[t.heading] ?? null,
        t:ts(t.lastValTS) || Date.now()/1000, name:`${t.routeName} ${t.trainNum}`, src:'Amtraker', operator:t.provider, route:t.routeName,
        from:t.origName, to:t.destName, next:nx?.name, nextEta:nx?.arr, delay: a && b ? Math.round((a-b)/60) : null,
        stops:(t.stations||[]).map(s => ({n:s.name, sch:s.schArr||s.schDep, eta:s.arr||s.dep, st:s.status}))});
    }
    return out;
  },
  async no(){
    const query = '{ vehicles { vehicleId lastUpdated location { latitude longitude } bearing speed mode line { publicCode lineName } operator { name } destinationName originName delay } }';
    const j = await http('https://api.entur.io/realtime/v2/vehicles/graphql', {method:'POST', timeout:25000,
      headers:{'Content-Type':'application/json','ET-Client-Name':'mappamondo-live'}, body:JSON.stringify({query})});
    const now = Date.now()/1000, M = {RAIL:['train','norvegia'], FERRY:['ship','passeggeri'], TRAM:['transit','tram'], METRO:['transit','metro']};
    return j.data.vehicles.filter(v => v.location?.latitude != null && now - ts(v.lastUpdated) < 900).map(v => { const [kind,sub] = M[v.mode] || ['transit','bus'];
      return {id:'no'+v.vehicleId, kind, sub, lat:v.location.latitude, lon:v.location.longitude, spd:(v.speed||0)/3.6, hdg:v.bearing ?? null, t:ts(v.lastUpdated),
        name:`${v.line?.publicCode||''} ${v.destinationName||''}`.trim(), src:'Entur (Norvegia)', line:v.line?.publicCode, lineName:v.line?.lineName,
        operator:v.operator?.name, from:v.originName, to:v.destinationName, delay: v.delay != null ? Math.round(v.delay/60) : null}; });
  },
  async bos(){
    const j = await http('https://api-v3.mbta.com/vehicles?include=route,trip', {timeout:20000}), inc = {};
    for (const r of j.included||[]) inc[r.type+r.id] = r.attributes;
    const M = {0:['transit','tram'], 1:['transit','metro'], 2:['train','boston'], 4:['ship','passeggeri']};
    return j.data.filter(v => v.attributes.latitude != null).map(v => { const a = v.attributes, rid = v.relationships.route?.data?.id,
      r = inc['route'+rid]||{}, tr = inc['trip'+v.relationships.trip?.data?.id]||{}, [kind,sub] = M[r.type] || ['transit','bus'], line = r.short_name||r.long_name||rid;
      return {id:'us-mbta'+v.id, kind, sub, lat:a.latitude, lon:a.longitude, spd:a.speed||0, hdg:a.bearing ?? null, t:ts(a.updated_at),
        name:[line, tr.headsign].filter(Boolean).join(' → '), src:'MBTA (Boston)', operator:'MBTA', line, lineName:r.long_name, to:tr.headsign,
        status:a.current_status, occupancy:a.occupancy_status, vehicleLabel:a.label}; });
  },
  async sonde(){
    const now = Date.now()/1000;
    return Object.entries(await http('https://api.v2.sondehub.org/sondes?duration=1h', {timeout:40000})).filter(([,s]) => s.lat != null && now - ts(s.datetime) < 3600).map(([id,s]) => {
      const t = ts(s.datetime), alt = s.alt||0, vv = s.vel_v||0;
      return {id:'sonde'+id, kind:'balloon', sub: now-t > 600 && alt < 3000 ? 'atterrati' : vv >= 0 ? 'salita' : 'discesa', lat:s.lat, lon:s.lon, spd:s.vel_h||0,
        hdg:s.heading ?? null, t, name:`${s.type||'Sonda'} ${id}`, src:'SondeHub', serial:id, alt, velV:vv, temp:s.temp, humidity:s.humidity, pressure:s.pressure,
        model:s.subtype||s.type, manufacturer:s.manufacturer, freq:s.frequency, batt:s.batt, uploader:s.uploader_callsign, sats:s.sats}; });
  },
};
const LAYER = {ship:[['ais',30e3],['no',20e3],['bos',15e3]], train:[['fi',15e3],['us',30e3],['no',20e3],['bos',15e3]], transit:[['no',20e3],['bos',15e3]], balloon:[['sonde',36e5]]};
const recs = new Map();
async function layer(kind){
  const got = await Promise.allSettled(LAYER[kind].map(([k,ttl]) => keep(k, ttl, SRC[k])));
  if (got.every(g => g.status === 'rejected')) throw got[0].reason;
  const items = [];
  for (const g of got) if (g.status === 'fulfilled') for (const r of g.value){
    if (r.kind !== kind) continue;
    recs.set(r.id, r);
    items.push([r.id, r.sub, r.lat, r.lon, r.spd, r.hdg, Math.floor(r.t||0), r.name||'', r.from||null, r.to||r.dest||null, null, null, r.delay ?? null]);
  }
  if (recs.size > 60000) recs.clear();
  return {now: Date.now()/1000, items, partial: true};
}

// fulmini: collegamento diretto a Blitzortung, attivo solo mentre l'app lo chiede
const bolt = {list: [], ws: null, asked: 0, host: 0};
function unLZW(s){ const e = {}; let c = s[0], f = c, out = c, n = 256;
  for (let i=1;i<s.length;i++){ const k = s.charCodeAt(i), a = k < 256 ? s[i] : e[k] || f + c; out += a; c = a[0]; e[n++] = f + c; f = a; } return out; }
function boltOpen(){
  if (bolt.ws || document.hidden) return;
  const ws = bolt.ws = new WebSocket(`wss://${['ws1','ws8','ws7'][bolt.host++ % 3]}.blitzortung.org/`);
  ws.onopen = () => ws.send('{"a":111}');
  ws.onmessage = ev => { try{ const m = JSON.parse(unLZW(ev.data)); bolt.list.push([m.time/1e9, +m.lat.toFixed(4), +m.lon.toFixed(4)]); if (bolt.list.length > 30000) bolt.list.splice(0, 10000); }catch(e){}
    if (Date.now() - bolt.asked > 30000) ws.close(); };
  ws.onclose = ws.onerror = () => { if (bolt.ws === ws) bolt.ws = null; };
}

// tratte: un file per compagnia da standing-data (Virtual Radar Server)
const lines = {};
async function airlineRoutes(code, digit){
  const get = async name => { const t = await http(`https://raw.githubusercontent.com/vradarserver/standing-data/main/routes/schema-01/${code[0]}/${code}-${name}.csv`, {as:'text', timeout:12000});
    const m = {}; for (const l of t.split(/\r?\n/)){ const c = l.split(','); if (c[4]) m[c[0].replace('\ufeff','')] = c[4].split('-'); } return m; };
  const one = (k, name) => lines[k] ||= get(name).catch(e => { if (e.status !== 404){ delete lines[k]; } return null; });
  return await one(code, 'all') || await one(code+digit, digit) || {};
}
async function routes(cs){
  const by = {}; for (const c of cs){ const m = /^([A-Z]{3})(\d)/.exec(c); if (m) (by[m[1]+m[2]] ||= []).push(c); }
  const todo = Object.entries(by).sort((a,b) => b[1].length - a[1].length).slice(0, 40), out = {}, done = Object.entries(by).filter(([k]) => todo.some(t => t[0] === k)).flatMap(x => x[1]);
  await Promise.all([0,1,2,3].map(async () => { for (let e; (e = todo.shift());){ const m = await airlineRoutes(e[0].slice(0,3), e[0][3]); for (const c of e[1]) if (m[c]) out[c] = m[c]; } }));
  const ap = await airports(), aps = {};
  for (const l of Object.values(out)) for (const c of l) if (ap.by[c]) aps[c] = ap.by[c];
  return {routes: out, airports: aps, status: 'pronto', done};
}
const airports = () => keep('airports', 864e5, async () => { const list = await http('data/airports.json'); const by = {};
  for (const a of list) by[a[1]] = [a[0], a[2], a[5], a[6], a[3], a[4]]; return {list, by}; });

export const stationList = () => keep('stations', 864e5, () => http('data/stations.json', {timeout: 30000}));   // stazioni italiane: codice, nome, lat, lon, principale

const EV = {
  quakes: [120e3, async () => (await http('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson')).features.filter(f => f.properties.mag != null).map(f => { const p = f.properties, [lon,lat,depth] = f.geometry.coordinates;
    return {id:f.id, lat, lon, depth, mag:p.mag, place:p.place, t:p.time/1000, tsunami:p.tsunami, alert:p.alert, felt:p.felt, url:p.url, type:p.type}; })],
  eonet: [18e5, async () => { const C = {wildfires:'incendio',volcanoes:'vulcano',severeStorms:'tempesta',seaLakeIce:'ghiaccio',floods:'alluvione',dustHaze:'polvere',landslides:'frana',snow:'neve'};
    return (await http('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=20', {timeout:40000})).events.filter(e => e.geometry?.at(-1)?.type === 'Point').map(e => { const g = e.geometry.at(-1), c = e.categories[0]?.id;
      return {id:e.id, title:e.title, cat:C[c]||c, lat:g.coordinates[1], lon:g.coordinates[0], t:ts(g.date), mag:g.magnitudeValue, unit:g.magnitudeUnit, src:e.sources?.[0]?.url,
        track:e.geometry.filter(x => x.type === 'Point').slice(-60).map(x => [x.coordinates[1], x.coordinates[0]])}; }); }],
  cyclones: [9e5, async () => (await http('https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC')).features.filter(f => Date.now()/1000 - ts(f.properties.todate) < 259200).map(f => { const p = f.properties;
    return {id:'TC'+p.eventid, name:p.eventname, lat:f.geometry.coordinates[1], lon:f.geometry.coordinates[0], alert:p.alertlevel, desc:p.htmldescription||p.description, from:p.fromdate, to:p.todate,
      country:p.country, severity:p.severitydata?.severitytext, url:p.url?.report, track:[]}; })],
  tornado: [120e3, async () => ({reports: [], alerts: (await http('https://api.weather.gov/alerts/active?event=Tornado%20Warning,Tornado%20Watch,Severe%20Thunderstorm%20Warning', {headers:{Accept:'application/geo+json'}})).features.map(f => { const p = f.properties, g = f.geometry;
    return {id:p.id, event:p.event, area:p.areaDesc, sev:p.severity, headline:p.headline, until:p.expires, sent:p.sent, polys: g?.type === 'Polygon' ? [g.coordinates[0]] : g?.type === 'MultiPolygon' ? g.coordinates.map(x => x[0]) : []}; })})],
  launches: [18e5, () => keepDisk('launches', 18e5, async () => (await http('https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=25&hide_recent_previous=true', {timeout:30000})).results.filter(l => l.pad?.latitude).map(l => ({
    id:l.id, name:l.name, net:l.net, status:l.status?.name, statusAbbrev:l.status?.abbrev, provider:l.launch_service_provider?.name, rocket:l.rocket?.configuration?.full_name,
    mission:l.mission?.name, missionDesc:l.mission?.description, orbit:l.mission?.orbit?.name, pad:l.pad.name, location:l.pad.location?.name, lat:+l.pad.latitude, lon:+l.pad.longitude, image:l.image, vid:(l.vidURLs||[]).slice(0,2).map(v => v.url)}))) ],
  airports: [864e5, async () => (await airports()).list],
};
const SAT = /^(stations|visual|gnss|weather|starlink)$/;

const NAMES = {sea:'Navi del mondo (Open Waters)', ais:'Navi (Baltico)', fi:'Treni Finlandia', us:'Treni USA e Canada', no:'Norvegia: treni, bus, traghetti', bos:'Boston: bus, metro, treni', sonde:'Palloni sonda',
  'ev-quakes':'Terremoti', 'ev-eonet':'Incendi e vulcani', 'ev-cyclones':'Cicloni', 'ev-tornado':'Allerte tornado', 'ev-launches':'Lanci di razzi', radar:'Radar pioggia'};
const DIRECT = [
  [/^\/api\/layer\/(\w+)$/, m => layer(m[1])],
  [/^\/api\/obj\/(.+)$/, m => { const r = recs.get(decodeURIComponent(m[1])); if (!r) throw new Error('non trovato'); return r; }],
  [/^\/api\/events\/(\w+)$/, m => keep('ev-'+m[1], ...EV[m[1]])],
  [/^\/api\/lightning$/, (m, q) => { bolt.asked = Date.now(); boltOpen(); const s = +q.get('since') || 0, cut = Date.now()/1000 - 900;
    while (bolt.list.length && bolt.list[0][0] < cut) bolt.list.shift(); return {now: Date.now()/1000, s: bolt.list.filter(x => x[0] > s)}; }],
  [/^\/api\/tle\/(\w+)$/, m => { if (!SAT.test(m[1])) throw new Error('gruppo'); const f = () => http(`https://celestrak.org/NORAD/elements/gp.php?GROUP=${m[1]}&FORMAT=tle`, {as:'text', timeout:30000});
    return m[1] === 'starlink' ? keep('tle-starlink', 144e5, f) : keepDisk('tle-'+m[1], 144e5, f); }],
  [/^\/api\/route\/(.+)$/, m => http('https://api.adsbdb.com/v0/callsign/'+m[1]).catch(e => { if (e.status === 404) return {}; throw e; })],
  [/^\/api\/aircraft\/(\w+)$/, async m => ({adsbdb: (await http('https://api.adsbdb.com/v0/aircraft/'+m[1])).response})],
  [/^\/api\/routes$/, (m, q, opt) => routes(JSON.parse(opt.body).cs)],
  [/^\/api\/sonde\/(.+)$/, async m => { const a = (await http('https://api.v2.sondehub.org/sonde/'+m[1], {timeout:30000})).map(f => [f.lat, f.lon, f.alt||0, f.datetime]).sort((x,y) => x[3] < y[3] ? -1 : 1);
    const k = Math.max(1, Math.floor(a.length/400)); return a.filter((_,i) => i % k === 0); }],
  [/^\/api\/wx\/radar$/, () => keep('radar', 120e3, () => http('https://api.rainviewer.com/public/weather-maps.json'))],
  [/^\/api\/wx\/grid$/, () => keepDisk('wx', 108e5, async () => {
    const step = 15, lats = [], lons = [], pts = [], p = [];
    for (let a=-75;a<=75;a+=step) lats.push(a); for (let o=-180;o<180;o+=step) lons.push(o);
    for (const a of lats) for (const o of lons) pts.push([a,o]);
    for (let i=0;i<pts.length;i+=100){ const c = pts.slice(i,i+100);
      const r = await http(`https://api.open-meteo.com/v1/forecast?latitude=${c.map(x=>x[0])}&longitude=${c.map(x=>x[1])}&current=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,weather_code&wind_speed_unit=ms`, {timeout:30000});
      r.forEach((g,k) => { const w = g.current||{}; p.push([...c[k], w.temperature_2m, w.wind_speed_10m, w.wind_direction_10m, w.cloud_cover, w.precipitation, w.weather_code]); }); }
    return {step, lats, lons, t: Date.now()/1000, p}; })],
  [/^\/api\/status$/, () => ({direct: true, sources: Object.entries(net.direct).filter(([k]) => NAMES[k]).map(([k, s]) => ({name: NAMES[k], count: null, ok_at: s.ok/1000|0, error: s.error||null})), partial: true})],
];

// immagini: dal server se c'è (tiene la copia), altrimenti dalla fonte
export function imgUrls(what, arg){
  const D = {
    clouds: `https://clouds.matteason.co.uk/images/${arg === 'm' ? '2048x1024' : '4096x2048'}/clouds-alpha.png`,
    precip: 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=IMERG_Precipitation_Rate_30min&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=2048&HEIGHT=1024&FORMAT=image/png&TRANSPARENT=true',
    radar: `https://tilecache.rainviewer.com/v2/radar/${String(arg).replace('/', '/256/')}/2/1_1.png`,
  };
  const S = net.server + '/api/img/' + ({clouds: `clouds?s=${arg||''}&t=${Math.floor(Date.now()/3.6e6)}`, precip: `precip?t=${Math.floor(Date.now()/1.8e6)}`, radar: `radar/${arg}`})[what];
  return net.up && !net.lite ? [S, D[what]] : [D[what]];
}

// ------------------------------------------------------------------ orologio dei lavori: mai due uguali insieme, fermi in tasca, subito freschi al ritorno
const jobs = [];
export function every(ms, fn, {now = true, hidden = false} = {}){
  const j = {ms, fn, hidden, next: now ? 0 : Date.now() + ms, busy: 0}; jobs.push(j); return j;
}
export function tick(){
  const t = Date.now();
  for (const j of jobs){
    if (t < j.next || (document.hidden && !j.hidden)) continue;
    if (j.busy && t - j.busy < 90000) continue;                  // ancora in corso (dopo 90 s la diamo per persa)
    const run = j.busy = t; j.next = t + j.ms;
    Promise.resolve().then(j.fn).catch(() => {}).finally(() => { if (j.busy === run) j.busy = 0; });
  }
}
export function wake(){ for (const j of jobs) if (j.ms <= 120000) j.next = 0; if (!net.up) probe().then(tick); tick(); }
setInterval(tick, 500);
addEventListener('online', wake);
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
addEventListener('pageshow', e => { if (e.persisted) wake(); });

// ------------------------------------------------------------------ navi del mondo: Open Waters AIS (uso non commerciale, senza chiave)
// Si chiede solo la zona inquadrata (al massimo 100 gradi quadrati), poi gli aggiornamenti arrivano da un unico collegamento.
const sea = {box: null, at: 0, ws: null, asked: 0, busy: false, fresh: new Map()};
// molte navi trasmettono destinazioni vuote o arrivi di mesi fa: meglio niente che un dato sbagliato
const cleanDest = d => /[a-z]{2}/i.test(d || '') ? d.trim() : undefined;
const soon = e => { const m = /^(\d\d)-(\d\d) (\d\d):(\d\d)/.exec(e || ''); if (!m) return undefined; const n = new Date();
  for (const y of [n.getUTCFullYear(), n.getUTCFullYear()+1]){ const d = (Date.UTC(y, m[1]-1, m[2], m[3], m[4]) - n)/864e5; if (d > -1 && d < 45) return `${m[2]}/${m[1]} ${m[3]}:${m[4]}`; } return undefined; };
const okH = h => h != null && h < 360 ? h : null;
function seaPut(id, d){
  const r = recs.get(id) || {id, kind:'ship', src:'Open Waters AIS · AISHub', mmsi:+id, name:'', spd:0, hdg:null};
  for (const k in d) if (d[k] !== undefined && d[k] !== '') r[k] = d[k];
  r.sub = shipSub(r.shipType); recs.set(id, r); if (r.lat != null) sea.fresh.set(id, r);
}
export function seaItems(){                          // le navi nuove o spostate dall'ultima chiamata
  const a = [...sea.fresh.values()]; sea.fresh.clear();
  return a.map(r => [r.id, r.sub, r.lat, r.lon, r.spd, r.hdg, Math.floor(r.t||0), r.name||'', null, r.dest||null, null, null, null]);
}
export async function seaView(lat, lon, half){
  sea.asked = Date.now();
  const h = Math.max(.6, Math.min(half, 5)), w = Math.min(h/Math.max(.25, Math.cos(lat*D2R)), 24.5/h), b = sea.box;
  // la zona già chiesta va bene finché il centro resta nella sua parte interna e non cambia molto lo zoom
  const inside = b && Math.abs(lat-b.lat) < b.h*.45 && Math.abs(lon-b.lon) < b.w*.45 && h < b.h*1.6 && h > b.h*.25;
  if (sea.busy || (inside && Date.now() - sea.at < 6e5) || Date.now() - sea.at < 8000) return;
  sea.busy = true; sea.at = Date.now();
  const box = [Math.max(-89, lat-h), Math.max(-180, lon-w), Math.min(89, lat+h), Math.min(180, lon+w)].map(x => +x.toFixed(3));
  try{
    const j = await http(`https://ais.openwaters.io/v1/vessels?bbox=${box}&max_age=30m&max_age_moving=30m&kind=vessel`, {timeout: 25000});
    sea.box = {lat, lon, h, w}; net.direct.sea = {ok: Date.now()}; net.lastOk = Date.now();
    for (const f of j.features || []){ const p = f.properties, c = f.geometry?.coordinates; if (!c) continue;
      seaPut(String(p.mmsi), seaRec(p, c)); }
    seaStream(box);
  }catch(e){ net.direct.sea = {ok: net.direct.sea?.ok || 0, error: String(e.message || e)}; if (e.status === 429) sea.at = Date.now() + 30000; }
  finally{ sea.busy = false; }
}
const seaRec = (p, c) => ({lat:c[1], lon:c[0], spd:p.sog != null && p.sog < 102 ? p.sog*.514444 : 0, hdg:okH(p.cog) ?? okH(p.heading), t:ts(p.position_at), name:p.name?.trim(),
        shipType:p.type, imo:p.imo, callsign:p.callsign, dest:cleanDest(p.destination), eta:soon(p.eta), navStat:p.nav_status, draught:p.draught, trueHdg:okH(p.heading) ?? undefined,
        dims: p.length ? [p.to_bow ?? p.length, p.to_stern ?? 0, p.to_port ?? p.beam, p.to_starboard ?? 0] : undefined});
export async function seaShip(mmsi){                  // una nave precisa, ovunque sia
  const j = await http(`https://ais.openwaters.io/v1/vessels?mmsi=${mmsi}`, {timeout: 15000}), f = j.features?.[0], c = f?.geometry?.coordinates, p = f?.properties;
  if (!c) return false;
  seaPut(String(p.mmsi), seaRec(p, c)); return true;
}
function seaStream(box){
  sea.ws?.close();
  const ws = sea.ws = new WebSocket('wss://ais.openwaters.io/v1/stream');
  ws.onopen = () => ws.send(JSON.stringify({type:'subscribe', bbox:[box]}));
  ws.onmessage = ev => {
    if (document.hidden || Date.now() - sea.asked > 60000) return ws.close();      // nessuno guarda: si stacca
    try{ const e = JSON.parse(ev.data), m = e.message || {}; if (e.type !== 'event' || !e.mmsi) return;
      if (/Position/.test(e.msg_type) && e.lat != null) seaPut(String(e.mmsi), {lat:e.lat, lon:e.lon, spd:m.Sog != null && m.Sog < 102 ? m.Sog*.514444 : undefined, hdg:okH(m.Cog) ?? undefined, navStat:m.NavigationalStatus, trueHdg:okH(m.TrueHeading) ?? undefined, t:ts(e.position_at || e.time)});
      else if (e.msg_type === 'ShipStaticData' && recs.has(String(e.mmsi))) seaPut(String(e.mmsi), {name:m.Name?.trim(), shipType:m.Type, dest:cleanDest(m.Destination)});
    }catch(err){} };
  ws.onclose = () => { if (sea.ws === ws){ sea.ws = null; if (sea.box) sea.at = Math.min(sea.at, Date.now() - 54e4); } };   // se cade, si richiede la zona entro un minuto
}

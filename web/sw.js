// L'app si apre sempre, anche senza rete: pagina e librerie restano sul telefono.
// I dati in diretta NON passano mai da qui, così non si vede mai un dato vecchio spacciato per nuovo.
const V = 'mappamondo-2.7.0';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'net.js', 'sky.js', 'config.json', 'manifest.webmanifest', 'data/airports.json', 'data/stations.json',
  'vendor/three.module.min.js', 'vendor/addons/controls/OrbitControls.js', 'vendor/addons/lines/Line2.js', 'vendor/addons/lines/LineGeometry.js',
  'vendor/addons/lines/LineMaterial.js', 'vendor/addons/lines/LineSegments2.js', 'vendor/addons/lines/LineSegmentsGeometry.js',
  'vendor/topojson-client.min.js', 'vendor/satellite.min.js', 'vendor/countries-110m.json',
  'img/earth-blue-marble.jpg', 'img/earth-night.jpg', 'img/night-sky.png', 'icons/icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: 'reload'})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mappamondo-') && k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), scope = new URL(self.registration.scope);
  if (e.request.method !== 'GET' || u.origin !== scope.origin || !u.pathname.startsWith(scope.pathname) || u.pathname.includes('/api/')) return;
  const rel = u.pathname.slice(scope.pathname.length), fixed = /^(vendor|img|icons)\//.test(rel);
  e.respondWith((async () => {
    const c = await caches.open(V), hit = await c.match(e.request, {ignoreSearch: true});
    if (fixed && hit) return hit;                                       // non cambiano mai: subito dal telefono
    const net = fetch(e.request, {cache: 'no-cache'}).then(r => { if (r.ok) c.put(rel ? e.request : './', r.clone()); return r; });
    if (!hit) return net;
    // codice: la versione nuova se arriva entro 3 secondi, altrimenti quella salvata
    return Promise.race([net.catch(() => hit), new Promise(ok => setTimeout(() => ok(hit), 3000))]);
  })());
});

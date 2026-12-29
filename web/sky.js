// "Punta il cielo": alza il telefono verso un aereo e l'app dice qual è e dove va.
// Posizione, sensori e fotocamera restano sul telefono: non viene registrato né spedito nulla.
const D = Math.PI/180, R = 6371000;

// direzione di un oggetto visto da te: azimut (0 = nord, 90 = est), altezza sull'orizzonte, distanza in metri
export function look(me, lat, lon, alt){
  const p = (la, lo, h) => { const r = R+h, a = la*D, o = lo*D; return [r*Math.cos(a)*Math.cos(o), r*Math.cos(a)*Math.sin(o), r*Math.sin(a)]; };
  const a = p(me.lat, me.lon, me.alt||0), b = p(lat, lon, alt), d = [b[0]-a[0], b[1]-a[1], b[2]-a[2]];
  const la = me.lat*D, lo = me.lon*D, sl = Math.sin(la), cl = Math.cos(la), so = Math.sin(lo), co = Math.cos(lo);
  const e = -so*d[0] + co*d[1], n = -sl*co*d[0] - sl*so*d[1] + cl*d[2], u = cl*co*d[0] + cl*so*d[1] + sl*d[2];
  const dist = Math.hypot(e, n, u);
  return {az: (Math.atan2(e, n)/D + 360) % 360, el: Math.asin(u/dist)/D, dist, v: [e/dist, n/dist, u/dist]};
}
export const dirOf = (az, el) => [Math.cos(el*D)*Math.sin(az*D), Math.cos(el*D)*Math.cos(az*D), Math.sin(el*D)];
// assi dello schermo nel mondo (est, nord, alto) dagli angoli del telefono; f è dove guarda la fotocamera posteriore
export function axes(alpha, beta, gamma, screenAngle = 0){
  const a = alpha*D, b = beta*D, g = gamma*D, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  const X = [ca*cg - sa*sb*sg, sa*cg + ca*sb*sg, -cb*sg], Y = [-sa*cb, ca*cb, sb], Z = [ca*sg + sa*sb*cg, sa*sg - ca*sb*cg, cb*cg];
  const t = screenAngle*D, c = Math.cos(t), s = Math.sin(t);
  return {r: X.map((x,i) => x*c - Y[i]*s), u: X.map((x,i) => x*s + Y[i]*c), f: Z.map(z => -z)};
}
export function axesFrom(az, el){                      // senza sensori: si guarda trascinando il dito
  const f = dirOf(az, el), r = [Math.cos(az*D), -Math.sin(az*D), 0];
  return {r, f, u: [r[1]*f[2] - r[2]*f[1], r[2]*f[0] - r[0]*f[2], r[0]*f[1] - r[1]*f[0]]};
}
const turn = (v, deg) => { const c = Math.cos(deg*D), s = Math.sin(deg*D); return [v[0]*c + v[1]*s, v[1]*c - v[0]*s, v[2]]; };   // ruota verso est
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const wrap = d => ((d + 540) % 360) - 180;
const CARD = ['N','NE','E','SE','S','SO','O','NO'];
export const cardinal = az => ['nord','nord-est','est','sud-est','sud','sud-ovest','ovest','nord-ovest'][Math.round(az/45) % 8];

let on = false;
export const skyOpen = () => on;

// app: {objects(me), describe(o), pick(o), refresh(me), sun(), toast(html), esc, setMe(me)}
export async function openSky(app){
  if (on) return;
  // iPhone concede i sensori solo se li si chiede subito, dentro il tocco
  let ask = Promise.resolve('granted');
  try{ if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) ask = DeviceOrientationEvent.requestPermission(); }catch(e){}
  on = true;
  const el = document.createElement('div'); el.id = 'sky'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Punta il cielo');
  el.innerHTML = `<video playsinline muted hidden></video><canvas></canvas>
    <div class="skytop"><button type="button" data-a="cam">📷 Fotocamera</button><span></span><button type="button" data-a="x" aria-label="Chiudi">✕</button></div>
    <div class="skymsg"></div><button type="button" class="skycard" hidden></button>`;
  document.body.appendChild(el);
  const cv = el.querySelector('canvas'), cx = cv.getContext('2d'), msg = el.querySelector('.skymsg'), card = el.querySelector('.skycard'), video = el.querySelector('video');
  let me = null, list = [], target = null, raw = null, off = 0, offOk = false, seenSensor = false, stream = null, lock = null, sunAt = null, cardKey = '';
  let yaw = 0, pitch = 25, smooth = null, W = 0, H = 0, K = 1;
  const say = t => { msg.textContent = t; msg.hidden = !t; };
  const size = () => { K = Math.min(devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight; cv.width = W*K; cv.height = H*K; };
  size(); addEventListener('resize', size);

  // ---- sensori
  function sensor(e){
    if (e.alpha == null || e.beta == null) return;
    const ios = e.webkitCompassHeading;
    if (ios == null && !e.absolute && e.type !== 'deviceorientationabsolute') return;
    seenSensor = true; raw = [e.alpha, e.beta, e.gamma];
    if (ios != null){
      // su iPhone alpha parte da un nord qualunque: lo si aggancia alla bussola quando il telefono è abbastanza piatto, poi lo tiene il giroscopio
      if (e.webkitCompassAccuracy >= 0 && Math.abs(e.beta) < 60 && Math.abs(e.gamma) < 45){
        const want = wrap(360 - ios - e.alpha); off = offOk ? off + wrap(want - off)*.08 : want; offOk = true; }
    } else { off = 0; offOk = true; }
  }
  addEventListener('deviceorientationabsolute', sensor); addEventListener('deviceorientation', sensor);

  // ---- trascinare: allinea la bussola, oppure guarda in giro se non ci sono sensori
  let last = null, moved = 0;
  cv.onpointerdown = e => { last = [e.clientX, e.clientY]; moved = 0; try{ cv.setPointerCapture(e.pointerId); }catch(x){} };
  cv.onpointermove = e => { if (!last) return; const dx = e.clientX-last[0], dy = e.clientY-last[1]; last = [e.clientX, e.clientY]; moved += Math.abs(dx)+Math.abs(dy);
    if (moved < 8) return; const k = 60/H; yaw = (yaw - dx*k + 360) % 360; if (!raw) pitch = Math.max(-20, Math.min(89, pitch + dy*k)); };
  cv.onpointerup = e => { last = null; if (moved < 8){ let b = null, bd = 48; for (const o of list) if (o.x != null){ const d = Math.hypot(o.x-e.clientX, o.y-e.clientY); if (d < bd){ bd = d; b = o; } } if (b) app.pick(b.o, close); } };
  card.onclick = () => target && app.pick(target.o, close);

  // ---- fotocamera facoltativa
  const camOff = () => { stream?.getTracks().forEach(t => t.stop()); stream = null; video.hidden = true; el.querySelector('[data-a=cam]').classList.remove('on'); };
  el.querySelector('.skytop').onclick = async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'x') return close();
    if (a !== 'cam') return;
    if (stream) return camOff();
    try{ const s = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'environment'}, audio: false}); if (!on) return s.getTracks().forEach(t => t.stop());
      stream = s; video.srcObject = s; video.hidden = false; await video.play(); e.target.closest('button').classList.add('on'); }
    catch(x){ app.toast('Fotocamera non disponibile: funziona anche senza.'); }
  };

  const timers = [];
  function close(){
    if (!on) return; on = false; camOff(); lock?.release?.().catch(() => {}); timers.forEach(clearInterval);
    removeEventListener('resize', size); removeEventListener('deviceorientationabsolute', sensor); removeEventListener('deviceorientation', sensor); removeEventListener('keydown', key); document.removeEventListener('visibilitychange', vis); el.remove();
  }
  const key = e => { if (e.key === 'Escape') close(); }; addEventListener('keydown', key);
  const vis = () => { if (document.hidden) camOff(); }; document.addEventListener('visibilitychange', vis);

  // ---- posizione precisa: qui il "centro della vista" non basta
  say('Cerco la tua posizione…');
  const where = new Promise((ok, ko) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(ok, ko, {enableHighAccuracy: true, timeout: 15000, maximumAge: 60000}) : ko({code: 2}));
  const perm = await ask.catch(() => 'denied');
  try{ const p = await where; me = {lat: p.coords.latitude, lon: p.coords.longitude, alt: p.coords.altitude || 0}; app.setMe(me); }
  catch(e){ if (!on) return; say(e.code === 1 ? 'Serve la tua posizione per sapere cosa hai sopra. Consentila nelle impostazioni del browser per questo sito, poi riprova.' : 'Non riesco a trovare la tua posizione. Esci all’aperto e riprova.'); return; }
  if (!on) return;
  try{ lock = await navigator.wakeLock?.request('screen'); }catch(e){}
  app.refresh(me); timers.push(setInterval(() => app.refresh(me), 5000));

  // ---- chi c'è in cielo
  function scan(){
    list = app.objects(me).map(o => { const old = list.find(x => x.o === o.o); return Object.assign(old || {}, o); });
    sunAt = app.sun(me);
  }
  scan(); timers.push(setInterval(scan, 1000));
  const t0 = Date.now();
  timers.push(setInterval(() => {
    const n = list.filter(o => o.kind === 'air').length;
    if (raw && !offOk) say('Tieni il telefono piatto un secondo, come una bussola, poi alzalo verso il cielo.');
    else if (!raw && Date.now() - t0 > 2500) say(perm === 'denied' ? 'Sensori non consentiti: guardati intorno trascinando il dito.' : 'Qui non ci sono sensori: guardati intorno trascinando il dito.');
    else if (!n && Date.now() - t0 > 9000) say('Nessun aereo sopra di te adesso. Resto in ascolto…');
    else if (raw && Date.now() - t0 < 9000) say('Inquadra un aereo. Se non combacia, trascina di lato per allineare.');
    else say('');
  }, 500));

  // ---- disegno
  function frame(){
    if (!on) return; requestAnimationFrame(frame);
    let ax;
    if (raw && offOk){
      ax = axes(raw[0] + off, raw[1], raw[2], screen.orientation?.angle ?? window.orientation ?? 0);
      for (const k in ax) ax[k] = turn(ax[k], yaw);
      if (smooth) for (const k in ax){ const v = ax[k].map((x,i) => smooth[k][i] + (x - smooth[k][i])*.25), n = Math.hypot(...v) || 1; ax[k] = v.map(x => x/n); }
      smooth = ax;
    } else ax = axesFrom(yaw, pitch);
    const F = Math.max(W, H)/2/Math.tan(33*D);         // apertura tipica della fotocamera di un telefono
    const proj = v => { const z = dot(v, ax.f); return z < .05 ? null : [W/2 + dot(v, ax.r)/z*F, H/2 - dot(v, ax.u)/z*F]; };
    cx.setTransform(K,0,0,K,0,0); cx.clearRect(0,0,W,H);
    if (!stream){ const g = cx.createLinearGradient(0,0,0,H), h = Math.asin(Math.max(-1, Math.min(1, ax.f[2])))/D, day = sunAt ? Math.max(0, Math.min(1, (sunAt.el+8)/16)) : 0, mix = (a,b) => a.map((x,i) => Math.round(x+(b[i]-x)*day)).join(',');
      g.addColorStop(0, `rgb(${mix([4,7,18],[24,78,150])})`); g.addColorStop(1, h > 20 ? `rgb(${mix([10,18,40],[74,140,205])})` : `rgb(${mix([20,32,60],[140,185,225])})`); cx.fillStyle = g; cx.fillRect(0,0,W,H); }
    // orizzonte, altezze e punti cardinali
    cx.lineWidth = 1; cx.font = '600 13px -apple-system,system-ui,sans-serif'; cx.textAlign = 'center';
    for (const e of [0,30,60]){ cx.strokeStyle = e ? 'rgba(255,255,255,.16)' : 'rgba(255,255,255,.6)'; cx.beginPath(); let pen = false;
      for (let a=0;a<=360;a+=4){ const p = proj(dirOf(a, e)); if (!p){ pen = false; continue; } pen ? cx.lineTo(...p) : cx.moveTo(...p); pen = true; } cx.stroke(); }
    CARD.forEach((c,i) => { const p = proj(dirOf(i*45, 0)); if (p){ cx.fillStyle = c === 'N' ? '#ff6b6b' : '#fff'; cx.fillText(c, p[0], p[1]+18); } });
    if (sunAt && sunAt.el > -1){ const p = proj(sunAt.v); if (p){ cx.fillStyle = '#ffd84d'; cx.beginPath(); cx.arc(p[0], p[1], 13, 0, 7); cx.fill(); cx.fillText('Sole', p[0], p[1]+30); } }
    // il più vicino al centro del mirino
    let best = null, bd = Math.cos(9*D);
    for (const o of list){ Object.assign(o, o.now()); const p = proj(o.v); o.x = p?.[0]; o.y = p?.[1]; const c = dot(o.v, ax.f); if (c > bd){ bd = c; best = o; } }
    target = best;
    for (const o of [...list].sort((a,b) => b.dist - a.dist)){
      if (o.x == null || o.x < -40 || o.x > W+40 || o.y < -40 || o.y > H+40) continue;
      const hot = o === best, s = Math.max(5, Math.min(13, 13 - o.dist/9000)); cx.fillStyle = cx.strokeStyle = hot ? '#ffcc33' : o.kind === 'sat' ? '#c9a2ff' : '#fff';
      cx.beginPath(); cx.arc(o.x, o.y, hot ? 5 : 3, 0, 7); cx.fill(); cx.lineWidth = hot ? 2.5 : 1.2; cx.beginPath(); cx.arc(o.x, o.y, s+8, 0, 7); cx.stroke();
      if (hot || o.dist < 45000 || o.kind === 'sat'){ cx.lineWidth = 3; cx.strokeStyle = 'rgba(0,0,0,.65)'; const t = `${o.name} · ${o.kind === 'sat' ? Math.round(o.dist/1000)+' km' : (o.dist/1000).toFixed(o.dist < 1e4 ? 1 : 0).replace('.', ',')+' km'}`; cx.strokeText(t, o.x, o.y-s-14); cx.fillText(t, o.x, o.y-s-14); }
    }
    cx.strokeStyle = best ? '#ffcc33' : 'rgba(255,255,255,.55)'; cx.lineWidth = 2; const m = 30; cx.beginPath(); for (const [a,b] of [[-1,-1],[1,-1],[1,1],[-1,1]]){ cx.moveTo(W/2+a*m, H/2+b*(m-10)); cx.lineTo(W/2+a*m, H/2+b*m); cx.lineTo(W/2+a*(m-10), H/2+b*m); } cx.stroke();
    // scheda in basso: quello inquadrato, oppure dove girarsi per trovare il più vicino
    let html = '', k = '';
    if (best){ html = app.describe(best.o, best); k = 'o'; }
    else { const n = list.filter(o => o.kind === 'air').sort((a,b) => a.dist-b.dist)[0]; if (n && n.el > 0){ const t = wrap(n.az - Math.atan2(ax.f[0], ax.f[1])/D), up = n.el - Math.asin(ax.f[2])/D;
      const side = Math.abs(t) < 8 ? '' : `${Math.round(Math.abs(t)/5)*5}° a ${t > 0 ? 'destra' : 'sinistra'}`, ver = Math.abs(up) < 8 ? '' : up > 0 ? 'più in alto' : 'più in basso';
      html = `<b>${t < -8 ? '←' : t > 8 ? '→' : up > 0 ? '↑' : '↓'} ${app.esc(n.name)}</b><small>Il più vicino: ${[side, ver].filter(Boolean).join(', ')} · verso ${cardinal(n.az)}</small>`; k = 'n'; } }
    if (html !== cardKey){ cardKey = html; card.innerHTML = html; card.hidden = !html; card.classList.toggle('hot', k === 'o'); }
  }
  frame();
}

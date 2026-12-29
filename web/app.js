import * as THREE from 'three';
import { api, net, every, wake, imgUrls, setServer, probe, seaView, seaItems, seaShip, stationList } from './net.js';
import { openSky, skyOpen, look, cardinal } from './sky.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

// ------------------------------------------------------------------ categorie, colori, filtri
// group: sezione del pannello · vehicle: conta come mezzo · event: oggetto fermo (evento/luogo) · overlay: solo strati immagine
const KINDS = {
  air:{group:'Mezzi', vehicle:true, name:'Aerei', icon:'✈', shape:0, scale:1, note:'Tutto il mondo · ADS-B',
    subs:{volo:['In volo','#ffc83d'], militare:['Militari','#ff7a45'], emergenza:['Emergenza 7700/7600/7500','#ff2d55'], terra:['A terra','#9aa3b2']}},
  ship:{group:'Mezzi', vehicle:true, name:'Navi e traghetti', icon:'⛴', shape:1, scale:.9, note:'AIS',
    subs:{cargo:['Cargo','#3fa9ff'], tanker:['Petroliere','#7b7bff'], passeggeri:['Passeggeri/traghetti','#2fe3e3'],
          pesca:['Pesca','#5fd6a8'], diporto:['Diporto/vela','#b8e1ff'], altro:['Altre','#7d9cc0']}},
  train:{group:'Mezzi', vehicle:true, name:'Treni', icon:'🚆', shape:2, scale:.95, note:'Italia · Finlandia · USA/Canada · Norvegia · Boston',
    subs:{italia:['Italia (stimati)','#ff3030'], finlandia:['Finlandia','#ff6f91'], helsinki:['Helsinki (HSL)','#d98cff'],
          nordamerica:['USA e Canada','#ff8a5c'], norvegia:['Norvegia','#ff5fb0'], boston:['Boston','#ffa3a3']}},
  transit:{group:'Mezzi', vehicle:true, name:'Bus, tram e metro', icon:'🚌', shape:3, scale:.72, note:'Paesi Bassi · Helsinki · Norvegia · Boston',
    subs:{bus:['Bus','#3ddc84'], tram:['Tram','#c0ea4c'], metro:['Metro','#14c9a5']}},
  balloon:{group:'Mezzi', vehicle:true, name:'Palloni sonda meteo', icon:'🎈', shape:5, scale:.85, note:'Radiosonde in volo · SondeHub',
    subs:{salita:['In salita','#f2f2f2'], discesa:['In discesa','#ffb3c1'], atterrati:['Atterrati','#8d8d8d']}},
  airport:{group:'Mezzi', event:true, name:'Aeroporti', icon:'🛫', shape:10, scale:.55, note:'Clicca per arrivi e partenze live',
    subs:{grandi:['Grandi','#e8d9a8'], medi:['Medi','#a99f84']}},
  station:{group:'Mezzi', event:true, name:'Stazioni italiane', icon:'🚉', shape:12, scale:.6, note:'Tocca una stazione per partenze e arrivi',
    subs:{principali:['Principali','#ff8f8f'], altre:['Altre, da vicino','#c98a8a']}},
  wx:{group:'Meteo', overlay:true, name:'Mappe meteo', icon:'☁', note:'Strati sopra il globo',
    subs:{nuvole:['Nuvole','#ffffff'], radar:['Radar pioggia','#4da3ff'], precip:['Pioggia da satellite','#5ad1ff'],
          temp:['Temperatura','#ff9b4d'], vento:['Vento','#9ef0c8']}},
  lightning:{group:'Meteo', event:true, name:'Fulmini', icon:'⚡', shape:11, scale:.55, note:'In tempo reale · Blitzortung',
    subs:{fulmini:['Ultimi 15 min','#fff27a']}},
  tornado:{group:'Meteo', event:true, name:'Tornado e temporali', icon:'🌪', shape:7, scale:.8, note:'Allerte attive NWS (USA) · segnalazioni SPC',
    subs:{tornado:['Allerta tornado','#ff375f'], watch:['Vigilanza tornado','#ffd60a'], temporale:['Temporale severo','#ff9f0a'], segnalazioni:['Tornado segnalati oggi','#bf5af2']}},
  cyclone:{group:'Meteo', event:true, name:'Cicloni e uragani', icon:'🌀', shape:8, scale:1.5, note:'Attivi, con traiettoria · GDACS',
    subs:{rosso:['Allerta rossa','#ff3b30'], arancio:['Allerta arancione','#ff9500'], verde:['Allerta verde','#34c759']}},
  quake:{group:'Natura', event:true, name:'Terremoti', icon:'🌐', shape:6, scale:.6, note:'Ultime 24 ore · USGS',
    subs:{forti:['Magnitudo 5+','#ff3b30'], medi:['3 – 5','#ff9500'], deboli:['Sotto 3','#ffd60a']}},
  event:{group:'Natura', event:true, name:'Incendi, vulcani e altro', icon:'🔥', shape:7, scale:.8, note:'Eventi in corso · NASA EONET',
    subs:{incendio:['Incendi','#ff6a00'], vulcano:['Vulcani','#ff2d55'], tempesta:['Tempeste','#64d2ff'], ghiaccio:['Ghiacci','#d8f3ff'], altro:['Altri','#b0b0b0']}},
  sat:{group:'Spazio', vehicle:true, name:'Satelliti', icon:'🛰', shape:4, scale:.9, note:'Orbite calcolate in tempo reale',
    subs:{stations:['Stazioni spaziali','#ffffff'], visual:['Più luminosi','#c58cff'], gnss:['GPS/Galileo','#ff8ad8'],
          weather:['Meteo','#8ab4ff'], starlink:['Starlink','#9d93cc']}},
  launch:{group:'Spazio', event:true, name:'Lanci di razzi', icon:'🚀', shape:9, scale:1.2, note:'Prossimi lanci con conto alla rovescia',
    subs:{imminenti:['Entro 48 ore','#ff9d3d'], futuri:['Più avanti','#9db8ff']}},
};
const filt = {};
for (const k in KINDS){ filt[k] = {on:true, subs:{}}; for (const s in KINDS[k].subs) filt[k].subs[s] = true; }
filt.air.subs.terra = false; filt.sat.subs.starlink = false; filt.airport.subs.medi = false; filt.balloon.on = false;
Object.assign(filt.wx.subs, {precip:false, temp:false, vento:false});
filt.quake.subs.deboli = false; filt.event.subs.ghiaccio = false; filt.event.subs.altro = false;
try { const saved = JSON.parse(localStorage.getItem('globe-filters')||'null');
  if (saved) for (const k in saved) if (filt[k]) { filt[k].on = saved[k].on; Object.assign(filt[k].subs, saved[k].subs); } } catch(e){}
const saveFilt = () => { try{ localStorage.setItem('globe-filters', JSON.stringify(filt)); }catch(e){} };
const hex2rgb = h => [1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255);
const SUBCOL = {}; for (const k in KINDS){ SUBCOL[k]={}; for (const s in KINDS[k].subs) SUBCOL[k][s]=hex2rgb(KINDS[k].subs[s][1]); }

// ------------------------------------------------------------------ utilità
const isPhone = () => innerWidth < 760;
const isTouch = matchMedia('(pointer: coarse)').matches;
// su telefono, con la scheda aperta in basso, il centro del globo sale nella parte libera dello schermo
function updateViewOffset(){
  dirty = true;
  if (isPhone() && (document.getElementById('detail').classList.contains('show') || document.body.classList.contains('sheet-open')))
    camera.setViewOffset(innerWidth, innerHeight, 0, innerHeight*0.22, innerWidth, innerHeight);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
const D2R = Math.PI/180, R2D = 180/Math.PI, EARTH_R = 6371000, ALT_EXAG = 14;
const $ = id => document.getElementById(id);
function xyzR(lat, lon, r, out=new THREE.Vector3()){
  const phi = (90-lat)*D2R, th = (lon+180)*D2R;
  return out.set(-r*Math.sin(phi)*Math.cos(th), r*Math.cos(phi), r*Math.sin(phi)*Math.sin(th));
}
const xyz = (lat, lon, alt=0, out) => xyzR(lat, lon, 1 + (alt/EARTH_R)*ALT_EXAG, out);
function toLatLon(v){
  const n = v.clone().normalize();
  let lon = Math.atan2(n.z, -n.x)*R2D - 180; if (lon < -180) lon += 360;
  return {lat: 90 - Math.acos(n.y)*R2D, lon};
}
function dest(lat, lon, brg, dist){
  const d = dist/EARTH_R, p1 = lat*D2R, l1 = lon*D2R, b = brg*D2R;
  const p2 = Math.asin(Math.sin(p1)*Math.cos(d) + Math.cos(p1)*Math.sin(d)*Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b)*Math.sin(d)*Math.cos(p1), Math.cos(d)-Math.sin(p1)*Math.sin(p2));
  return [p2*R2D, ((l2*R2D+540)%360)-180];
}
function hav(a1,o1,a2,o2){
  const dl=(a2-a1)*D2R, dn=(o2-o1)*D2R;
  const h=Math.sin(dl/2)**2+Math.cos(a1*D2R)*Math.cos(a2*D2R)*Math.sin(dn/2)**2;
  return 2*EARTH_R*Math.asin(Math.min(1,Math.sqrt(h)));
}
const STOPS = [[0,[255,106,61]],[2500,[255,180,50]],[5000,[230,240,60]],[7500,[79,224,138]],[9500,[42,211,230]],[11500,[77,124,255]],[13500,[192,88,255]]];
function altColor(alt, ground){
  if (ground) return [154/255,163/255,178/255];
  for (let i=1;i<STOPS.length;i++) if (alt <= STOPS[i][0]){
    const [a0,c0]=STOPS[i-1],[a1,c1]=STOPS[i], t=Math.max(0,(alt-a0)/(a1-a0));
    return c0.map((c,k)=>(c+(c1[k]-c)*t)/255);
  }
  return STOPS[STOPS.length-1][1].map(c=>c/255);
}
const fmt = (n,d=0) => n==null||isNaN(n) ? '—' : Number(n).toLocaleString('it-IT',{maximumFractionDigits:d, minimumFractionDigits:d});
const esc = s => String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const hhmm = s => { if (!s) return '—'; const d = new Date(s); return isNaN(d) ? '—' : d.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}); };
function compass(d){ return ['N','NE','E','SE','S','SO','O','NO'][Math.round(((d%360)+360)%360/45)%8]; }

// ------------------------------------------------------------------ scena
const renderer = new THREE.WebGLRenderer({antialias:true, powerPreference:'low-power'});
let LITE = false; try{ LITE = sessionStorage.getItem('lite') === '1'; }catch(e){}
let pxRatio = LITE ? 1 : Math.min(devicePixelRatio, innerWidth < 760 ? 1.75 : 2); renderer.setPixelRatio(pxRatio);
renderer.setSize(innerWidth, innerHeight);
$('globe').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x02040a);
const camera = new THREE.PerspectiveCamera(45, innerWidth/innerHeight, 0.001, 200);
camera.position.copy(xyz(42, 12, 0).multiplyScalar(3.2));
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.enablePan = false; controls.minDistance = 1.03; controls.maxDistance = 14;
controls.autoRotateSpeed = 0.35;

const loader = new THREE.TextureLoader();
const IMG = 'img/';
const dayTex = loader.load(IMG+'earth-blue-marble.jpg');
const nightTex = loader.load(IMG+'earth-night.jpg');
dayTex.colorSpace = nightTex.colorSpace = THREE.SRGBColorSpace;
dayTex.anisotropy = nightTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
loader.load(IMG+'night-sky.png', t => {
  t.colorSpace = THREE.SRGBColorSpace;
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 32), new THREE.MeshBasicMaterial({map:t, side:THREE.BackSide, transparent:true, opacity:.55, depthWrite:false})));
  scene.children[scene.children.length-1].renderOrder = -1;
});
const earthMat = new THREE.ShaderMaterial({
  uniforms:{ day:{value:dayTex}, night:{value:nightTex}, sun:{value:new THREE.Vector3(1,0,0)}, useNight:{value:1} },
  vertexShader:`varying vec2 vUv; varying vec3 vN; void main(){ vUv=uv; vN=normalize(position);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`uniform sampler2D day,night; uniform vec3 sun; uniform float useNight; varying vec2 vUv; varying vec3 vN;
    void main(){ vec3 d=texture2D(day,vUv).rgb; vec3 n=texture2D(night,vUv).rgb;
      float k=dot(normalize(vN),sun); float m=smoothstep(-.12,.12,k);
      vec3 dayc=d*(.55+.6*max(k,0.)); vec3 nightc=d*.12+n*1.25;
      vec3 c=mix(nightc,dayc,m); c=mix(d*.95,c,useNight);
      gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
    }`
});
scene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), earthMat));
scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.13, 64, 48), new THREE.ShaderMaterial({
  side:THREE.BackSide, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
  vertexShader:`varying vec3 vN; varying vec3 vP; void main(){ vN=normalize(normalMatrix*normal); vP=(modelViewMatrix*vec4(position,1.)).xyz;
    gl_Position=projectionMatrix*vec4(vP,1.);}`,
  fragmentShader:`varying vec3 vN; varying vec3 vP; void main(){ float k=dot(vN,normalize(-vP));
    float i=pow(smoothstep(0.,-.46,k),2.4)*.75; gl_FragColor=vec4(vec3(.3,.55,1.)*i,1.); }`
})));
function updateSun(){
  const now = new Date(), doy = (now - Date.UTC(now.getUTCFullYear(),0,0))/864e5;
  const decl = -23.44*Math.cos(2*Math.PI/365*(doy+10));
  const hrs = now.getUTCHours()+now.getUTCMinutes()/60+now.getUTCSeconds()/3600;
  earthMat.uniforms.sun.value.copy(xyz(decl, -(hrs-12)*15)).normalize();
}
updateSun(); setInterval(updateSun, 60000);

const borders = new THREE.Group(); scene.add(borders);
fetch(isPhone() ? 'vendor/countries-110m.json' : 'vendor/countries-50m.json').then(r=>r.json()).then(topo=>{
  const mesh = topojson.mesh(topo, topo.objects.countries), pts = [];
  for (const line of mesh.coordinates) for (let i=1;i<line.length;i++)
    pts.push(xyzR(line[i-1][1], line[i-1][0], 1.0006), xyzR(line[i][1], line[i][0], 1.0006));
  borders.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({color:0xbcd3ff, transparent:true, opacity:.28, depthWrite:false})));
}).catch(()=>{});

// ------------------------------------------------------------------ icone (sprite ruotati nello shader)
const CAP = 250000;
const pos = new Float32Array(CAP*3), dir = new Float32Array(CAP*3), col = new Float32Array(CAP*3);
const sel = new Float32Array(CAP), shp = new Float32Array(CAP), scl = new Float32Array(CAP), alp = new Float32Array(CAP);
const pgeo = new THREE.BufferGeometry();
const attr = (name, arr, n) => pgeo.setAttribute(name, new THREE.BufferAttribute(arr,n).setUsage(THREE.DynamicDrawUsage));
attr('position',pos,3); attr('aDir',dir,3); attr('aColor',col,3); attr('aSel',sel,1); attr('aShape',shp,1); attr('aScale',scl,1); attr('aAlpha',alp,1);
pgeo.setDrawRange(0,0);
const pmat = new THREE.ShaderMaterial({
  transparent:true, depthWrite:false,
  uniforms:{ uPx:{value:6}, uAspect:{value:innerWidth/innerHeight}, uDim:{value:0} },
  vertexShader:`attribute vec3 aDir; attribute vec3 aColor; attribute float aSel; attribute float aShape; attribute float aScale; attribute float aAlpha;
    uniform float uPx; uniform float uAspect;
    varying vec3 vC; varying float vA; varying float vSel; varying float vShape; varying float vPx; varying float vAl;
    void main(){
      vec4 c1=projectionMatrix*modelViewMatrix*vec4(position,1.);
      vec4 c2=projectionMatrix*modelViewMatrix*vec4(position+aDir*.002,1.);
      vec2 d=(c2.xy/c2.w-c1.xy/c1.w)*vec2(uAspect,1.);
      vA=atan(d.y,d.x); vC=aColor; vSel=aSel; vShape=aShape; vAl=aAlpha;
      gl_Position=c1; vPx=uPx*aScale*(1.+aSel*.9); gl_PointSize=vPx;
    }`,
  fragmentShader:`varying vec3 vC; varying float vA; varying float vSel; varying float vShape; varying float vPx; varying float vAl; uniform float uDim;
    float rbox(vec2 p, vec2 b, float r){ return length(max(abs(p)-b+r,0.))-r; }
    bool inside(vec2 p, float s){
      float ax=abs(p.x);
      if (s<.5){ // aereo
        bool fus = ax < .11*(1.-smoothstep(.55,.95,p.y)*.6) && p.y>-.82 && p.y<.95;
        float wc=.12-.42*ax; bool wing = ax<.92 && p.y>wc-.16 && p.y<wc+.07;
        float tc=-.6-.25*ax; bool tail = ax<.38 && p.y>tc-.12 && p.y<tc+.08;
        return fus||wing||tail;
      }
      if (s<1.5){ // nave: scafo con prua a punta
        return p.y>-.82 && p.y<.95 && ax < .36*clamp((.95-p.y)/.6,0.,1.);
      }
      if (s<2.5){ // treno: vagone allungato con muso arrotondato
        return rbox(p, vec2(.28,.9), .2) < 0.;
      }
      if (s<3.5){ // bus/tram: tondo con freccia di direzione
        return length(p) < .55 || (p.y>.25 && p.y<.95 && ax < .38*(.95-p.y)/.7);
      }
      float ay=abs(p.y), r=length(p);
      if (s<4.5) // satellite: corpo + pannelli solari
        return (ax<.24 && ay<.24) || (ax>.32 && ax<.98 && ay<.17) || (ax<.34 && ay<.04);
      if (s<5.5) // pallone sonda
        return length(p-vec2(0.,.3))<.6 || (ax<.07 && p.y<-.2 && p.y>-.95);
      if (s<6.5) return r<.92;                                   // terremoto
      if (s<7.5) return p.y>-.78 && p.y<.92-ax*1.75;             // triangolo (allerta, incendio, vulcano)
      if (s<8.5) return (r>.52 && r<.92 && !(p.x>0.&&p.y>0.&&p.x<.5)) || r<.26 || (r<.92 && p.x>.0 && p.y>.0 && abs(p.y-p.x)<.12); // ciclone
      if (s<9.5) // razzo
        return (ax<.2 && p.y>-.55 && p.y<.55) || (p.y>=.55 && p.y<.97 && ax<.2*(.97-p.y)/.42) || (p.y<-.2 && p.y>-.9 && ax<.2+(-.2-p.y)*.55);
      if (s<10.5) return ax<.62 && ay<.62;                       // aeroporto
      if (s<11.5) return (ax*ay<.035 && r<.98) || r<.22;          // fulmine (stella)
      return (r>.55 && r<.9) || r<.28;                           // stazione
    }
    void main(){
      vec2 p=gl_PointCoord*2.-1.; p.y=-p.y;
      float a = vShape>3.5 ? 0. : -(vA-1.5707963); float cs=cos(a), sn=sin(a);
      p=vec2(cs*p.x-sn*p.y, sn*p.x+cs*p.y);
      bool outer=inside(p,vShape); if(!outer) discard;
      bool inner=inside(p*1.2,vShape);
      vec3 c = vSel>.5 ? vec3(1.,.86,.25) : vC;
      if(!inner && vPx>9.) c = vSel>.5 ? vec3(1.) : vec3(.02,.03,.06);
      gl_FragColor=vec4(c, vSel>.5 ? 1. : (1.-uDim*.7)*vAl);
    }`
});
const points = new THREE.Points(pgeo, pmat);
points.frustumCulled = false;
points.renderOrder = 2;
scene.add(points);

// ------------------------------------------------------------------ stato
const objs = new Map();     // chiave "tipo:id" -> oggetto
let drawList = [];
let clockOffset = 0;
const nowSrc = () => Date.now()/1000 + clockOffset;
let savedLabels = false; try{ savedLabels = localStorage.getItem('globe-labels') === '1'; }catch(e){}
const opt = { labels:savedLabels, borders:true, night:true, rotate:false, altColor:false };
let page = null, firstData = false;
let selected = null, trail = [], lastVis = 0, dirty = true, detailTouchAt = 0;
const replay = {active:false, snaps:[], t:0, playing:true, speed:30, last:0};
const MAX_DR = {air:1500, ship:900, train:90, transit:45, balloon:120};

function getObj(kind, id){
  const key = kind+':'+id; let o = objs.get(key);
  if (!o){ o = {key, kind, id}; objs.set(key, o); }
  return o;
}
function touchTrail(o, lat, lon, alt){
  if (o === selected){ trail.push([lat, lon, alt||0]); if (trail.length > 3000) trail.shift(); }
}

// ---- aerei: OpenSky (mondo) + adsb.lol/adsb.fi (live)
function upsertAir(hex, d){
  const o = getObj('air', hex);
  if (d.t != null && o.t != null && d.t < o.t - 1){
    for (const k of ['type','reg','desc','op','country','cs','cat','squawk']) if (d[k]) o[k] = d[k];
    return o;
  }
  if (d.t !== o.t) touchTrail(o, d.lat, d.lon, d.alt);
  for (const k in d) if (d[k] !== undefined && d[k] !== null && d[k] !== '') o[k] = d[k];
  if ('emergency' in d && !d.emergency) o.emergency = null;
  if (d.ground === false) o.ground = false;
  const sq = o.squawk;
  o.sub = o.ground ? 'terra' : (o.emergency || sq==='7700' || sq==='7600' || sq==='7500') ? 'emergenza' : o.mil ? 'militare' : 'volo';
  o.name = o.cs || o.reg || hex.toUpperCase();
  return o;
}
let lastGlobal = 0, globalMeta = {};
async function pollGlobal(){
  try{
    const {data:j, headers:h} = await api('/api/global?since='+lastGlobal, {meta:true, timeout:30000});
    globalMeta = { fetched:+h.get('X-Fetched-At'), next:+h.get('X-Next-At'), credits:h.get('X-Credits') };
    if (globalMeta.fetched && globalMeta.fetched !== lastGlobal){
      if (j.states){
        lastGlobal = globalMeta.fetched;
        const seenNow = new Set();
        for (const s of j.states){
          if (s[5]==null || s[6]==null) continue;
          seenNow.add(s[0]);
          upsertAir(s[0], { cs:(s[1]||'').trim(), country:s[2], t:s[3]||s[4], lon:s[5], lat:s[6],
            alt:s[7] ?? s[13] ?? 0, ground:!!s[8], spd:s[9]||0, hdg:s[10]||0, vr:s[11]||0, squawk:s[14], cat:s[17] });
        }
        const cutoff = j.time - 120;
        for (const [k,o] of objs) if (o.kind==='air' && !seenNow.has(o.id) && (o.t||0) < cutoff && o !== selected) objs.delete(k);
        ready();
      }
    }
  }catch(e){}
}
const HUBS = [[50,8],[51.5,-0.5],[41.5,12.5],[40.3,-3.7],[48.8,2.5],[45.5,9.2],[52.3,13],[59.5,15],[55.7,37.6],[41,29],
  [40.6,-74],[33.6,-84.4],[41.9,-87.9],[32.8,-97],[34,-118.4],[37.6,-122.4],[47.4,-122.3],[39.8,-104.7],[26,-80.5],[43.7,-79.6],
  [19.4,-99.1],[-23.4,-46.5],[25.2,55.4],[28.5,77.1],[19.1,72.9],[31.1,121.8],[40,116.5],[22.5,113.9],[35.6,139.8],[37.5,126.8],
  [1.4,104],[13.7,100.7],[-33.9,151.2],[-26.1,28.2],[-37.7,144.8],[30,31.4],[14.5,121],[49.2,-123.2],[45.5,-73.7],[61.2,-150]];
let hubIdx = 0, regionTurn = 0;
function ingestAdsb(j){
  if (!j || !j.ac) return;
  if (j.ac.length) ready();
  if (j.now) clockOffset = clockOffset*0.8 + (j.now/1000 - Date.now()/1000)*0.2;
  const tnow = (j.now||Date.now())/1000;
  for (const a of j.ac){
    if (a.lat==null || a.lon==null || !a.hex || a.hex.startsWith('~')) continue;
    const ground = a.alt_baro === 'ground';
    const altft = ground ? 0 : (typeof a.alt_baro==='number' ? a.alt_baro : a.alt_geom);
    upsertAir(a.hex.toLowerCase(), { cs:(a.flight||'').trim(), reg:a.r, type:a.t, desc:a.desc, op:a.ownOp,
      lat:a.lat, lon:a.lon, t:tnow-(a.seen_pos||0), alt:(altft||0)*0.3048, ground,
      spd:(a.gs||0)*0.514444, hdg:a.track ?? a.true_heading ?? 0, vr:((a.baro_rate ?? a.geom_rate)||0)*0.00508,
      squawk:a.squawk, cat:a.category, emergency:a.emergency && a.emergency!=='none' ? a.emergency : null, live:Date.now(),
      mil: (a.dbFlags & 1) ? true : undefined });
  }
}
async function pollRegion(lat, lon, r = 250){
  try{ ingestAdsb(await api(`/api/region?lat=${lat}&lon=${lon}&r=${r}`, {timeout:20000})); }catch(e){}
}
// zona inquadrata ogni 8 s (il raggio segue lo zoom); gli altri continenti di rado, se c'è già la fotografia mondiale
every(isPhone() ? 8000 : 5000, async ()=>{
  if (!filt.air.on) return;
  regionTurn++;
  if (regionTurn % (globalMeta.fetched ? 4 : 2)){ const c = toLatLon(camera.position); await pollRegion(c.lat, c.lon, Math.round(Math.min(250, Math.max(50, (camera.position.length()-1)*1100)))); }
  else { const h = HUBS[hubIdx++ % HUBS.length]; await pollRegion(h[0], h[1]); }
});

// ---- navi, treni, trasporto urbano
async function pollLayer(kind){
  const zoomed = (kind === 'transit' || kind === 'ship') && camera.position.length() < 1.7, at = zoomed ? toLatLon(camera.position) : null;
  if (!filt[kind].on && !(kind === 'train' && placeF.q)) return;
  try{
    const j = await api('/api/layer/'+kind+(at ? `?near=${at.lat.toFixed(1)},${at.lon.toFixed(1)},${Math.ceil((camera.position.length()-1)*45)+3}` : ''), {timeout:20000});
    const seen = ingestItems(kind, j.items);
    for (const [k,o] of objs) if (o.kind===kind && !seen.has(k) && o !== selected && (o.sea ? nowSrc()-(o.t||0) > 1800 : !j.partial || Date.now()-(o.seen||0) > 300000)) objs.delete(k);
    if (j.items.length) ready();
  }catch(e){}
}
function ingestItems(kind, items, sea){
    const seen = new Set();
    for (const [id,sub,lat,lon,spd,hdg,t,name,from,to,depT,arrT,delay] of items){
      const o = getObj(kind, id); seen.add(o.key);
      if (o.t && t && t < o.t){ o.seen = Date.now(); continue; }
      if (t !== o.t) touchTrail(o, lat, lon, 0);
      Object.assign(o, {sub, lat, lon, spd, hdg, t, name, from, to, depT, arrT, delay, seen:Date.now()}); if (sea) o.sea = true;
    }
    return seen;
}

async function pollAirx(){ if (!filt.air.on) return; try{ ingestAdsb(await api('/api/airx', {timeout:40000})); }catch(e){} }
every(60000, pollAirx);
every(15000, () => pollLayer('train')); every(5000, shipJob());
// bus, tram e navi: spesso solo da vicino, da lontano sono puntini; subito se entri o esci da una zona
function zoomJob(kind, near, far){ let at = 0, was = null, where = null;
  return async () => { const c = camera.position, close = c.length() < 1.7, here = toLatLon(c);
    const moved = close && where && hav(here.lat, here.lon, where.lat, where.lon) > (c.length()-1)*2.5e6;
    if (close === was && !moved && Date.now() - at < (close ? near : far)) return;
    at = Date.now(); was = close; where = here; await pollLayer(kind); }; }
// navi: da lontano quelle del server, da vicino tutte quelle della zona inquadrata
function shipJob(){ const far = zoomJob('ship', 60000, 120000);
  return async () => { far(); const d = camera.position.length(); if (!filt.ship.on || d > 1.6) return;
    const c = toLatLon(camera.position); await seaView(c.lat, c.lon, (d-1)*32);
    const a = seaItems(); if (a.length){ ingestItems('ship', a, true); ready(); } }; }
every(5000, zoomJob('transit', 10000, 60000)); pollLayer('balloon');   // SondeHub: una lettura quando serve, mai a ripetizione

// ---- satelliti (TLE CelesTrak + SGP4 nel browser)
const satLoaded = {};
async function loadSats(group){
  if (satLoaded[group]) return; satLoaded[group] = 'loading';
  try{
    const txt = await api('/api/tle/'+group, {as:'text', timeout:40000});
    const L = txt.split(/\r?\n/);
    for (let i=0; i+2<L.length; i++){
      if (!L[i+1].startsWith('1 ') || !L[i+2].startsWith('2 ')) continue;
      const name = L[i].trim(), id = L[i+1].slice(2,7).trim();
      try{
        const satrec = satellite.twoline2satrec(L[i+1], L[i+2]);
        const o = getObj('sat', id);
        if (!o.satrec || group==='stations'){ Object.assign(o, {satrec, name, sub:group, l1:L[i+1], l2:L[i+2]}); }
      }catch(e){}
      i += 2;
    }
    satLoaded[group] = true; propagateSats();
  }catch(e){ satLoaded[group] = false; }
}
function satState(o, date){
  const pv = satellite.propagate(o.satrec, date);
  if (!pv.position || typeof pv.position === 'boolean') return null;
  const g = satellite.eciToGeodetic(pv.position, satellite.gstime(date));
  const v = pv.velocity;
  return { lat: satellite.degreesLat(g.latitude), lon: satellite.degreesLong(g.longitude), altKm: g.height,
           vel: Math.hypot(v.x, v.y, v.z) };
}
function propagateSats(){
  if (!filt.sat.on) return;
  const date = replay.active ? new Date(replay.t*1000) : new Date();
  for (const o of objs.values()){
    if (o.kind !== 'sat' || !filt.sat.subs[o.sub]) continue;
    const s = satState(o, date); if (!s) { o.bad = true; continue; }
    o.bad = false; o.lat = o.cl = s.lat; o.lon = o.co = s.lon; o.altKm = s.altKm; o.vel = s.vel; o.t = date/1000;
  }
}
function ensureSats(){ if (filt.sat.on) for (const g in filt.sat.subs) if (filt.sat.subs[g]) loadSats(g); }
every(300000, async () => ensureSats()); setInterval(() => { if (!document.hidden) propagateSats(); }, isPhone() ? 1000 : 500);

// ------------------------------------------------------------------ tratte dei voli e filtro per tratta / orario
const routeAps = {};            // ICAO -> [iata, nome, città, paese, lat, lon]
const routeAsked = new Set();
let routeStatus = '';
async function pollRoutes(){
  const want = [];
  for (const o of objs.values()) if (o.kind==='air' && o.cs && !routeAsked.has(o.cs)) { want.push(o.cs); routeAsked.add(o.cs); }
  for (let i=0; i<want.length; i+=6000){
    try{
      const j = await api('/api/routes', {method:'POST', timeout:60000, headers:{'Content-Type':'application/json'}, body:JSON.stringify({cs:want.slice(i,i+6000)})}); routeStatus = j.status || '';
      if (j.done){ const d = new Set(j.done); want.slice(i,i+6000).forEach(c => { if (!d.has(c) && /^[A-Z]{3}\d/.test(c)) routeAsked.delete(c); }); }  // le altre al prossimo giro
      Object.assign(routeAps, j.airports);
      if (j.status !== 'pronto') want.slice(i,i+6000).forEach(c=>routeAsked.delete(c));
      for (const o of objs.values()) if (o.kind==='air' && o.cs && j.routes[o.cs]) { o.legs = j.routes[o.cs]; o._leg = null; }
    }catch(e){ want.slice(i,i+6000).forEach(c=>routeAsked.delete(c)); }
  }
  airFilterVer++;
}
setTimeout(pollRoutes, 4000); every(30000, pollRoutes, {now:false});
const apObj = c => { const a = routeAps[c]; return a ? {icao:c, iata:a[0], name:a[1], city:a[2], cc:a[3], lat:a[4], lon:a[5]} : null; };
function routeOf(o){
  if (!o.legs || o.cl == null) return null;
  if (o._leg && Date.now() - o._leg.at < 60000) return o._leg.r;
  let best = null, bd = Infinity;
  for (let i=0;i<o.legs.length-1;i++){
    const a = apObj(o.legs[i]), b = apObj(o.legs[i+1]); if (!a || !b) continue;
    const d = hav(a.lat,a.lon,o.cl,o.co) + hav(o.cl,o.co,b.lat,b.lon) - hav(a.lat,a.lon,b.lat,b.lon);
    if (d < bd){ bd = d; best = {o:a, d:b}; }
  }
  // scartiamo tratte incompatibili con la posizione (nominativo riusato su un'altra rotta)
  if (best && bd > Math.max(400000, hav(best.o.lat,best.o.lon,best.d.lat,best.d.lon)*0.6)) best = null;
  o._leg = {at: Date.now(), r: best};
  return best;
}
// orari stimati: arrivo da distanza residua e velocità; partenza da distanza percorsa
function flightTimes(o, r){
  if (!r) return {};
  const now = Date.now(), flown = hav(r.o.lat,r.o.lon,o.cl,o.co), rem = hav(o.cl,o.co,r.d.lat,r.d.lon);
  if (o.ground){
    if (flown < 15000) return {dep:null, arr:null, state:'in partenza'};
    if (rem < 15000) return {dep:null, arr:null, state:'atterrato'};
    return {};
  }
  // arrivo: velocità attuale (in crociera ~ +7 min per discesa e avvicinamento)
  // appena decollato o ancora in salita va più piano della crociera: per le lunghe distanze usiamo almeno 210 m/s
  const spd = rem > 150000 ? Math.max(o.spd||0, 210) : Math.max(o.spd||0, 70);
  const arr = now + (rem/spd + (rem > 30000 ? 420 : 120))*1000;
  // partenza: velocità media tipica del volo, non quella attuale (in salita o in discesa è molto più bassa)
  const avg = flown > 300000 ? 215 : 150;
  const dep = now - (flown/avg + (flown > 300000 ? 900 : 600))*1000;
  return {arr, dep, flown, rem, state:'in volo'};
}
let regionNames = null; try{ regionNames = new Intl.DisplayNames(['it'], {type:'region'}); }catch(e){}
const ccName = cc => { try{ return regionNames?.of(cc) || ''; }catch(e){ return ''; } };
const norm = s => String(s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');
// nomi italiani delle città -> nome usato nell'archivio delle tratte (inglese)
const CITY_IT = {roma:'rome', milano:'milan', napoli:'naples', venezia:'venice', firenze:'florence', torino:'turin', genova:'genoa',
  londra:'london', parigi:'paris', monaco:'munich', 'monaco di baviera':'munich', francoforte:'frankfurt', lisbona:'lisbon', atene:'athens',
  mosca:'moscow', varsavia:'warsaw', bruxelles:'brussels', ginevra:'geneva', zurigo:'zurich', berlino:'berlin', amburgo:'hamburg',
  colonia:'cologne', siviglia:'seville', barcellona:'barcelona', pechino:'beijing', 'il cairo':'cairo', 'citta del messico':'mexico city',
  copenaghen:'copenhagen', stoccolma:'stockholm', edimburgo:'edinburgh', praga:'prague', cracovia:'krakow', bucarest:'bucharest',
  belgrado:'belgrade', gerusalemme:'jerusalem', dublino:'dublin', marsiglia:'marseille', nizza:'nice', lione:'lyon', tolosa:'toulouse',
  lussemburgo:'luxembourg', salonicco:'thessaloniki', 'san pietroburgo':'petersburg', anversa:'antwerp', losanna:'lausanne',
  siracusa:'syracuse', 'nuova delhi':'delhi', 'nuova york':'new york', tunisi:'tunis', algeri:'algiers', smirne:'izmir', cipro:'cyprus',
  'citta del capo':'cape town', 'san paolo':'sao paulo', 'buenos aires':'buenos aires', 'l avana':'havana', avana:'havana'};
function apMatches(ap, q){
  if (!ap) return false;
  const Q = q.trim().toUpperCase(); if (!Q) return true;
  if (Q === ap.iata || Q === ap.icao || (Q.length === 2 && Q === ap.cc)) return true;
  const n = norm(q).replace(/['’]/g,' ').trim(), en = CITY_IT[n];
  const city = norm(ap.city), name = norm(ap.name);
  return city.includes(n) || name.includes(n) || (en && (city.includes(en) || name.includes(en))) || norm(ccName(ap.cc)) === n;
}
let airFilt = {from:'', to:'', depFrom:'', depTo:'', arrFrom:'', arrTo:''}, airFilterVer = 0;
try{ Object.assign(airFilt, JSON.parse(localStorage.getItem('globe-airfilter')||'{}')); }catch(e){}
const airFilterOn = () => Object.values(airFilt).some(v => v);
function windowTs(a, b, kind){
  if (!a && !b) return null;
  const base = new Date(); const at = s => { const [h,m] = s.split(':').map(Number); const d = new Date(base); d.setHours(h, m, 0, 0); return +d; };
  let t1 = a ? at(a) : -Infinity, t2 = b ? at(b) : Infinity;
  if (a && b && t2 < t1) t2 += 864e5;                                  // a cavallo della mezzanotte
  if (kind === 'arr' && isFinite(t2) && t2 < Date.now() - 36e5){ t1 += 864e5; t2 += 864e5; }   // arrivi: domani
  if (kind === 'dep' && isFinite(t1) && t1 > Date.now() + 36e5){ t1 -= 864e5; t2 -= 864e5; }  // partenze: ieri
  return [t1, t2];
}
let winCache = null;
function matchFlight(o){
  const bucket = Math.floor(Date.now()/5000);
  if (o._fm && o._fm[0] === airFilterVer && o._fm[1] === bucket) return o._fm[2];
  let ok = true;
  const r = routeOf(o);
  if (airFilt.from || airFilt.to){ ok = !!r && apMatches(r.o, airFilt.from) && apMatches(r.d, airFilt.to); }
  if (ok && (winCache.dep || winCache.arr)){
    const t = flightTimes(o, r);
    if (winCache.dep) ok = t.dep != null && t.dep >= winCache.dep[0] && t.dep <= winCache.dep[1];
    if (ok && winCache.arr) ok = t.arr != null && t.arr >= winCache.arr[0] && t.arr <= winCache.arr[1];
  }
  o._fm = [airFilterVer, bucket, ok];
  return ok;
}
function setAirFilter(patch){
  Object.assign(airFilt, patch); airFilterVer++;
  winCache = {dep: windowTs(airFilt.depFrom, airFilt.depTo, 'dep'), arr: windowTs(airFilt.arrFrom, airFilt.arrTo, 'arr')};
  try{ localStorage.setItem('globe-airfilter', JSON.stringify(airFilt)); }catch(e){}
  for (const k in airFilt){ const el = $('af_'+k); if (el && el.value !== airFilt[k]) el.value = airFilt[k]; }
  $('afToggle')?.classList.toggle('on', airFilterOn());
  rebuild(); renderAirFilterResults();
}
winCache = {dep: windowTs(airFilt.depFrom, airFilt.depTo, 'dep'), arr: windowTs(airFilt.arrFrom, airFilt.arrTo, 'arr')};
setInterval(() => { winCache = {dep: windowTs(airFilt.depFrom, airFilt.depTo, 'dep'), arr: windowTs(airFilt.arrFrom, airFilt.arrTo, 'arr')}; }, 60000);
const hm = t => t ? new Date(t).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}) : '—';
const hmIn = ms => { const d = new Date(Date.now()+ms); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); };
function airFilterHtml(){
  return `<div class="af">
    <button class="tg ${airFilterOn()?'on':''}" id="afToggle" type="button">🔎 Filtra voli per tratta e orario</button>
    <div id="afBox" hidden>
      <div class="afgrid">
        <label for="af_from">Da</label><input type="search" id="af_from" placeholder="città, aeroporto o paese" autocomplete="off">
        <label for="af_to">A</label><input type="search" id="af_to" placeholder="es. Roma, JFK, Spagna" autocomplete="off">
        <label for="af_depFrom">Partito</label><span class="afrow">tra <input type="time" id="af_depFrom"> e <input type="time" id="af_depTo"></span>
        <label for="af_arrFrom">Arriva</label><span class="afrow">tra <input type="time" id="af_arrFrom"> e <input type="time" id="af_arrTo"></span>
      </div>
      <div class="afquick">
        <button class="chip" type="button" data-q="arr1">Arrivano entro 1 ora</button>
        <button class="chip" type="button" data-q="dep1">Partiti nell'ultima ora</button>
        <button class="chip" type="button" data-q="it">Da o per l'Italia</button>
        <button class="chip" type="button" data-q="reset">Azzera</button>
      </div>
      <div id="afRes"></div>
    </div></div>`;
}
function wireAirFilter(){
  for (const k in airFilt){ const el = $('af_'+k); if (!el) continue; el.value = airFilt[k];
    el.addEventListener(el.type === 'time' ? 'change' : 'input', () => setAirFilter({[k]: el.value})); }
  $('afToggle').onclick = () => { const b = $('afBox'); b.hidden = !b.hidden; renderAirFilterResults(); };
  document.querySelectorAll('.afquick .chip').forEach(c => c.onclick = () => {
    const q = c.dataset.q;
    if (q === 'arr1') setAirFilter({arrFrom: hmIn(0), arrTo: hmIn(36e5)});
    if (q === 'dep1') setAirFilter({depFrom: hmIn(-36e5), depTo: hmIn(0)});
    if (q === 'it') setAirFilter({from:'Italia', to:''});
    if (q === 'reset') setAirFilter({from:'', to:'', depFrom:'', depTo:'', arrFrom:'', arrTo:''});
  });
  $('afRes').addEventListener('click', e => { const row = e.target.closest('[data-key]'); if (!row) return;
    const o = objs.get(row.dataset.key); if (o){ select(o); flyTo(o.cl, o.co, 1.45); } });
}
function renderAirFilterResults(){
  const box = $('afBox'), el = $('afRes'); if (!box || box.hidden || !el) return;
  if (!airFilterOn()){ el.innerHTML = `<p class="afhint">Scrivi una città o un aeroporto, oppure scegli un orario: sul globo restano solo i voli che corrispondono. Orari e tratte sono stimati dai dati di volo.</p>`; return; }
  const list = []; let known = 0;
  for (const o of objs.values()){
    if (o.kind !== 'air' || o.lat == null) continue;
    if (o.cl == null){ o.cl = o.lat; o.co = o.lon; }
    if (o.legs) known++;
    if (filt.air.subs[o.sub] === false) continue;
    if (matchFlight(o)) list.push(o);
  }
  const rows = list.map(o => { const r = routeOf(o), t = flightTimes(o, r); return {o, r, t}; })
    .sort((a,b) => (a.t.arr ?? 9e15) - (b.t.arr ?? 9e15)).slice(0, 40);
  el.innerHTML = `<p class="afcount"><b>${fmt(list.length)}</b> voli corrispondono <span>· tratta nota per ${fmt(known)} voli${routeStatus && routeStatus!=='pronto' ? ' · '+esc(routeStatus) : ''}</span></p>
    <div class="aflist">${rows.map(({o,r,t}) => `<div class="afitem" data-key="${esc(o.key)}">
      <b>${esc(o.cs || o.id.toUpperCase())}</b><span class="rt">${r ? esc(r.o.iata||r.o.icao)+' → '+esc(r.d.iata||r.d.icao) : '—'}</span>
      <span class="r">${t.state && t.state!=='in volo' ? esc(t.state) : 'part. '+hm(t.dep)+' · arr. '+hm(t.arr)}</span></div>`).join('')}</div>
    ${list.length > 40 ? `<p class="afhint">Mostro i primi 40, in ordine di arrivo.</p>` : ''}`;
}
setInterval(renderAirFilterResults, 3000);
// ------------------------------------------------------------------ ricerca per luogo: "Bergamo" -> aerei e treni partiti da lì / diretti lì
const placeF = {q:'', mode:'from', ver:0, lat:null, lon:null};
const placeTextMatch = (txt, q) => {
  if (!txt) return false;
  const n = norm(q).replace(/['’]/g,' ').trim(), t = norm(txt), en = CITY_IT[n];
  return t.includes(n) || (en ? t.includes(en) : false);
};
function placeSide(o, side){           // side: 'from' | 'to'
  if (o.kind === 'air'){ const r = routeOf(o); return !!r && apMatches(side === 'from' ? r.o : r.d, placeF.q); }
  if (o.kind === 'train') return placeTextMatch(side === 'from' ? o.from : o.to, placeF.q);
  return false;
}
function placeMatch(o, mode = placeF.mode){
  const bucket = Math.floor(Date.now()/5000), key = placeF.ver + mode;
  if (o._pm && o._pm[0] === key && o._pm[1] === bucket) return o._pm[2];
  const ok = mode === 'both' ? (placeSide(o,'from') || placeSide(o,'to')) : placeSide(o, mode);
  o._pm = [key, bucket, ok];
  return ok;
}
// stazioni di quel posto: "Bergamo" -> Bergamo, Bergamo Ospedale; prima il nome esatto e le principali
function findStations(q){
  const n = norm(q).replace(/['’]/g,' ').trim(); if (n.length < 3) return [];
  const rank = o => (norm(o.name) === n ? 0 : 2) + (o.sub === 'principali' ? 0 : 1);
  return stations.filter(o => { const s = norm(o.name).replace(/['’]/g,' '); return s === n || s.startsWith(n+' ') || s.startsWith(n+'-'); }).sort((a,b) => rank(a)-rank(b) || a.name.length-b.name.length);
}
function findPlace(q){
  // un aeroporto o una stazione che corrisponde: serve per sapere se è un luogo e dove volare
  for (const [icao, a] of Object.entries(routeAps)){
    const ap = {icao, iata:a[0], name:a[1], city:a[2], cc:a[3], lat:a[4], lon:a[5]};
    if (q.trim().length >= 3 && apMatches(ap, q) && norm(ccName(ap.cc)) !== norm(q)) return {lat:ap.lat, lon:ap.lon, label: ap.city || ap.name};
  }
  for (const o of objs.values()) if (o.kind === 'airport' && apMatches({iata:o.iata, icao:o.icao, name:o.name, city:o.city, cc:o.cc}, q))
    return {lat:o.lat, lon:o.lon, label:o.city || o.name};
  for (const o of objs.values()) if (o.kind === 'train' && (placeTextMatch(o.from, q) || placeTextMatch(o.to, q)))
    return {lat:null, lon:null, label:q};
  const st = findStations(q)[0]; if (st) return {lat:st.lat, lon:st.lon, label:st.name};
  for (const a of Object.values(routeAps)) if (norm(ccName(a[3])) === norm(q)) return {lat:null, lon:null, label:ccName(a[3])};
  return null;
}
const geocode = async name => { const j = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=it&name='+encodeURIComponent(name), {signal: AbortSignal.timeout?.(8000)})).json();
  if (!j.results?.[0]) throw new Error('luogo sconosciuto'); return j.results[0]; };
function setPlace(q){
  const p = q ? findPlace(q) : null;
  placeF.q = p ? q.trim() : ''; placeF.ver++;
  placeF.label = q ? q.trim().replace(/^./, c => c.toUpperCase()) : '';
  if (p && p.lat != null) flyTo(p.lat, p.lon, 1.7);
  else if (p) geocode(q).then(g => { if (placeF.q === q.trim()) flyTo(g.latitude, g.longitude, 1.7); }).catch(() => {});
  if (placeF.q) openPage('place'); else if (page === 'place') openPage(isPhone() ? null : 'now');
  if (pageBack === 'place' && !placeF.q) pageBack = null;
  rebuild();
  if (placeF.q) pollLayer('train').then(() => { renderPlace(); rebuild(); });
  return !!p;
}
function renderPlace(){
  const box = $('placeBox'); if (!placeF.q || page !== 'place') return;
  const rows = {from:[], to:[]};
  for (const o of objs.values()){
    if ((o.kind !== 'air' && o.kind !== 'train') || o.lat == null) continue;
    if (o.cl == null){ o.cl = o.lat; o.co = o.lon; }
    for (const side of ['from','to']) if (placeMatch(o, side)) rows[side].push(o);
  }
  const info = o => {
    if (o.kind === 'air'){ const r = routeOf(o), t = flightTimes(o, r);
      return {route: r ? `${r.o.iata||r.o.icao} → ${r.d.iata||r.d.icao}` : '', dep: t.dep, arr: t.arr, state: t.state};
    }
    return {route: `${o.from||'?'} → ${o.to||'?'}`, dep: o.depT, arr: o.arrT};
  };
  const list = rows[placeF.mode === 'to' ? 'to' : 'from'].map(o => ({o, ...info(o)}));
  if (placeF.mode === 'to') list.sort((a,b) => (a.arr ?? 9e15) - (b.arr ?? 9e15));
  else list.sort((a,b) => (b.dep ?? 0) - (a.dep ?? 0));
  const nA = l => l.filter(o=>o.kind==='air').length, nT = l => l.filter(o=>o.kind==='train').length;
  const cnt = l => `${nA(l)} ✈ · ${nT(l)} 🚆`;
  const sts = findStations(placeF.q).slice(0, 4);
  box.innerHTML = `${sts.length ? `<div class="plst">${sts.map(s => `<button class="tg" data-st="${esc(s.key)}" type="button">🚉 ${esc(s.name)}</button>`).join('')}</div>` : ''}<div class="pltabs">
      <button class="tg ${placeF.mode!=='to'?'on':''}" data-m="from" type="button">Partiti da qui <em>${cnt(rows.from)}</em></button>
      <button class="tg ${placeF.mode==='to'?'on':''}" data-m="to" type="button">Diretti qui <em>${cnt(rows.to)}</em></button>
    </div>
    ${list.length ? `<div class="aflist">${list.slice(0,60).map(x => `<div class="afitem" data-key="${esc(x.o.key)}">
      <b>${x.o.kind==='air' ? '✈' : '🚆'} ${esc(x.o.kind==='air' ? (x.o.cs || x.o.id.toUpperCase()) : (x.o.name||'').split(' →')[0])}</b>
      <span class="rt">${esc(x.route)}</span>
      <span class="r">${x.state && x.state!=='in volo' ? esc(x.state) : (x.dep ? 'part. '+hm(x.dep) : '')}${x.arr ? ' · arr. '+hm(x.arr) : ''}</span></div>`).join('')}</div>`
      : `<p class="afhint">In questo momento nessun aereo o treno ${placeF.mode==='to' ? 'diretto qui' : 'partito da qui'} è in viaggio.</p>`}
    <p class="afhint">Sul globo restano solo questi mezzi. Aerei: tratta nota per circa 3 voli su 4, orari stimati. Treni: Italia, USA/Canada e Norvegia.</p>`;
  box.querySelectorAll('[data-st]').forEach(b => b.onclick = () => { const s = objs.get(b.dataset.st); if (s){ select(s); flyTo(s.lat, s.lon, 1.05); } });
  box.querySelectorAll('.pltabs .tg').forEach(b => b.onclick = () => { placeF.mode = b.dataset.m; placeF.ver++; renderPlace(); rebuild(); });
  box.querySelectorAll('.afitem').forEach(r => r.onclick = () => { const o = objs.get(r.dataset.key);
    if (o){ select(o); flyTo(o.cl ?? o.lat, o.co ?? o.lon, o.kind==='air' ? 1.45 : 1.22); } });
}
setInterval(renderPlace, 4000);

function dsRouteInfo(p){
  const r = routeOf(p); if (!r) return null;
  const conv = a => ({latitude:a.lat, longitude:a.lon, iata_code:a.iata, icao_code:a.icao, municipality:a.city, country_name:ccName(a.cc), name:a.name});
  return {origin: conv(r.o), destination: conv(r.d), fromDataset: true};
}

// ------------------------------------------------------------------ disegno
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
function radiusOf(o){
  if (o.kind === 'sat') return 1 + (o.altKm||400)/6371;
  if (o.kind === 'air' || o.kind === 'balloon') return 1 + ((o.alt||0)/EARTH_R)*ALT_EXAG;
  if (o.kind === 'lightning') return 1.0045;
  return KINDS[o.kind].event ? 1.0042 : 1.0012;
}
function currentPos(o){
  if (o.kind === 'sat') return [o.cl, o.co];
  let dt = nowSrc() - (o.t||nowSrc());
  dt = Math.max(0, Math.min(dt, MAX_DR[o.kind]||60));
  if ((o.kind==='air' && o.ground) || !o.spd || o.hdg == null || dt < 0.5) return [o.lat, o.lon];
  return dest(o.lat, o.lon, o.hdg, o.spd*dt);
}
function isShown(o){
  const f = filt[o.kind];
  if (o === selected) return true;
  // ricerca per luogo: mostra aerei e treni di quel luogo anche se il loro strato è spento
  if (placeF.q && KINDS[o.kind].vehicle) return (o.kind === 'air' || o.kind === 'train') && placeMatch(o);
  if (o.sub === 'altre' && o.kind === 'station' && !stationsNear) return false;
  if (!(f.on && f.subs[o.sub] !== false && !(o.kind==='sat' && (o.bad || o.cl==null)))) return false;
  return !(o.kind === 'air' && airFilterOn() && !matchFlight(o));
}
const counts = {};
let stationsNear = false;   // le stazioni minori sono tremila: solo da vicino
function rebuild(){
  stationsNear = camera.position.length() < 1.065;
  const ts = nowSrc();
  let i = 0; drawList = [];
  for (const k in KINDS){ counts[k] = {all:0, subs:{}}; }
  let liveAir = 0;
  const rp = replay.active ? replayFrame() : null;
  for (const [key,o] of objs){
    if (o.kind === 'air' && ts - (o.t||0) > 1800 && o !== selected){ objs.delete(key); continue; }
    if (o.lat == null && o.kind !== 'sat') continue;
    const c = counts[o.kind]; c.all++; c.subs[o.sub] = (c.subs[o.sub]||0)+1;
    if (o.kind==='air' && o.live && Date.now()-o.live < 60000) liveAir++;
    if (rp && KINDS[o.kind].vehicle && o.kind !== 'sat') continue;
    if (!isShown(o) || i >= CAP) continue;
    const [la, lo] = currentPos(o);
    o.cl = la; o.co = lo;
    const r = radiusOf(o);
    xyzR(la, lo, r, tmpA);
    pos[i*3]=tmpA.x; pos[i*3+1]=tmpA.y; pos[i*3+2]=tmpA.z;
    const [la2, lo2] = dest(la, lo, o.hdg ?? 0, 20000);
    xyzR(la2, lo2, r, tmpB).sub(tmpA).normalize();
    dir[i*3]=tmpB.x; dir[i*3+1]=tmpB.y; dir[i*3+2]=tmpB.z;
    let cc = (o.kind==='air' && opt.altColor) ? altColor(o.alt||0, o.ground) : (SUBCOL[o.kind][o.sub] || [1,1,1]);
    let a = 1;
    if (o.kind === 'lightning'){
      const age = Date.now()/1000 - o.t;
      a = Math.max(.18, 1 - age/900);
      cc = age < 20 ? [1,1,1] : age < 120 ? [1,.95,.45] : [1,.62,.2];
    }
    if (o.fav && o !== selected) cc = cc.map(v=>Math.min(1, v*.6+.4));
    col[i*3]=cc[0]; col[i*3+1]=cc[1]; col[i*3+2]=cc[2];
    sel[i] = o === selected ? 1 : 0; alp[i] = a;
    shp[i] = KINDS[o.kind].shape; scl[i] = KINDS[o.kind].scale * (o.size || 1) * (o.fav ? 1.25 : 1);
    if (o.kind === 'lightning' && Date.now()/1000 - o.t < 20) scl[i] *= 1.8;
    drawList.push(o); i++;
  }
  if (rp) for (const [o, la, lo, hdg, r] of rp){
    if (i >= CAP || !isShown(o)) continue;
    o.cl = la; o.co = lo;
    xyzR(la, lo, r, tmpA);
    pos[i*3]=tmpA.x; pos[i*3+1]=tmpA.y; pos[i*3+2]=tmpA.z;
    const [la2, lo2] = dest(la, lo, hdg ?? 0, 20000);
    xyzR(la2, lo2, r, tmpB).sub(tmpA).normalize();
    dir[i*3]=tmpB.x; dir[i*3+1]=tmpB.y; dir[i*3+2]=tmpB.z;
    const cc = SUBCOL[o.kind][o.sub] || [1,1,1];
    col[i*3]=cc[0]; col[i*3+1]=cc[1]; col[i*3+2]=cc[2];
    sel[i] = o === selected ? 1 : 0; alp[i] = 1;
    shp[i] = KINDS[o.kind].shape; scl[i] = KINDS[o.kind].scale;
    drawList.push(o); i++;
  }
  const si = drawList.indexOf(selected);
  if (si >= 0 && si !== i-1){
    const j = i-1;
    for (const arr of [pos,dir,col]) for (let k=0;k<3;k++){ const t=arr[si*3+k]; arr[si*3+k]=arr[j*3+k]; arr[j*3+k]=t; }
    for (const arr of [sel,shp,scl,alp]){ const t=arr[si]; arr[si]=arr[j]; arr[j]=t; }
    [drawList[si], drawList[j]] = [drawList[j], drawList[si]];
  }
  pgeo.setDrawRange(0, i);
  for (const k of ['position','aDir','aColor','aSel','aShape','aScale','aAlpha']) pgeo.attributes[k].needsUpdate = true;
  let tot = 0; for (const k in counts) if (KINDS[k].vehicle) tot += counts[k].all;
  $('sTotal').textContent = tot ? fmt(tot) : '…';
  counts.air.live = liveAir;
  updateLayerCounts(); dirty = true;
  if (performance.now() - lastVis > 900) updateSelectedVisuals();
}

// ------------------------------------------------------------------ pannello livelli
function buildLayers(){
  const el = $('layers'); el.innerHTML = '';
  let grp = null;
  for (const k in KINDS){
    const K = KINDS[k], f = filt[k];
    if (K.group !== grp){ grp = K.group; const h = document.createElement('div'); h.className = 'lgroup'; h.textContent = grp; el.appendChild(h); }
    const box = document.createElement('div'); box.className = 'layer' + (f.on?'':' off'); box.dataset.k = k;
    const main = Object.values(K.subs)[0][1];
    box.innerHTML = `<div class="lrow"><span class="lic" style="background:${main}22;color:${main}">${K.icon}</span>
      <span class="lname">${K.name}<small id="n-${k}">${K.note}</small></span><span class="lcount" id="c-${k}">—</span><span class="sw"></span><button class="more" type="button" aria-label="Dettagli">⌄</button></div>
      <div class="lmore"><div class="subs">${Object.entries(K.subs).map(([s,[label,color]])=>
        `<button class="chip ${f.subs[s]?'':'off'}" data-s="${s}"><i style="background:${color}"></i>${label} <em id="c-${k}-${s}"></em></button>`).join('')}</div>
      ${k==='ship' ? `<div class="note" id="aisnote"></div>` : ''}${k==='air' ? airFilterHtml() : ''}</div>`;
    box.querySelector('.more').onclick = e => { e.stopPropagation(); box.classList.toggle('open'); };
    box.querySelector('.lrow').onclick = () => {
      f.on = !f.on; box.classList.toggle('off', !f.on); saveFilt();
      if (f.on){ if (k==='sat') ensureSats(); else if (EVENT_POLL[k]) EVENT_POLL[k](); else if (k!=='air' && k!=='wx') pollLayer(k); }
      if (!f.on && selected?.kind === k) select(null);
      if (k==='wx' || k==='tornado' || k==='cyclone') applyOverlays();
      syncQuick(); rebuild();
    };
    box.querySelectorAll('.subs .chip').forEach(ch => ch.onclick = () => {
      const s = ch.dataset.s; f.subs[s] = !f.subs[s]; ch.classList.toggle('off', !f.subs[s]); saveFilt();
      if (k==='sat' && f.subs[s]) { loadSats(s); }
      if (k==='wx' || k==='tornado' || k==='cyclone') applyOverlays();
      rebuild();
    });
    el.appendChild(box);
  }
}
function updateLayerCounts(){
  for (const k in KINDS){
    const c = counts[k]; if (!c) continue;
    $('c-'+k).textContent = KINDS[k].overlay ? '' : fmt(c.all);
    for (const s in KINDS[k].subs){ const e = $(`c-${k}-${s}`); if (e) e.textContent = c.subs[s] ? fmt(c.subs[s]) : ''; }
  }
  if (counts.air) $('n-air').textContent = `Tutto il mondo · ${fmt(counts.air.live)} live adesso`;
}
buildLayers(); wireAirFilter();

// stato delle fonti
let status = null;
async function pollStatus(){
  try{ status = await api('/api/status'); }catch(e){ return; }
$('aisnote').innerHTML = 'Avvicinati a un mare o a un porto: compaiono tutte le navi della zona, in tutto il mondo. Dati Open Waters AIS e AISHub.';
}
every(15000, pollStatus);

// ------------------------------------------------------------------ visibilità, picking, etichette
const proj = new THREE.Vector3(), rayD = new THREE.Vector3();
function hiddenByEarth(v){
  const c = camera.position;
  rayD.copy(v).sub(c); const len = rayD.length(); rayD.divideScalar(len);
  const b = c.dot(rayD), disc = b*b - (c.lengthSq()-1);
  if (disc < 0) return false;
  const t = -b - Math.sqrt(disc);
  return t > 0 && t < len - 1e-5;
}
function screenOf(o){
  xyzR(o.cl, o.co, radiusOf(o), proj);
  if (hiddenByEarth(proj)) return null;
  proj.project(camera);
  if (proj.z > 1) return null;
  return [(proj.x+1)/2*innerWidth, (1-proj.y)/2*innerHeight];
}
function pick(x, y, maxD=16){
  let best=null, bd=maxD*maxD;
  for (const o of drawList){
    const s = screenOf(o); if (!s) continue;
    let d=(s[0]-x)**2+(s[1]-y)**2;
    if (o.kind==='airport' || o.kind==='lightning' || o.kind==='station') d *= 3;   // a parità di distanza vince il mezzo
    if (d<bd){ bd=d; best=o; }
  }
  return best;
}
function labelOf(o){
  if (o.kind==='air') return esc(o.cs||o.reg||o.id.toUpperCase()) + (o.type ? ` <em>${esc(o.type)}</em>` : '');
  if (o.kind==='quake') return `M${fmt(o.mag,1)} <em>${esc((o.place||'').replace(/^.* of /,''))}</em>`;
  if (o.kind==='airport') return esc(o.iata);
  if (o.kind==='launch'){ const s = o.net - Date.now()/1000; return `🚀 ${esc((o.mission||o.name).slice(0,28))} <em>${s>0 ? 'T− '+dur(s) : 'decollato'}</em>`; }
  if (o.kind==='balloon') return `${esc(o.name)} <em>${fmt((o.alt||0)/1000,1)} km</em>`;
  if (o.kind==='cyclone') return `🌀 ${esc(o.name)}`;
  return esc(o.name || o.id);
}
const LBL_N = 70, lblPool = [];
for (let i=0;i<LBL_N;i++){ const d=document.createElement('div'); d.className='lbl'; $('labels').appendChild(d); lblPool.push(d); }
function updateLabels(){
  const dist = camera.position.length(), cx=innerWidth/2, cy=innerHeight/2;
  let visible = 0; const cand = [];
  for (const o of drawList){
    const s = screenOf(o); if (!s) continue;
    if (s[0]<0||s[1]<0||s[0]>innerWidth||s[1]>innerHeight) continue;
    visible++;
    if (o.kind === 'lightning') continue;
    const vip = (o.kind==='sat' && o.sub==='stations') || o.kind==='cyclone' || (o.kind==='launch' && o.sub==='imminenti') || (o.kind==='quake' && o.mag >= 5.5) || o.fav;
    if (o.kind==='airport' && dist > 1.4 && !vip) continue;
    if (o.kind==='station' && dist > (o.sub==='principali' ? 1.25 : 1.06)) continue;
    if (opt.labels && (dist < 1.75 || vip)) cand.push([(s[0]-cx)**2+(s[1]-cy)**2 - (vip?1e9:0), o, s]);
  }
  $('sView').textContent = fmt(visible);
  cand.sort((a,b)=>a[0]-b[0]);
  const placed = []; let n=0;
  for (const [,o,s] of cand){
    if (n>=LBL_N) break;
    if (placed.some(q=>Math.abs(q[0]-s[0])<70 && Math.abs(q[1]-s[1])<14)) continue;
    placed.push(s);
    const el = lblPool[n++];
    el.style.display='block'; el.style.left=s[0]+'px'; el.style.top=s[1]+'px';
    el.innerHTML = labelOf(o);
  }
  for (;n<LBL_N;n++) lblPool[n].style.display='none';
}

const tip = $('tip');
let downAt=null, activePtr=0, multi=false;
renderer.domElement.addEventListener('pointerdown', e=>{
  activePtr++; if (activePtr > 1) multi = true;
  if (activePtr === 1){ multi = false; downAt=[e.clientX,e.clientY,performance.now()]; }
});
const ptrEnd = () => { activePtr = Math.max(0, activePtr-1); };
renderer.domElement.addEventListener('pointercancel', ptrEnd);
renderer.domElement.addEventListener('pointerup', e=>{
  ptrEnd();
  const touch = e.pointerType === 'touch';
  if (!downAt || multi || Math.hypot(e.clientX-downAt[0], e.clientY-downAt[1]) > (touch?12:5) || performance.now()-downAt[2] > 600) return;
  const o = pick(e.clientX, e.clientY, touch?30:16);
  if (o || !touch || !selected) select(o);
});
function tipText(o){
  const K = KINDS[o.kind], sub = K.subs[o.sub]?.[0] || '';
  if (o.kind==='air') return `${K.icon} <b>${esc(o.cs||o.id.toUpperCase())}</b> ${o.type?'· '+esc(o.type):''} · ${fmt((o.alt||0)*3.28084)} ft · ${fmt((o.spd||0)*1.94384)} kt`;
  if (o.kind==='ship') return `${K.icon} <b>${esc(o.name||'MMSI '+o.id)}</b> · ${sub} · ${fmt((o.spd||0)*1.94384,1)} nodi`;
  if (o.kind==='sat') return `${K.icon} <b>${esc(o.name)}</b> · ${fmt(o.altKm)} km · ${fmt(o.vel,2)} km/s`;
  if (o.kind==='balloon') return `${K.icon} <b>${esc(o.name)}</b> · ${fmt(o.alt)} m · ${sub}`;
  if (o.kind==='quake') return `${K.icon} <b>M${fmt(o.mag,1)}</b> · ${esc(o.place||'')} · ${ago(o.t)}`;
  if (o.kind==='lightning') return `${K.icon} <b>Fulmine</b> · ${ago(o.t)}`;
  if (o.kind==='airport') return `${K.icon} <b>${esc(o.iata)}</b> · ${esc(o.name)}`;
  if (o.kind==='launch'){ const s = o.net - Date.now()/1000; return `${K.icon} <b>${esc(o.name)}</b> · ${s>0?'T− '+dur(s):'decollato'}`; }
  if (K.event) return `${K.icon} <b>${esc(o.name||'')}</b> · ${sub}`;
  return `${K.icon} <b>${esc(o.name||o.id)}</b> · ${sub} · ${fmt((o.spd||0)*3.6)} km/h`;
}
let hoverT=0;
renderer.domElement.addEventListener('pointermove', e=>{
  if (e.pointerType === 'touch') return;
  const now=performance.now(); if (now-hoverT<60) return; hoverT=now;
  const o = pick(e.clientX, e.clientY);
  if (o){
    renderer.domElement.style.cursor='pointer';
    if (opt.labels){ tip.style.display='block'; tip.style.left=(e.clientX+14)+'px'; tip.style.top=(e.clientY+12)+'px'; tip.innerHTML = tipText(o); }
    else tip.style.display='none';
  } else { tip.style.display='none'; renderer.domElement.style.cursor=''; }
});

// ------------------------------------------------------------------ selezione, rotte, scie
const detail = $('detail');
const routeGroup = new THREE.Group(); scene.add(routeGroup);
let routeInfo = null, extra = null, follow = false, liveTimer = null, routeFor = null, orbitPts = null;

function gcPoints(a, b, alt, n=96){
  const va = xyz(a[0],a[1]).normalize(), vb = xyz(b[0],b[1]).normalize();
  const ang = va.angleTo(vb), out=[];
  if (ang < 1e-6) return [va, vb];
  for (let i=0;i<=n;i++){
    const t=i/n, s=Math.sin(ang);
    const v = va.clone().multiplyScalar(Math.sin((1-t)*ang)/s).add(vb.clone().multiplyScalar(Math.sin(t*ang)/s));
    out.push(v.multiplyScalar(1 + (typeof alt==='function' ? alt(t) : alt)/EARTH_R*ALT_EXAG));
  }
  return out;
}
function fatLine(pts, color, width, dashed=false, opacity=1){
  const g = new LineGeometry(); g.setPositions(pts.flatMap(v=>[v.x,v.y,v.z]));
  const m = new LineMaterial({color, linewidth:width, dashed, dashSize:.008, gapSize:.006, transparent:true, opacity});
  m.resolution.set(innerWidth, innerHeight);
  const l = new Line2(g, m); l.computeLineDistances(); return l;
}
function clearRoute(){ while(routeGroup.children.length){ const c=routeGroup.children.pop(); c.geometry?.dispose(); c.material?.dispose(); } }
function apMarker(lat, lon, color){
  const p = xyz(lat,lon,800);
  const m = new THREE.Mesh(new THREE.SphereGeometry(.004,12,12), new THREE.MeshBasicMaterial({color}));
  m.position.copy(p); routeGroup.add(m);
  const ring = new THREE.Mesh(new THREE.RingGeometry(.007,.0095,32), new THREE.MeshBasicMaterial({color, side:THREE.DoubleSide, transparent:true, opacity:.8}));
  ring.position.copy(p); ring.lookAt(p.clone().multiplyScalar(2)); routeGroup.add(ring);
}
function updateSelectedVisuals(){
  lastVis = performance.now();
  clearRoute();
  pmat.uniforms.uDim.value = selected ? 1 : 0;
  if (!selected) return;
  const p = selected;
  if (p.kind === 'air'){
    const here=[p.cl,p.co], alt=p.alt||0, o = routeInfo?.origin, d = routeInfo?.destination;
    if (o){ apMarker(o.latitude, o.longitude, 0x9fb4d8);
      routeGroup.add(fatLine(gcPoints([o.latitude,o.longitude], here, t=>alt*Math.sin(t*Math.PI/2)), 0xffcc33, 2.5, false, .95)); }
    if (d){ apMarker(d.latitude, d.longitude, 0xffcc33);
      routeGroup.add(fatLine(gcPoints(here, [d.latitude,d.longitude], t=>alt*Math.cos(t*Math.PI/2)), 0xffffff, 2, true, .85)); }
  }
  if (p.kind === 'sat' && orbitPts && orbitPts.length > 1){
    routeGroup.add(fatLine(orbitPts, 0xc58cff, 1.6, true, .8));
  }
  if (p.kind !== 'sat' && trail.length > 1){
    const r = radiusOf(p);
    const hasAlt = p.kind==='air' || p.kind==='balloon';
    const pts = trail.map(t => hasAlt ? xyz(t[0],t[1],t[2]) : xyzR(t[0],t[1],r)).concat([xyzR(p.cl,p.co,r)]);
    routeGroup.add(fatLine(pts, 0x3ddc84, 3));
  }
  renderDetail();
}
function computeOrbit(o){
  const per = 2*Math.PI / o.satrec.no; // minuti
  const pts = [], now = Date.now();
  for (let i=0;i<=240;i++){
    const s = satState(o, new Date(now + i/240*per*60000)); if (!s) continue;
    pts.push(xyzR(s.lat, s.lon, 1 + s.altKm/6371));
  }
  orbitPts = pts;
}

let fromStation = null;   // la stazione dal cui tabellone si è aperto un treno
let pageBack = null;   // su telefono la scheda prende il posto del pannello; chiudendola il pannello torna
function openPageSilent(){ page = null; $('sheet').hidden = true; document.body.classList.remove('sheet-open'); document.querySelectorAll('#nav button').forEach(b => b.classList.remove('on')); }
async function select(p){
  lastVis = 0;
  selected = p; routeInfo = null; extra = null; trail = []; follow = false; routeFor = null; orbitPts = null;
  clearInterval(liveTimer); fromStation = null;
  document.body.classList.toggle('detail-open', !!p);
  if (!p){ detail.classList.remove('show'); updateViewOffset(); clearRoute(); pmat.uniforms.uDim.value = 0; rebuild(); return; }
  detail.classList.add('show'); updateViewOffset();
  if (isPhone() && page){ pageBack = page; openPageSilent(); }
  if (p.lat != null) trail.push([p.lat, p.lon, p.alt||0]);
  rebuild();
  const key = p.key;
  if (p.kind === 'air'){
    api('/api/aircraft/'+p.id).then(j=>{ if (selected?.key===key){ extra=j; renderDetail(); }}).catch(()=>{});
    loadRoute(p);
    const tick = async ()=>{
      try{
        const j = await api('/api/live/'+p.id);
        if (selected?.key !== key) return;
        ingestAdsb(j);
        if (!routeInfo && selected.cs) loadRoute(selected);
        rebuild();
      }catch(e){}
    };
    tick(); liveTimer = setInterval(tick, 5000);
  } else if (KINDS[p.kind].event){
    if (p.kind === 'airport'){ const t = () => { if (selected?.key===key) pollRegion(p.lat, p.lon); }; t(); liveTimer = setInterval(t, 6000); }
    if (p.kind === 'station') liveTimer = openBoard(p);
    if (p.kind === 'event' && p.track?.length > 1) trail = p.track.map(([a,o])=>[a,o,0]);
    rebuild();
  } else if (p.kind === 'sat'){
    computeOrbit(p);
    liveTimer = setInterval(()=>{ if (selected?.key===key) computeOrbit(p); }, 30000);
  } else {
    const tick = async ()=>{
      try{
        const r = await api('/api/obj/'+encodeURIComponent(p.id));
        if (selected?.key !== key || r.error) return;
        extra = r;
        if (r.t && r.t !== p.t){ touchTrail(p, r.lat, r.lon, 0); Object.assign(p, {lat:r.lat, lon:r.lon, spd:r.spd, hdg:r.hdg, t:r.t, name:r.name||p.name}); }
        rebuild();
      }catch(e){}
    };
    tick(); liveTimer = setInterval(tick, p.kind==='ship' ? 5000 : 8000);
    if (p.kind === 'balloon') api('/api/sonde/'+encodeURIComponent(p.id.replace(/^sonde/,'')), {timeout:45000}).then(tr=>{
      if (selected?.key === key && tr.length > 1){ trail = tr; rebuild(); } }).catch(()=>{});
  }
}
function loadRoute(p){
  if (!p.cs || routeFor === p.cs+p.id) return;
  routeFor = p.cs+p.id;
  const key = p.key;
  api('/api/route/'+encodeURIComponent(p.cs)).then(j=>{
    if (selected?.key!==key) return;
    routeInfo = j?.response?.flightroute || dsRouteInfo(selected);
    updateSelectedVisuals();
  }).catch(()=>{});
}
function flyTo(lat, lon, dist){
  const from = camera.position.clone(), d0 = from.length();
  const to = xyz(lat, lon).normalize(), d1 = dist ?? Math.min(d0, 1.9);
  const fromN = from.clone().normalize(), t0 = performance.now(), dur = 1400;
  controls.autoRotate = false;
  (function step(){
    const t = Math.min(1,(performance.now()-t0)/dur), e = t<.5?2*t*t:1-(-2*t+2)**2/2;
    camera.position.copy(fromN.clone().lerp(to, e).normalize().multiplyScalar(d0+(d1-d0)*e));
    if (t<1) requestAnimationFrame(step); else controls.autoRotate = opt.rotate;
  })();
}

// ------------------------------------------------------------------ schede di dettaglio
const AIR_CAT = {A1:'Leggero',A2:'Piccolo',A3:'Medio',A4:'Medio-grande (B757)',A5:'Pesante',A6:'Alte prestazioni',A7:'Elicottero',
  B1:'Aliante',B2:'Pallone/dirigibile',B4:'Ultraleggero',B6:'Drone',C1:'Veicolo di superficie',
  2:'Senza info',3:'Leggero',4:'Piccolo',5:'Medio',6:'Medio-grande',7:'Pesante',8:'Alte prestazioni',9:'Elicottero',10:'Aliante',14:'Drone'};
function shipTypeName(t){
  t = +t; if (!t) return null;
  const m = {30:'Peschereccio',31:'Rimorchio',32:'Rimorchio (grande)',33:'Dragaggio',34:'Supporto immersioni',35:'Militare',
    36:'Barca a vela',37:'Imbarcazione da diporto',50:'Pilotina',51:'Soccorso (SAR)',52:'Rimorchiatore',53:'Appoggio portuale',
    54:'Antinquinamento',55:"Forze dell'ordine",58:'Trasporto medico'};
  if (m[t]) return m[t];
  if (t>=20&&t<30) return 'Ala portante (WIG)'; if (t>=40&&t<50) return 'Unità veloce (HSC)';
  if (t>=60&&t<70) return 'Passeggeri'; if (t>=70&&t<80) return 'Cargo'; if (t>=80&&t<90) return 'Petroliera / cisterna';
  return 'Altro';
}
const NAV = {0:'In navigazione a motore',1:"All'ancora",2:'Non governabile',3:'Manovrabilità limitata',4:'Condizionata dal pescaggio',
  5:'Ormeggiata',6:'Incagliata',7:'In pesca',8:'In navigazione a vela',14:'AIS-SART attivo',15:'Non definito'};
const MID = {201:'Albania',205:'Belgio',209:'Cipro',210:'Cipro',212:'Cipro',211:'Germania',218:'Germania',215:'Malta',229:'Malta',248:'Malta',249:'Malta',256:'Malta',
  219:'Danimarca',220:'Danimarca',224:'Spagna',225:'Spagna',226:'Francia',227:'Francia',228:'Francia',230:'Finlandia',231:'Isole Fær Øer',
  232:'Regno Unito',233:'Regno Unito',234:'Regno Unito',235:'Regno Unito',236:'Gibilterra',237:'Grecia',239:'Grecia',240:'Grecia',241:'Grecia',238:'Croazia',
  244:'Paesi Bassi',245:'Paesi Bassi',246:'Paesi Bassi',247:'Italia',250:'Irlanda',251:'Islanda',255:'Portogallo (Madeira)',257:'Norvegia',258:'Norvegia',259:'Norvegia',
  261:'Polonia',263:'Portogallo',265:'Svezia',266:'Svezia',271:'Turchia',273:'Russia',275:'Lettonia',276:'Estonia',277:'Lituania',
  303:'USA (Alaska)',338:'USA',366:'USA',367:'USA',368:'USA',369:'USA',316:'Canada',304:'Antigua e Barbuda',305:'Antigua e Barbuda',
  308:'Bahamas',309:'Bahamas',311:'Bahamas',310:'Bermuda',312:'Belize',319:'Isole Cayman',341:'Saint Kitts e Nevis',345:'Messico',
  351:'Panama',352:'Panama',353:'Panama',354:'Panama',355:'Panama',356:'Panama',357:'Panama',370:'Panama',371:'Panama',372:'Panama',373:'Panama',
  375:'Saint Vincent',376:'Saint Vincent',377:'Saint Vincent',378:'Isole Vergini Brit.',403:'Arabia Saudita',412:'Cina',413:'Cina',414:'Cina',
  419:'India',422:'Iran',431:'Giappone',432:'Giappone',440:'Corea del Sud',441:'Corea del Sud',470:'Emirati Arabi',477:'Hong Kong',
  503:'Australia',511:'Palau',512:'Nuova Zelanda',518:'Isole Cook',525:'Indonesia',533:'Malesia',538:'Isole Marshall',548:'Filippine',
  563:'Singapore',564:'Singapore',565:'Singapore',566:'Singapore',574:'Vietnam',601:'Sudafrica',613:'Camerun',620:'Comore',622:'Egitto',
  636:'Liberia',637:'Liberia',657:'Nigeria',667:'Sierra Leone',677:'Tanzania',710:'Brasile',725:'Cile'};
const flagOf = mmsi => MID[String(mmsi).slice(0,3)] || null;
const OCC = {MANY_SEATS_AVAILABLE:'Molti posti liberi',FEW_SEATS_AVAILABLE:'Pochi posti liberi',STANDING_ROOM_ONLY:'Solo posti in piedi',
  CRUSHED_STANDING_ROOM_ONLY:'Molto affollato',FULL:'Pieno',NOT_ACCEPTING_PASSENGERS:'Non accetta passeggeri'};
const STATUS = {STOPPED_AT:'Fermo in stazione',INCOMING_AT:'In arrivo alla fermata',IN_TRANSIT_TO:'In viaggio'};

function liveBadge(o){
  const age = Math.max(0, Math.round(nowSrc()-(o.t||0)));
  if (o.kind==='sat') return `<span class="badge">● posizione calcolata ora (SGP4)</span>`;
  if (o.sub === 'italia') return `<span class="badge est">◐ posizione stimata da orari e ritardo reali</span>`;
  if (replay.active) return `<span class="badge est">⏪ replay</span>`;
  const live = o.kind==='air' ? (o.live && Date.now()-o.live < 60000) : age < 180;
  const ageTxt = age < 120 ? `${age}s fa` : `${Math.round(age/60)} min fa`;
  return live ? `<span class="badge">● live · ultimo dato ${ageTxt}</span>` : `<span class="badge est">◐ posizione stimata · dato di ${ageTxt}</span>`;
}
function delayBadge(min){
  if (min == null) return '';
  if (min <= 1) return `<span class="badge">In orario</span>`;
  return `<span class="badge ${min>=5?'bad':'est'}">Ritardo ${min} min</span>`;
}
function header(o, title, subtitle, extraBadges=''){
  const K = KINDS[o.kind], color = KINDS[o.kind].subs[o.sub]?.[1] || '#fff';
  return `<div class="dh"><div class="kindtag" style="color:${color}">${K.icon} ${esc(o.kind === 'station' ? 'Stazione' : K.subs[o.sub]?.[0] || K.name)}</div>
    <div class="cs">${esc(title)}</div><div class="airline">${esc(subtitle||'')}</div>
    <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">${K.event ? '' : liveBadge(o)}${extraBadges}</div>
    ${K.vehicle ? `<button class="star ${isFav(o)?'on':''}" id="xStar" title="Preferito: avvisami quando arriva">★</button>` : ''}
    <button class="close" id="xClose" aria-label="Chiudi">✕</button></div>`;
}
const cell = (label, val, sub) => `<div><span>${label}</span><b>${val==null||val===''?'—':val}</b>${sub?`<span>${sub}</span>`:''}</div>`;
function buttons(o, links=''){
  return `<div class="btnrow"><button class="tg" id="bCenter">Centra</button>
    ${o.kind === 'station' ? '' : `<button class="tg ${follow?'on':''}" id="bFollow">${follow?'Seguendo…':'Segui'}</button>`}${o.kind !== 'lightning' ? '<button class="tg" id="bShare">Condividi</button>' : ''}${links}</div>`;
}
function stopsList(stops){
  if (!stops?.length) return '';
  const nextI = stops.findIndex(s=>s.st!=='Departed' && s.st!=='Station');
  return `<div class="sec"><h3>Fermate <span style="text-transform:none;letter-spacing:0">(orari nel tuo fuso)</span></h3><ul class="stops">${stops.map((s,i)=>{
    const late = s.eta && s.sch && (new Date(s.eta)-new Date(s.sch)) > 120000;
    return `<li class="${i<nextI||nextI<0?'done':''} ${i===nextI?'next':''}"><i></i><span>${esc(s.n)}</span>
      <time class="${late?'late':''}">${hhmm(s.eta||s.sch)}${late?` <s style="color:var(--muted)">${hhmm(s.sch)}</s>`:''}</time></li>`;}).join('')}</ul></div>`;
}

function renderAir(p){
  const hx = extra?.hexdb || {}, ad = extra?.adsbdb?.aircraft || {};
  const model = [ad.manufacturer || hx.Manufacturer, ad.type || hx.Type].filter(Boolean).join(' ') || p.desc || null;
  const reg = p.reg || ad.registration || hx.Registration;
  const owner = ad.registered_owner || hx.RegisteredOwners || p.op;
  const o = routeInfo?.origin, d = routeInfo?.destination;
  let prog = '';
  if (o && d){
    const flown = hav(o.latitude,o.longitude,p.cl,p.co), rem = hav(p.cl,p.co,d.latitude,d.longitude);
    const pct = Math.max(0,Math.min(100, flown/(flown+rem)*100));
    const eta = p.spd>30 && !p.ground ? new Date(Date.now()+rem/p.spd*1000) : null;
    const ft = flightTimes(p, {o:{lat:o.latitude, lon:o.longitude}, d:{lat:d.latitude, lon:d.longitude}});
    prog = `<div class="prog"><i style="width:${pct}%"></i></div><div class="progtxt"><span>${fmt(flown/1000)} km${ft.dep ? ' · partito ~'+hm(ft.dep) : ''}</span>
      <span>${fmt(rem/1000)} km · ${ft.arr ? 'arrivo ~'+hm(ft.arr) : '—'}</span></div><div class="progtxt" style="margin-top:-6px"><span>orari stimati da posizione e velocità</span></div>`;
  }
  const photo = ad.url_photo || ad.url_photo_thumbnail;
  return header(p, p.cs || reg || p.id.toUpperCase(), routeInfo?.airline?.name || owner || p.country,
      p.emergency ? `<span class="badge bad">EMERGENZA ${esc(p.emergency)}</span>` : '')
    + (photo ? `<img class="photo" src="${esc(photo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '')
    + (o||d ? `<div class="route"><div class="ap"><b>${esc(o?.iata_code||o?.icao_code||'—')}</b><span>${esc(o?.municipality||'')}</span><span>${esc(o?.country_name||'')}</span></div>
      <div class="plane-ic">✈</div><div class="ap r"><b>${esc(d?.iata_code||d?.icao_code||'—')}</b><span>${esc(d?.municipality||'')}</span><span>${esc(d?.country_name||'')}</span></div></div>${prog}`
      : `<div class="sec" style="border-top:0"><span class="sub">${p.cs?'Rotta non disponibile per questo volo.':'Nessun nominativo di volo trasmesso.'}</span></div>`)
    + `<div class="sec"><h3>Aereo</h3><div class="grid">${cell('Modello',esc(model))}${cell('Tipo ICAO',esc(p.type||ad.icao_type||hx.ICAOTypeCode))}
      ${cell('Immatricolazione',esc(reg))}${cell('Proprietario',esc(owner))}${cell('Codice ICAO 24-bit',esc(p.id.toUpperCase()))}
      ${cell('Paese registrazione',esc(ad.registered_owner_country_name||p.country))}${cell('Categoria',esc(AIR_CAT[p.cat]))}</div></div>
    <div class="sec"><h3>Dati di volo</h3><div class="grid">
      ${cell('Altitudine', p.ground?'A terra':fmt((p.alt||0)*3.28084)+' ft', p.ground?'':fmt(p.alt)+' m')}
      ${cell('Velocità al suolo', fmt((p.spd||0)*1.94384)+' kt', fmt((p.spd||0)*3.6)+' km/h')}
      ${cell('Rotta', fmt(p.hdg)+'° '+compass(p.hdg||0))}${cell('Velocità verticale', fmt((p.vr||0)*196.85)+' ft/min')}
      ${cell('Squawk', esc(p.squawk))}${cell('Posizione', p.cl?.toFixed(3)+', '+p.co?.toFixed(3))}</div></div>`
    + (routeInfo ? `<div class="sec"><h3>Aeroporti</h3><div class="sub"><b style="color:var(--text)">Da:</b> ${esc(o?.name||'—')}<br>
      <b style="color:var(--text)">A:</b> ${esc(d?.name||'—')}<br><span style="font-size:10.5px">Rotta pianificata da adsbdb.com</span></div></div>` : '')
    + buttons(p, `<a class="tg" href="https://globe.adsbexchange.com/?icao=${esc(p.id)}" target="_blank" rel="noopener">Apri su ADS-B Exchange</a>`);
}
function renderShip(p){
  const x = extra || {};
  const mmsi = x.mmsi || p.id, dims = x.dims || [];
  const len = dims[0]!=null && dims[1]!=null && (dims[0]+dims[1]) ? dims[0]+dims[1] : null;
  const wid = dims[2]!=null && dims[3]!=null && (dims[2]+dims[3]) ? dims[2]+dims[3] : null;
  const isFerryLine = String(p.id).startsWith('no') || String(p.id).startsWith('us-mbta');
  const typeTxt = shipTypeName(x.shipType) || (isFerryLine ? 'Traghetto di linea' : null);
  const links = /^\d{9}$/.test(String(mmsi)) ? `<a class="tg" href="https://www.marinetraffic.com/en/ais/details/ships/mmsi:${esc(mmsi)}" target="_blank" rel="noopener">MarineTraffic</a>
      <a class="tg" href="https://www.vesselfinder.com/vessels/details/${esc(mmsi)}" target="_blank" rel="noopener">VesselFinder</a>` : '';
  return header(p, p.name || 'MMSI '+mmsi, [typeTxt, /^\d{9}$/.test(String(mmsi)) ? flagOf(mmsi) : (x.operator || x.lineName)].filter(Boolean).join(' · '))
    + ((x.dest || x.to) ? `<div class="route"><div class="ap"><b class="sm">${esc(x.from||'In mare')}</b><span>${x.from?'partenza':'ora'}</span></div><div class="plane-ic">⛴</div>
       <div class="ap r"><b class="sm">${esc(x.dest||x.to)}</b><span>destinazione${x.eta?' · ETA '+esc(x.eta)+' UTC':''}</span></div></div>` : '')
    + `<div class="sec"><h3>Navigazione</h3><div class="grid">
      ${cell('Velocità', fmt((p.spd||0)*1.94384,1)+' nodi', fmt((p.spd||0)*3.6,1)+' km/h')}
      ${cell('Rotta sul fondo', p.hdg!=null ? fmt(p.hdg)+'° '+compass(p.hdg) : null)}
      ${cell('Prua', x.trueHdg!=null ? fmt(x.trueHdg)+'°' : null)}${cell('Stato', esc(NAV[x.navStat]))}
      ${cell('Posizione', p.cl?.toFixed(4)+', '+p.co?.toFixed(4))}${cell('Fonte', esc(x.src))}</div></div>
    <div class="sec"><h3>Nave</h3><div class="grid">
      ${cell('Tipo', esc(typeTxt))}${cell('Bandiera', esc(/^\d{9}$/.test(String(mmsi)) ? flagOf(mmsi) : null))}
      ${cell('MMSI', /^\d{9}$/.test(String(mmsi)) ? esc(mmsi) : null)}${cell('IMO', esc(x.imo))}
      ${cell('Nominativo radio', esc(x.callsign))}${cell('Dimensioni', len ? `${len} × ${wid||'?'} m` : null)}
      ${cell('Pescaggio', x.draught ? fmt(x.draught,1)+' m' : null)}${cell('Operatore / linea', esc([x.operator, x.line].filter(Boolean).join(' · ')))}</div></div>`
    + buttons(p, links);
}
function renderTrain(p){
  const x = extra || {};
  const title = x.type ? `${x.type}` : p.name;
  return header(p, title, [x.operator, x.route || x.lineName].filter(Boolean).join(' · '), delayBadge(x.delay))
    + ((x.from || x.to) ? `<div class="route"><div class="ap"><b class="sm">${esc(x.from||'—')}</b><span>partenza</span></div><div class="plane-ic">🚆</div>
       <div class="ap r"><b class="sm">${esc(x.to||'—')}</b><span>destinazione</span></div></div>` : '')
    + `<div class="sec"><h3>In viaggio</h3><div class="grid">
      ${cell('Velocità', fmt((p.spd||0)*3.6)+' km/h')}${cell('Direzione', p.hdg!=null ? fmt(p.hdg)+'° '+compass(p.hdg) : null)}
      ${cell('Prossima fermata', esc(x.next))}${cell('Arrivo previsto', x.nextEta ? hhmm(x.nextEta) : null)}
      ${cell('Stato', esc(STATUS[x.status] || x.state))}${cell('Fonte', esc(x.src))}
      ${x.last ? cell('Ultimo rilevamento', esc(x.last), x.lastAt ? hhmm(x.lastAt*1000) : '') : ''}</div></div>`
    + (fromStation ? `<div class="btnrow"><button class="tg" id="bBoard">← Tabellone di ${esc(fromStation.name)}</button></div>` : '')
    + stopsList(x.stops) + buttons(p, x.sub==='italia' || p.sub==='italia' ? `<a class="tg" href="http://www.viaggiatreno.it/infomobilita/index.jsp" target="_blank" rel="noopener">ViaggiaTreno</a>` : '');
}
function renderTransit(p){
  const x = extra || {};
  return header(p, `${x.line ? 'Linea '+x.line : p.name}`, [x.lineName, x.operator].filter(Boolean).join(' · '), delayBadge(x.delay))
    + ((x.to) ? `<div class="route"><div class="ap"><b class="sm">${esc(x.from||'In servizio')}</b><span>${x.from?'da':'ora'}</span></div><div class="plane-ic">${KINDS.transit.icon}</div>
       <div class="ap r"><b class="sm">${esc(x.to)}</b><span>direzione</span></div></div>` : '')
    + `<div class="sec"><h3>In servizio</h3><div class="grid">
      ${cell('Velocità', p.spd ? fmt(p.spd*3.6)+' km/h' : null)}${cell('Direzione', p.hdg!=null ? fmt(p.hdg)+'° '+compass(p.hdg) : null)}
      ${cell('Stato', esc(STATUS[x.status]))}${cell('Affollamento', esc(OCC[x.occupancy]))}
      ${cell('Mezzo n.', esc(x.vehicleLabel))}${cell('Fonte', esc(x.src))}</div></div>` + buttons(p);
}
function renderSat(p){
  const s = p.satrec, per = 2*Math.PI/s.no, incl = s.inclo*R2D;
  const ep = new Date(Date.UTC(2000+ (s.epochyr<57?s.epochyr:s.epochyr-100), 0) + (s.epochdays-1)*864e5);
  return header(p, p.name, `NORAD ${p.id}`)
    + `<div class="sec"><h3>Orbita adesso</h3><div class="grid">
      ${cell('Altitudine', fmt(p.altKm)+' km')}${cell('Velocità', fmt(p.vel,2)+' km/s', fmt(p.vel*3600)+' km/h')}
      ${cell('Periodo orbitale', fmt(per,1)+' min', fmt(1440/per,1)+' giri al giorno')}${cell('Inclinazione', fmt(incl,1)+'°')}
      ${cell('Posizione', p.cl?.toFixed(2)+', '+p.co?.toFixed(2))}${cell('Elementi orbitali del', ep.toLocaleDateString('it-IT')+' '+ep.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}))}</div>
      <div class="sub" style="margin-top:8px">La linea tratteggiata è il percorso dei prossimi ${fmt(per)} minuti sopra la Terra che gira.</div></div>`
    + passesHtml(p) + buttons(p, `<a class="tg" href="https://www.n2yo.com/satellite/?s=${esc(p.id)}" target="_blank" rel="noopener">N2YO</a>`);
}
const ago = t => { if (!t) return '—'; const s = Math.round(Date.now()/1000 - t); if (s < 0) return 'tra '+dur(-s);
  return s < 90 ? `${s} s fa` : s < 5400 ? `${Math.round(s/60)} min fa` : s < 172800 ? `${Math.round(s/3600)} ore fa` : `${Math.round(s/86400)} giorni fa`; };
const dur = s => { s = Math.max(0, Math.round(s)); const d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60), x = s%60;
  return (d ? d+' g ' : '') + String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(x).padStart(2,'0'); };
const dt = t => t ? new Date(t*1000).toLocaleString('it-IT',{weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}) : '—';
function renderBalloon(p){
  const x = extra || p;
  return header(p, p.name, [x.manufacturer, x.model].filter(Boolean).join(' · ') || 'Radiosonda meteorologica')
    + `<div class="sec"><h3>Volo</h3><div class="grid">
      ${cell('Altitudine', fmt(x.alt ?? p.alt)+' m', fmt((x.alt ?? p.alt)*3.28084)+' ft')}${cell('Velocità verticale', fmt(x.velV,1)+' m/s', (x.velV||0) >= 0 ? 'sale' : 'scende')}
      ${cell('Spostamento col vento', fmt((p.spd||0)*3.6)+' km/h')}${cell('Direzione', p.hdg!=null ? fmt(p.hdg)+'° '+compass(p.hdg) : null)}
      ${cell('Posizione', p.cl?.toFixed(4)+', '+p.co?.toFixed(4))}${cell('Satelliti GPS', esc(x.sats))}</div></div>
    <div class="sec"><h3>Misure in quota</h3><div class="grid">
      ${cell('Temperatura', x.temp!=null ? fmt(x.temp,1)+' °C' : null)}${cell('Umidità', x.humidity!=null ? fmt(x.humidity)+' %' : null)}
      ${cell('Pressione', x.pressure!=null ? fmt(x.pressure,1)+' hPa' : null)}${cell('Frequenza', x.freq ? fmt(x.freq,3)+' MHz' : null)}
      ${cell('Batteria', x.batt ? fmt(x.batt,1)+' V' : null)}${cell('Ricevuta da', esc(x.uploader))}</div>
      <div class="sub" style="margin-top:8px">Le sonde salgono a 30–35 km, il pallone scoppia e scendono col paracadute. La linea verde è la traiettoria.</div></div>`
    + buttons(p, `<a class="tg" href="https://sondehub.org/#!f=${esc(x.serial)}&q=${esc(x.serial)}" target="_blank" rel="noopener">SondeHub</a>`);
}
function renderQuake(p){
  return header(p, `Magnitudo ${fmt(p.mag,1)}`, p.place, p.tsunami ? '<span class="badge bad">Possibile tsunami</span>' : '')
    + `<div class="sec"><h3>Terremoto</h3><div class="grid">
      ${cell('Quando', dt(p.t), ago(p.t))}${cell('Profondità', fmt(p.depth,1)+' km', p.depth < 70 ? 'superficiale' : p.depth < 300 ? 'intermedio' : 'profondo')}
      ${cell('Epicentro', p.lat.toFixed(3)+', '+p.lon.toFixed(3))}${cell('Allerta PAGER', esc(p.alert||'nessuna'))}
      ${cell('Avvertito da', p.felt ? fmt(p.felt)+' persone' : null)}${cell('Tipo', esc(p.qtype==='earthquake'?'sisma':p.qtype))}</div></div>`
    + buttons(p, p.url ? `<a class="tg" href="${esc(p.url)}" target="_blank" rel="noopener">USGS</a>` : '');
}
function renderEvent(p){
  return header(p, p.name, `Aggiornato ${ago(p.t)}`)
    + `<div class="sec"><div class="grid">${cell('Tipo', esc(p.cat))}${cell('Ultimo rilevamento', dt(p.t))}
      ${cell('Dimensione', p.mag ? fmt(p.mag)+' '+esc(p.unit||'') : null)}${cell('Posizione', p.lat.toFixed(3)+', '+p.lon.toFixed(3))}</div></div>`
    + buttons(p, p.link ? `<a class="tg" href="${esc(p.link)}" target="_blank" rel="noopener">Fonte</a>` : '');
}
function renderCyclone(p){
  return header(p, p.name, esc(p.country||'In mare aperto'))
    + `<div class="sec"><div class="sub" style="color:var(--text)">${esc(String(p.desc||'').replace(/<[^>]*>/g,' '))}</div><div class="grid" style="margin-top:8px">
      ${cell('Intensità', esc(p.severity))}${cell('Ultimo aggiornamento', esc((p.to||'').replace('T',' ').slice(0,16))+' UTC')}
      ${cell('Inizio', esc((p.from||'').slice(0,10)))}${cell('Posizione', p.lat.toFixed(2)+', '+p.lon.toFixed(2))}</div>
      <div class="sub" style="margin-top:8px">Linea piena: percorso fatto · tratteggio bianco: previsione.</div></div>`
    + buttons(p, p.link ? `<a class="tg" href="${esc(p.link)}" target="_blank" rel="noopener">Rapporto GDACS</a>` : '');
}
function renderTornado(p){
  if (p.sub === 'segnalazioni') return header(p, p.name, `Segnalato alle ${esc(p.rtime||'')} (ora USA centrale)`)
    + `<div class="sec"><div class="grid">${cell('Scala Fujita', esc(p.f||'non stimata'))}${cell('Luogo', esc(p.loc)+' '+esc(p.state))}</div>
      <div class="sub" style="margin-top:8px">${esc(p.comments||'')}</div></div>` + buttons(p);
  return header(p, p.name, p.area, `<span class="badge bad">fino alle ${hhmm(p.until)}</span>`)
    + `<div class="sec"><div class="sub" style="color:var(--text)">${esc(p.headline||'')}</div><div class="grid" style="margin-top:8px">
      ${cell('Gravità', esc(p.sev))}${cell('Emessa', hhmm(p.t*1000))}</div>
      <div class="sub" style="margin-top:8px">Il contorno sulla mappa è l'area dell'allerta del National Weather Service.</div></div>` + buttons(p);
}
function renderLightning(p){
  return header(p, 'Fulmine', `${ago(p.t)} · ${new Date(p.t*1000).toLocaleTimeString('it-IT')}`)
    + `<div class="sec"><div class="grid">${cell('Posizione', p.lat.toFixed(3)+', '+p.lon.toFixed(3))}${cell('Rilevato da', 'Rete Blitzortung')}</div>
      <div class="sub" style="margin-top:8px">I fulmini compaiono bianchi appena cadono, poi diventano arancio e svaniscono in 15 minuti.</div></div>` + buttons(p);
}
function renderLaunch(p){
  const s = p.net - Date.now()/1000;
  return header(p, p.mission || p.name, [p.provider, p.rocket].filter(Boolean).join(' · '),
      `<span class="badge ${/Go|Success|Flight/.test(p.statusAbbrev||'')?'':'est'}">${esc(p.status||'')}</span>`)
    + (p.image ? `<img class="photo" src="${esc(p.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '')
    + `<div class="sec" style="text-align:center"><div class="sub">${s > 0 ? 'Decollo tra' : 'Decollato da'}</div><div class="count">${s > 0 ? 'T− ' : 'T+ '}${dur(Math.abs(s))}</div>
      <div class="sub">${dt(p.net)}</div></div>
    <div class="sec"><div class="grid">${cell('Razzo', esc(p.rocket))}${cell('Orbita', esc(p.orbit))}
      ${cell('Rampa', esc(p.pad))}${cell('Base', esc(p.location))}</div>
      ${p.missionDesc ? `<div class="sub" style="margin-top:8px">${esc(p.missionDesc)}</div>` : ''}</div>`
    + buttons(p, (p.vid||[]).slice(0,1).map(u=>`<a class="tg" href="${esc(u)}" target="_blank" rel="noopener">Diretta video</a>`).join(''));
}
const routeCache = {}; let routeBusy = 0;
function wantRoute(cs){
  if (!cs || cs in routeCache || routeBusy >= 3) return;
  routeCache[cs] = undefined; routeBusy++;
  api('/api/route/'+encodeURIComponent(cs)).then(j=>{ routeCache[cs] = j?.response?.flightroute || null; })
    .catch(()=>{ delete routeCache[cs]; }).finally(()=>routeBusy--);
}
function airportTraffic(p){
  const arr = [], dep = []; let ground = 0;
  for (const o of objs.values()){
    if (o.kind !== 'air' || o.cl == null) continue;
    const d = hav(p.lat, p.lon, o.cl, o.co); if (d > 260000) continue;
    if (o.ground){ if (d < 8000) ground++; continue; }
    const toAp = brg(o.cl, o.co, p.lat, p.lon), diff = Math.abs(((o.hdg - toAp) + 540) % 360 - 180);
    const r = o.cs ? routeCache[o.cs] : null;
    if (r){
      if (r.destination?.iata_code === p.iata) { arr.push([o, d]); continue; }
      if (r.origin?.iata_code === p.iata && d < 200000) { dep.push([o, d]); continue; }
      continue;
    }
    if (diff < 45 && (o.alt||0) < 7000 && (o.vr||0) < 2) arr.push([o, d]);
    else if (diff > 120 && (o.alt||0) < 8000 && d < 150000 && (o.vr||0) > -2) dep.push([o, d]);
  }
  arr.sort((a,b)=>a[1]-b[1]); dep.sort((a,b)=>a[1]-b[1]);
  for (const [o] of [...arr.slice(0,8), ...dep.slice(0,6)]) wantRoute(o.cs);
  return {arr: arr.slice(0,14), dep: dep.slice(0,10), ground};
}
function renderAirport(p){
  const t = airportTraffic(p);
  const row = ([o, d], isArr) => { const r = routeCache[o.cs];
    const other = isArr ? r?.origin : r?.destination;
    const eta = isArr && o.spd > 30 ? new Date(Date.now() + d/o.spd*1000) : null;
    return `<tr data-key="${esc(o.key)}"><td><b>${esc(o.cs||o.id.toUpperCase())}</b> ${r ? '✓' : ''}</td>
      <td>${esc(other ? (isArr?'da ':'per ')+(other.iata_code||other.icao_code) : (o.type||''))}</td>
      <td class="r">${fmt(d/1000)} km</td><td class="r">${fmt((o.alt||0)*3.28084)} ft</td>
      <td class="r">${eta ? '~'+eta.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}) : ''}</td></tr>`; };
  return header(p, `${p.iata} · ${p.city||''}`, p.name)
    + `<div class="sec"><h3>🛬 In arrivo · ${t.arr.length}</h3>${t.arr.length ? `<table class="tbl">${t.arr.map(x=>row(x,true)).join('')}</table>` : '<div class="sub">Nessun aereo in avvicinamento rilevato adesso.</div>'}</div>
    <div class="sec"><h3>🛫 In partenza · ${t.dep.length}</h3>${t.dep.length ? `<table class="tbl">${t.dep.map(x=>row(x,false)).join('')}</table>` : '<div class="sub">Nessun decollo recente rilevato.</div>'}</div>
    <div class="sec"><div class="grid">${cell('A terra in aeroporto', fmt(t.ground))}${cell('Codici', esc(p.iata+' / '+p.icao))}</div>
      <div class="sub" style="margin-top:8px">Calcolato dagli aerei live entro 260 km: ✓ = rotta confermata da adsbdb, gli altri sono stimati da quota e direzione. Clicca una riga per seguirlo.</div></div>`
    + buttons(p, `<a class="tg" href="https://www.flightradar24.com/airport/${esc(p.iata.toLowerCase())}" target="_blank" rel="noopener">Tabellone completo</a>`);
}

// ------------------------------------------------------------------ tabellone delle stazioni italiane (ViaggiaTreno, dal server)
const board = {side:'partenze', id:null, data:{}, error:'', busy:false, tried:0};
const romeTime = t => new Date(t).toLocaleTimeString('it-IT', {hour:'2-digit', minute:'2-digit', timeZone:'Europe/Rome'});
function openBoard(p){
  if (board.id !== p.id) Object.assign(board, {id:p.id, side:'partenze', data:{}});
  board.error = ''; loadBoard();
  // di norma ogni 45 secondi, ogni 6 se il tabellone non è ancora arrivato (server che si sveglia)
  return setInterval(() => { if (!document.hidden && Date.now() - board.tried > (board.error ? 6000 : 45000)) loadBoard(); }, 2000);
}
async function loadBoard(){
  const {id, side} = board, key = id+side;
  if (board.busy === key) return;
  board.busy = key; board.tried = Date.now();
  let error = ''; const first = !board.data[side];
  try{ const j = await api(`/api/station/${id}/${side}`, {timeout:25000}); if (board.id === id) board.data[side] = j; }
  catch(e){ error = net.up === false ? 'sleep' : e.status === 404 ? 'old' : 'source'; }
  if (board.busy === key) board.busy = false;
  if (board.id !== id || board.side !== side) return;
  board.error = error; if (selected?.kind === 'station') renderDetail(first);
}
function renderStation(p){
  const dep = board.side === 'partenze', d = board.id === p.id ? board.data[board.side] : null;
  const fail = {sleep:'Sto svegliando il server: ci vuole circa un minuto, poi il tabellone compare da solo.', old:'Il tabellone non è ancora attivo sul server.',
    source:'ViaggiaTreno in questo momento non risponde. Riprovo da solo.'}[board.error];
  const row = r => { const late = r.late > 0 && r.alert !== 'sop';
    const note = r.alert === 'sop' ? '<em class="bad">Soppresso</em>' : [r.st === 'gone' ? (dep ? 'Partito' : 'Arrivato') : r.st === 'in' ? '<em class="ok">In stazione</em>' : '',
      late ? `<em class="${r.late >= 5 ? 'bad' : 'warnc'}">+${fmt(r.late)} min</em>` : r.late < 0 ? `<em class="ok">${fmt(r.late)} min</em>` : r.st === 'wait' || r.late == null ? '' : 'In orario',
      r.alert === 'var' ? '<em class="warnc">Variato</em>' : ''].filter(Boolean).join(' · ');
    return `<tr ${r.id ? `data-train="${esc(r.id)}"` : ''} class="${r.alert === 'sop' ? 'sop' : r.st === 'gone' ? 'gone' : ''}"><td class="bt">${romeTime(r.t)}</td>
      <td class="bd"><b>${esc(r.to || '—')}</b><small>${esc(r.n)}${note ? ' · '+note : ''}</small></td>
      <td class="bp ${r.moved ? 'moved' : r.sure ? 'sure' : ''}">${r.plat ? `<small>${r.moved ? 'cambio' : 'bin.'}</small>${esc(r.plat)}` : ''}</td></tr>`; };
  return header(p, p.name, '', d ? `<span class="badge ${Date.now()/1000 - d.at > 180 ? 'est' : ''}">Aggiornato alle ${romeTime(d.at*1000)}</span>` : '')
    + `<div class="sec"><div class="pltabs"><button class="tg ${dep?'on':''}" data-side="partenze" type="button">Partenze</button><button class="tg ${dep?'':'on'}" data-side="arrivi" type="button">Arrivi</button></div>
      ${fail && !(d && board.error === 'source') ? `<p class="warn">${fail}</p>` : ''}
      ${d ? (d.rows.length ? `<table class="tbl board">${d.rows.map(row).join('')}</table>` : `<p class="afhint">Nessun treno ${dep ? 'in partenza' : 'in arrivo'} nelle prossime ore.</p>`) : fail ? '' : '<p class="afhint">Leggo il tabellone…</p>'}
      <p class="afhint">Ora italiana. Tocca un treno per seguirlo sul globo. Binario in evidenza: confermato. Dati ViaggiaTreno: in stazione fai sempre fede agli annunci.</p></div>` + buttons(p);
}
async function openBoardTrain(p, id){
  const r = board.data[board.side]?.rows.find(x => x.id === id); if (!r) return;
  if (r.alert === 'sop') return toast(`<b>${esc(r.n)}</b> è soppresso.`, null, 5000);
  let j; try{ j = await api('/api/train/'+id, {timeout:25000}); }catch(e){}
  if (selected !== p) return;                          // nel frattempo hai aperto altro
  if (j?.state === 'run'){
    const x = j.rec, o = getObj('train', x.id);
    Object.assign(o, {sub:x.sub, lat:x.lat, lon:x.lon, spd:x.spd, hdg:x.hdg, t:x.t, name:x.name, from:x.from, to:x.to, depT:x.depT, arrT:x.arrT, delay:x.delay, seen:Date.now()});
    select(o); extra = x; fromStation = p; follow = true; flyTo(o.lat, o.lon, 1.15); return renderDetail(true);
  }
  toast(j?.state === 'wait' ? `<b>${esc(r.n)}</b> non è ancora partito${j.dep ? `: lascia ${esc(j.from || 'la prima stazione')} alle ${romeTime(j.dep)}` : ''}. Sul globo compare dopo la partenza.`
    : j?.state === 'done' ? `<b>${esc(r.n)}</b> ha già finito la corsa.` : `Non riesco a trovare <b>${esc(r.n)}</b> sulla mappa adesso.`, null, 7000);
}

const RENDER = {air:renderAir, ship:renderShip, train:renderTrain, transit:renderTransit, sat:renderSat, balloon:renderBalloon,
  quake:renderQuake, event:renderEvent, cyclone:renderCyclone, tornado:renderTornado, lightning:renderLightning, launch:renderLaunch, airport:renderAirport, station:renderStation};
let detailHtml = '', detailKey = null;
function renderDetail(force){
  const p = selected; if (!p) return;
  // mentre tocchi o scorri la scheda non la ridisegniamo, così nessun tocco va perso
  if (force !== true && detailKey === p.key && performance.now() - detailTouchAt < 2500) return;
  let html; try{ html = RENDER[p.kind](p); }catch(e){ console.warn('scheda', p.kind, e); return; }
  if (html === detailHtml && detailKey === p.key) return;
  const scroll = detailKey === p.key ? detail.scrollTop : 0;
  detail.innerHTML = detailHtml = html; detailKey = p.key;
  detail.scrollTop = scroll;
  $('xClose').onclick = ()=>{ const b = pageBack; pageBack = null; select(null); if (b && isPhone()) openPage(b); };
  const st = $('xStar'); if (st) st.onclick = () => toggleFav(p);
  const sm = $('bSetMe'); if (sm) sm.onclick = () => locateMe(() => renderDetail(true));
  detail.querySelectorAll('tr[data-key]').forEach(tr => tr.onclick = () => { const o = objs.get(tr.dataset.key); if (o){ select(o); flyTo(o.cl, o.co, 1.35); } });
  detail.querySelectorAll('[data-side]').forEach(b => b.onclick = () => { board.side = b.dataset.side; loadBoard(); renderDetail(true); });
  detail.querySelectorAll('tr[data-train]').forEach(tr => tr.onclick = () => openBoardTrain(p, tr.dataset.train));
  if ($('bBoard')) $('bBoard').onclick = () => { const s = fromStation; select(s); flyTo(s.lat, s.lon, 1.05); };
  if ($('bShare')) $('bShare').onclick = () => share(p);
  $('bCenter').onclick = ()=>flyTo(p.cl, p.co, p.kind==='sat' ? radiusOf(p)+1.2 : (p.kind==='air'?1.35:p.kind==='cyclone'?1.6:p.kind==='station'?1.05:1.22));
  if ($('bFollow')) $('bFollow').onclick = ()=>{ follow=!follow; if (follow) flyTo(p.cl,p.co, p.kind==='sat' ? radiusOf(p)+1.2 : Math.min(camera.position.length(), p.kind==='air'?1.5:1.22)); renderDetail(true); };
}

// ------------------------------------------------------------------ eventi: terremoti, incendi, cicloni, tornado, fulmini, lanci, aeroporti
const getJ = u => api(u, {timeout:45000});
function brg(a1,o1,a2,o2){
  const p1=a1*D2R, p2=a2*D2R, dl=(o2-o1)*D2R;
  return (Math.atan2(Math.sin(dl)*Math.cos(p2), Math.cos(p1)*Math.sin(p2)-Math.sin(p1)*Math.cos(p2)*Math.cos(dl))*R2D+360)%360;
}
function syncKind(kind, items, keep){
  const seen = new Set();
  for (const it of items){ const o = getObj(kind, it.id); Object.assign(o, {spd:0, hdg:null}, it); seen.add(o.key); }
  if (!keep) for (const [k,o] of objs) if (o.kind===kind && !seen.has(k) && o!==selected) objs.delete(k);
}
let stations = [];
const evData = { cyclones:[], tornado:{alerts:[], reports:[]} };
let lastStrike = 0;
const EVENT_POLL = {
  async quake(){
    if (!filt.quake.on) return;
    try{ const j = await getJ('/api/events/quakes');
      syncKind('quake', j.map(q=>({id:q.id, lat:q.lat, lon:q.lon, t:q.t, mag:q.mag, depth:q.depth, place:q.place, url:q.url,
        tsunami:q.tsunami, alert:q.alert, felt:q.felt, qtype:q.type, sub:q.mag>=5?'forti':q.mag>=3?'medi':'deboli',
        size:.5+Math.max(0,q.mag)*.34, name:`M${q.mag.toFixed(1)} · ${q.place||''}`})));
    }catch(e){}
  },
  async event(){
    if (!filt.event.on) return;
    try{ const j = await getJ('/api/events/eonet');
      const SUB = {incendio:'incendio', vulcano:'vulcano', tempesta:'tempesta', ghiaccio:'ghiaccio'};
      syncKind('event', j.map(e=>({id:e.id, lat:e.lat, lon:e.lon, t:e.t, name:e.title, cat:e.cat, sub:SUB[e.cat]||'altro',
        mag:e.mag, unit:e.unit, link:e.src, track:e.track})));
    }catch(e){}
  },
  async cyclone(){
    if (!filt.cyclone.on) return;
    try{ const j = await getJ('/api/events/cyclones'); evData.cyclones = j;
      const SUB = {Red:'rosso', Orange:'arancio', Green:'verde'};
      syncKind('cyclone', j.map(c=>({id:c.id, lat:c.lat, lon:c.lon, t:Date.parse(c.to)/1000||null, name:c.name, sub:SUB[c.alert]||'verde',
        desc:c.desc, severity:c.severity, from:c.from, to:c.to, country:c.country, link:c.url, track:c.track})));
      applyOverlays();
    }catch(e){}
  },
  async tornado(){
    if (!filt.tornado.on) return;
    try{ const j = await getJ('/api/events/tornado'); evData.tornado = j;
      const items = [];
      for (const a of j.alerts){
        const sub = /Tornado (Warning|Emergency)/.test(a.event) ? 'tornado' : /Tornado Watch/.test(a.event) ? 'watch' : 'temporale';
        const ring = a.polys[0]; if (!ring) continue;
        const lat = ring.reduce((s,p)=>s+p[1],0)/ring.length, lon = ring.reduce((s,p)=>s+p[0],0)/ring.length;
        items.push({id:a.id, lat, lon, t:Date.parse(a.sent)/1000, sub, name:a.event, area:a.area, headline:a.headline, until:a.until, sev:a.sev});
      }
      j.reports.forEach((r,i)=>items.push({id:'rep'+i+r.time+r.lat, lat:r.lat, lon:r.lon, sub:'segnalazioni', name:`Tornado ${r.loc||''} (${r.state||''})`,
        rtime:r.time, f:r.f, comments:r.comments, loc:r.loc, state:r.state}));
      syncKind('tornado', items); applyOverlays();
    }catch(e){}
  },
  async lightning(){
    if (!filt.lightning.on) return;
    try{ const j = await getJ('/api/lightning?since='+lastStrike);
      for (const [t,lat,lon] of j.s){ const o = getObj('lightning', t+'|'+lat+'|'+lon);
        Object.assign(o, {lat, lon, t, sub:'fulmini', spd:0, hdg:null, name:'Fulmine'}); lastStrike = Math.max(lastStrike, t); }
      const cut = Date.now()/1000 - 900;
      for (const [k,o] of objs) if (o.kind==='lightning' && o.t < cut && o!==selected) objs.delete(k);
    }catch(e){}
  },
  async launch(){
    if (!filt.launch.on) return;
    try{ const j = await getJ('/api/events/launches');
      syncKind('launch', j.map(l=>{ const t = Date.parse(l.net)/1000;
        return {id:l.id, lat:l.lat, lon:l.lon, t, net:t, name:l.name, sub: t - Date.now()/1000 < 172800 ? 'imminenti' : 'futuri',
          status:l.status, statusAbbrev:l.statusAbbrev, provider:l.provider, rocket:l.rocket, mission:l.mission, missionDesc:l.missionDesc,
          orbit:l.orbit, pad:l.pad, location:l.location, image:l.image, vid:l.vid, webcast:l.webcast};}));
    }catch(e){}
  },
  async airport(){
    if (!filt.airport.on || objs.has('airport:FCO')) return;
    try{ const j = await getJ('/api/events/airports');
      syncKind('airport', j.map(([iata,icao,name,lat,lon,city,cc,big])=>({id:iata, iata, icao, name, lat, lon, city, cc, sub:big?'grandi':'medi'})), true);
    }catch(e){}
  },
  async station(){                                   // sempre, anche a strato spento: serve alla ricerca
    if (stations.length) return;
    try{ const j = await stationList();
      syncKind('station', j.map(([id,name,lat,lon,big]) => ({id, name, lat, lon, sub:big?'principali':'altre', size:big?1:.75})), true);
      stations = [...objs.values()].filter(o => o.kind === 'station'); rebuild();
    }catch(e){}
  },
};
const EVENT_EVERY = {station:30, quake:120, event:1800, cyclone:900, tornado:120, lightning:4, launch:600, airport:0};
for (const k in EVENT_POLL) every((EVENT_EVERY[k] || 600)*1000, EVENT_POLL[k]);

// ------------------------------------------------------------------ strati meteo sopra il globo
const ovGroup = new THREE.Group(); scene.add(ovGroup);
const ovVert = `varying vec2 vUv; varying vec3 vN; void main(){ vUv=uv; vN=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;
function ovMesh(r, frag, extraUniforms={}){
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 128, 96), new THREE.ShaderMaterial({
    transparent:true, depthWrite:false,
    uniforms:Object.assign({map:{value:null}, sun:earthMat.uniforms.sun, useNight:earthMat.uniforms.useNight, op:{value:1}}, extraUniforms),
    vertexShader:ovVert, fragmentShader:frag }));
  m.renderOrder = 1; m.visible = false; ovGroup.add(m); return m;
}
const litFrag = (body) => `uniform sampler2D map; uniform vec3 sun; uniform float useNight; uniform float op; varying vec2 vUv; varying vec3 vN;
  void main(){ vec4 t=texture2D(map,vUv); float k=dot(normalize(vN),sun); float l=mix(1.,.22+.78*smoothstep(-.15,.2,k),useNight); ${body} }`;
const OV = {
  nuvole: ovMesh(1.0050, litFrag(`gl_FragColor=vec4(vec3(l), pow(t.a,.85)*op*.72);`)),
  precip: ovMesh(1.0038, litFrag(`gl_FragColor=vec4(t.rgb*(.55+.45*l), t.a*op*.85);`)),
  radar:  ovMesh(1.0034, litFrag(`gl_FragColor=vec4(t.rgb, t.a*op*.9);`)),
  temp:   ovMesh(1.0022, litFrag(`gl_FragColor=vec4(t.rgb*(.6+.4*l), op*.5);`)),
  vento:  ovMesh(1.0060, litFrag(`gl_FragColor=vec4(t.rgb, t.a*op);`)),
};
const ovLoaded = {};
function texFrom(src){ const t = src instanceof HTMLCanvasElement ? new THREE.CanvasTexture(src) : src; t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4; return t; }
function loadImg(url){ return new Promise((ok,ko)=>{ const im = new Image(); im.crossOrigin='anonymous'; im.onload=()=>ok(im); im.onerror=ko; im.src=url; }); }
async function loadTex(urls){ for (const u of urls) try{ return await new Promise((ok,ko)=>loader.load(u, ok, undefined, ko)); }catch(e){} throw new Error('immagine non disponibile'); }
async function loadAny(urls){ for (const u of urls) try{ return await loadImg(u); }catch(e){} throw new Error('immagine non disponibile'); }
async function loadClouds(){
  try{ const t = await loadTex(imgUrls('clouds', isPhone()?'m':''));
    OV.nuvole.material.uniforms.map.value?.dispose(); OV.nuvole.material.uniforms.map.value = texFrom(t); ovLoaded.nuvole = Date.now(); }catch(e){ ovLoaded.nuvole = 0; }
}
async function loadPrecip(){
  try{ const t = await loadTex(imgUrls('precip'));
    OV.precip.material.uniforms.map.value?.dispose(); OV.precip.material.uniforms.map.value = texFrom(t); ovLoaded.precip = Date.now(); }catch(e){ ovLoaded.precip = 0; }
}
let radarTime = null;
async function loadRadar(){
  try{
    const meta = await getJ('/api/wx/radar');
    const fr = meta.radar?.past?.at(-1); if (!fr) return;
    const h = fr.path.split('/').pop(), z = 3, n = 1<<z, T = 256;
    const merc = document.createElement('canvas'); merc.width = merc.height = n*T;
    const mc = merc.getContext('2d');
    const jobs = [];
    for (let x=0;x<n;x++) for (let y=0;y<n;y++)
      jobs.push(loadAny(imgUrls('radar', `${h}/${z}/${x}/${y}`)).then(im=>mc.drawImage(im, x*T, y*T)).catch(()=>{}));
    await Promise.all(jobs);
    const W = 2048, H = 1024, eq = document.createElement('canvas'); eq.width = W; eq.height = H;
    const ec = eq.getContext('2d'); ec.imageSmoothingEnabled = true;
    for (let y=0;y<H;y++){
      const lat = 90 - (y+.5)/H*180; if (Math.abs(lat) > 85) continue;
      const my = (1 - Math.log(Math.tan(Math.PI/4 + lat*D2R/2))/Math.PI)/2 * merc.height;
      ec.drawImage(merc, 0, my, merc.width, 1, 0, y, W, 1);
    }
    OV.radar.material.uniforms.map.value?.dispose(); OV.radar.material.uniforms.map.value = texFrom(eq);
    radarTime = fr.time; ovLoaded.radar = Date.now(); renderWxNote();
  }catch(e){ ovLoaded.radar = 0; }
}
// temperatura e vento dalla griglia Open-Meteo
let grid = null;
function gridAt(lat, lon, idx){
  const g = grid, st = g.step, la0 = g.lats[0], nLa = g.lats.length, nLo = g.lons.length;
  let fy = (Math.max(la0, Math.min(g.lats[nLa-1], lat)) - la0)/st, fx = ((lon+180)%360+360)%360/st;
  const y0 = Math.min(nLa-2, Math.floor(fy)), x0 = Math.floor(fx)%nLo, x1 = (x0+1)%nLo; fy -= y0; fx -= Math.floor(fx);
  const v = (yy,xx) => { const r = g.p[(y0+yy)*nLo + xx]; return r ? r[idx] : null; };
  const a=v(0,x0), b=v(0,x1), c=v(1,x0), d=v(1,x1);
  if ([a,b,c,d].some(q=>q==null)) return a ?? b ?? c ?? d ?? 0;
  return (a*(1-fx)+b*fx)*(1-fy) + (c*(1-fx)+d*fx)*fy;
}
const TCOL = [[-40,[145,0,255]],[-25,[60,60,255]],[-10,[40,150,255]],[0,[90,220,255]],[10,[120,235,140]],[20,[250,230,70]],[30,[255,140,40]],[40,[230,30,40]],[48,[140,0,30]]];
function tcol(t){ for (let i=1;i<TCOL.length;i++) if (t<=TCOL[i][0]){ const [a,ca]=TCOL[i-1],[b,cb]=TCOL[i], f=Math.max(0,(t-a)/(b-a)); return ca.map((c,k)=>c+(cb[k]-c)*f); } return TCOL.at(-1)[1]; }
async function loadGrid(){
  try{ grid = await getJ('/api/wx/grid'); }catch(e){ ovLoaded.temp = 0; return; }
  const W = 720, H = 360, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d'), im = cx.createImageData(W, H);
  for (let y=0;y<H;y++){ const lat = 90-(y+.5)/H*180;
    for (let x=0;x<W;x++){ const lon = -180+(x+.5)/W*360, c = tcol(gridAt(lat, lon, 2)), i = (y*W+x)*4;
      im.data[i]=c[0]; im.data[i+1]=c[1]; im.data[i+2]=c[2]; im.data[i+3]=255; } }
  cx.putImageData(im, 0, 0);
  OV.temp.material.uniforms.map.value?.dispose(); OV.temp.material.uniforms.map.value = texFrom(cv); ovLoaded.temp = Date.now();
  windInit();
}
const WW = isPhone() ? 1024 : 1440, WH = WW/2, windCv = document.createElement('canvas'); windCv.width = WW; windCv.height = WH;
const wctx = windCv.getContext('2d'); const windTex = texFrom(windCv); OV.vento.material.uniforms.map.value = windTex;
let parts = [];
function windInit(){ parts = Array.from({length: isPhone() ? 2200 : 4500}, ()=>newPart()); }
function newPart(){ return {lat: Math.asin(Math.random()*2-1)*R2D*.85, lon: Math.random()*360-180, age: Math.random()*80|0}; }
let windFrame = 0;
function windStep(){
  if (!OV.vento.visible || !grid || !parts.length) return;
  if (++windFrame % 2) return;
  wctx.globalCompositeOperation = 'destination-in'; wctx.fillStyle = 'rgba(0,0,0,.93)'; wctx.fillRect(0,0,WW,WH);
  wctx.globalCompositeOperation = 'source-over'; wctx.lineWidth = 1.3;
  for (const p of parts){
    const spd = gridAt(p.lat, p.lon, 3)||0, dir = gridAt(p.lat, p.lon, 4)||0;
    const u = -spd*Math.sin(dir*D2R), v = -spd*Math.cos(dir*D2R), k = .022;
    const x0 = (p.lon+180)/360*WW, y0 = (90-p.lat)/180*WH;
    p.lat += v*k; p.lon += u*k/Math.max(.2, Math.cos(p.lat*D2R)); if (p.lon>180) p.lon-=360; if (p.lon<-180) p.lon+=360;
    const x1 = (p.lon+180)/360*WW, y1 = (90-p.lat)/180*WH;
    if (Math.abs(x1-x0) < 20){
      const c = spd < 4 ? '160,230,255' : spd < 9 ? '170,255,200' : spd < 15 ? '255,240,140' : '255,150,120';
      wctx.strokeStyle = `rgba(${c},.85)`; wctx.beginPath(); wctx.moveTo(x0,y0); wctx.lineTo(x1,y1); wctx.stroke();
    }
    if (++p.age > 90 || Math.abs(p.lat) > 78) Object.assign(p, newPart(), {age:0});
  }
  windTex.needsUpdate = true;
}
// tornado (poligoni di allerta) e traiettorie dei cicloni
const alertGroup = new THREE.Group(); ovGroup.add(alertGroup);
const ALERT_COL = {tornado:0xff375f, watch:0xffd60a, temporale:0xff9f0a};
function drawAlerts(){
  while (alertGroup.children.length){ const c = alertGroup.children.pop(); c.geometry?.dispose(); c.material?.dispose(); }
  if (filt.tornado.on) for (const a of evData.tornado.alerts){
    const sub = /Tornado (Warning|Emergency)/.test(a.event) ? 'tornado' : /Tornado Watch/.test(a.event) ? 'watch' : 'temporale';
    if (!filt.tornado.subs[sub]) continue;
    for (const ring of a.polys){
      const pts = ring.map(([lo,la])=>xyzR(la, lo, 1.0045));
      if (pts.length > 1) alertGroup.add(fatLine(pts, ALERT_COL[sub], sub==='tornado'?2.4:1.6, sub==='watch', .9));
    }
  }
  if (filt.cyclone.on) for (const c of evData.cyclones){
    const SUB = {Red:'rosso', Orange:'arancio', Green:'verde'}, sub = SUB[c.alert]||'verde';
    if (!filt.cyclone.subs[sub] || c.track.length < 2) continue;
    const col = new THREE.Color(KINDS.cyclone.subs[sub][1]).getHex();
    const past = c.track.filter(t=>!t[2]), fc = c.track.filter(t=>t[2]);
    if (past.length > 1) alertGroup.add(fatLine(past.map(t=>xyzR(t[0],t[1],1.0045)), col, 2.4, false, .9));
    if (fc.length) alertGroup.add(fatLine([...(past.length?[past.at(-1)]:[]), ...fc].map(t=>xyzR(t[0],t[1],1.0045)), 0xffffff, 1.6, true, .8));
  }
}
function applyOverlays(){
  const w = filt.wx;
  for (const k in OV) OV[k].visible = w.on && !!w.subs[k];
  const need = (k, ttl, fn) => { if (OV[k].visible && (!ovLoaded[k] || Date.now()-ovLoaded[k] > ttl)) { ovLoaded[k] = Date.now(); fn(); } };
  need('nuvole', 3600e3, loadClouds); need('precip', 1800e3, loadPrecip); need('radar', 600e3, loadRadar);
  if ((OV.temp.visible || OV.vento.visible) && (!grid || Date.now()-(ovLoaded.temp||0) > 3600e3)){ ovLoaded.temp = Date.now(); loadGrid(); }
  if (!OV.vento.visible) wctx.clearRect(0,0,WW,WH);
  drawAlerts(); renderWxNote();
}
function renderWxNote(){
  const el = $('n-wx'); if (!el) return;
  const bits = [];
  if (OV.radar.visible && radarTime) bits.push('radar delle '+new Date(radarTime*1000).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'}));
  if (OV.temp.visible) bits.push('temperatura −40…+45 °C');
  if (OV.vento.visible) bits.push('vento: azzurro debole → rosso forte');
  el.textContent = bits.length ? bits.join(' · ') : KINDS.wx.note;
}
setInterval(applyOverlays, 60000); applyOverlays();

// ------------------------------------------------------------------ zoom e posizione
let zoomAnim = null;
function zoomTo(d1, dur=380){
  const d0 = camera.position.length(), t0 = performance.now();
  d1 = Math.max(controls.minDistance, Math.min(controls.maxDistance, d1));
  cancelAnimationFrame(zoomAnim);
  (function step(){
    const t = Math.min(1, (performance.now()-t0)/dur), e = 1-(1-t)**3;
    camera.position.setLength(d0 + (d1-d0)*e);
    if (t < 1) zoomAnim = requestAnimationFrame(step);
  })();
}
const zoomBy = f => zoomTo(1 + (camera.position.length()-1)*f);
$('zIn').onclick = () => zoomBy(.5);
$('zOut').onclick = () => zoomBy(2);
$('zHome').onclick = () => { const c = toLatLon(camera.position); flyTo(c.lat, c.lon, 3.2); };
let me = null; try{ me = JSON.parse(localStorage.getItem('globe-me')||'null'); }catch(e){}
const meGroup = new THREE.Group(); scene.add(meGroup);
function drawMe(){
  meGroup.clear(); if (!me) return;
  const p = xyz(me.lat, me.lon, 300);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(.0035, 12, 12), new THREE.MeshBasicMaterial({color:0x4da3ff})); dot.position.copy(p);
  const ring = new THREE.Mesh(new THREE.RingGeometry(.006,.0085,40), new THREE.MeshBasicMaterial({color:0x4da3ff, side:THREE.DoubleSide, transparent:true}));
  ring.position.copy(p); ring.lookAt(p.clone().multiplyScalar(2)); ring.userData.pulse = true;
  meGroup.add(dot, ring);
}
drawMe();
function locateMe(then){
  const done = (lat, lon, how) => { me = {lat, lon}; try{ localStorage.setItem('globe-me', JSON.stringify(me)); }catch(e){}
    drawMe(); toast(`📍 Posizione impostata (${how})`); then ? then() : flyTo(lat, lon, 1.25); if (selected) renderDetail(); };
  if (!navigator.geolocation){ const c = toLatLon(camera.position); return done(c.lat, c.lon, 'centro della vista'); }
  navigator.geolocation.getCurrentPosition(p => done(p.coords.latitude, p.coords.longitude, 'GPS del dispositivo'),
    () => { const c = toLatLon(camera.position); done(c.lat, c.lon, 'centro della vista: il browser non ha dato la posizione'); },
    {timeout:10000, maximumAge:600000});
}
$('zMe').onclick = $('bMe').onclick = () => me ? flyTo(me.lat, me.lon, 1.25) : locateMe();
$('bMe').ondblclick = () => locateMe();

// ------------------------------------------------------------------ avvisi
function toast(html, onclick, ms=7000){
  const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = html;
  t.onclick = () => { onclick?.(); t.remove(); };
  $('toasts').appendChild(t); setTimeout(()=>t.remove(), ms);
}
function notify(title, body, o){
  toast(`<b>${esc(title)}</b><br>${esc(body)}`, o ? () => { select(o); flyTo(o.cl ?? o.lat, o.co ?? o.lon, 1.35); } : null, 15000);
  try{ if (Notification?.permission === 'granted') new Notification(title, {body}); }catch(e){}
}

// ------------------------------------------------------------------ preferiti + notifiche di arrivo
let favs = []; try{ favs = JSON.parse(localStorage.getItem('globe-favs')||'[]'); }catch(e){}
const saveFavs = () => { try{ localStorage.setItem('globe-favs', JSON.stringify(favs)); }catch(e){} renderFavs(); };
const isFav = o => favs.some(f=>f.key===o.key);
function toggleFav(o){
  if (isFav(o)) favs = favs.filter(f=>f.key!==o.key);
  else {
    favs.push({key:o.key, kind:o.kind, id:o.id, name:o.cs || o.name || o.id});
    try{ if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); }catch(e){}
    toast(`★ <b>${esc(o.cs||o.name||o.id)}</b> aggiunto ai preferiti: ti avviso quando arriva.`);
  }
  saveFavs(); renderDetail(true);
}
function favStatus(f){
  const o = objs.get(f.key);
  if (!o || o.lat == null) return 'non visibile adesso';
  if (o.kind==='air') return o.ground ? 'a terra' : `${fmt((o.alt||0)*3.28084)} ft · ${fmt((o.spd||0)*1.94384)} kt`;
  if (o.kind==='ship') return `${fmt((o.spd||0)*1.94384,1)} nodi`;
  if (o.kind==='balloon') return `${fmt(o.alt)} m · ${KINDS.balloon.subs[o.sub]?.[0]||''}`;
  if (o.kind==='sat') return `${fmt(o.altKm)} km`;
  return `${fmt((o.spd||0)*3.6)} km/h`;
}
function renderFavs(){
  const el = $('favs');
  for (const o of objs.values()) o.fav = false;
  for (const f of favs){ const o = objs.get(f.key); if (o) o.fav = true; }
  if (page !== 'fav') return;
  if (!favs.length){ el.innerHTML = '<p class="afhint">Tocca un aereo, un treno o una nave e poi la stella ★: lo ritrovi qui e ti avviso quando arriva.</p>'; return; }
  el.innerHTML = `<div class="favlist">${favs.map((f,i)=>
    `<div class="fav" data-i="${i}"><b style="color:${Object.values(KINDS[f.kind].subs)[0][1]}">${KINDS[f.kind].icon}</b>
      <span>${esc(f.name)} <small>${esc(favStatus(f))}</small></span><button data-x="${i}" title="Rimuovi">✕</button></div>`).join('')}</div>`;
  el.querySelectorAll('.fav').forEach(d => d.onclick = async e => {
    const f = favs[+d.dataset.i];
    if (e.target.dataset.x != null){ favs.splice(+e.target.dataset.x, 1); saveFavs(); return; }
    let o = objs.get(f.key);
    if (!o && f.kind==='air'){ try{ ingestAdsb(await getJ('/api/live/'+f.id)); }catch(e){} o = objs.get(f.key); }
    if (!o || o.lat == null) return toast(`${esc(f.name)} non è visibile adesso (fuori copertura o fermo).`);
    select(o); flyTo(o.cl ?? o.lat, o.co ?? o.lon, o.kind==='sat' ? radiusOf(o)+1.2 : 1.35);
  });
}
const favState = {};
async function watchFavs(){
  for (const f of favs){
    if (f.kind === 'air'){
      const o = objs.get(f.key);
      if (!o || !o.live || Date.now()-o.live > 30000){ try{ ingestAdsb(await getJ('/api/live/'+f.id)); }catch(e){} }
    }
    const o = objs.get(f.key), st = favState[f.key] || {}, now = Date.now();
    const cur = { present: !!(o && o.lat != null), seen: o && o.lat != null ? now : st.seen,
      ground: o?.ground, moving: (o?.spd||0) > .6, sub: o?.sub, emergency: o?.sub === 'emergenza' };
    const name = f.name;
    if (st.init){
      if (f.kind==='air' && st.ground === false && cur.ground === true) notify(`✈ ${name} è atterrato`, 'Toccato terra adesso.', o);
      if (f.kind==='air' && cur.emergency && !st.emergency) notify(`⚠ ${name} in emergenza`, `Squawk ${o.squawk||''} ${o.emergency||''}`, o);
      if (f.kind==='ship' && st.moving && !cur.moving && cur.present){ cur.stopCount = (st.stopCount||0)+1; if (cur.stopCount === 3) notify(`⛴ ${name} si è fermata`, 'Probabilmente arrivata in porto o all\'ancora.', o); }
      else cur.stopCount = cur.moving ? 0 : st.stopCount;
      if (f.kind==='balloon' && st.sub==='salita' && cur.sub==='discesa') notify(`🎈 ${name} è scoppiato`, `Ora scende col paracadute da ${fmt(o.alt)} m.`, o);
      if (f.kind==='balloon' && st.sub!=='atterrati' && cur.sub==='atterrati') notify(`🎈 ${name} è atterrato`, 'Ultima posizione ricevuta.', o);
      if ((f.kind==='train' || f.kind==='transit') && st.present && !cur.present && now - (st.seen||now) > 60000) notify(`${KINDS[f.kind].icon} ${name} ha terminato la corsa`, 'Non è più in servizio.', null);
      if (f.kind==='air' && st.present && !cur.present && st.lowAlt) notify(`✈ ${name} è atterrato`, 'Segnale perso a bassa quota, vicino all\'aeroporto.', null);
    }
    if (cur.present){ cur.lowAlt = f.kind==='air' && (o.alt||0) < 900; } else { cur.present = st.present && now-(st.seen||0) < 60000; cur.lowAlt = st.lowAlt; }
    cur.init = true; favState[f.key] = cur;
  }
  renderFavs();
}
renderFavs(); setInterval(watchFavs, 10000);

// ------------------------------------------------------------------ replay dell'ultima ora (registrato nel browser)
function recordSnap(){
  const list = [], data = [];
  for (const o of objs.values()){
    if (!KINDS[o.kind].vehicle || o.kind === 'sat' || o.cl == null) continue;
    list.push(o); data.push(o.cl, o.co, o.hdg ?? 0, o.kind==='air' || o.kind==='balloon' ? (o.alt||0) : 0);
  }
  replay.snaps.push({t: Date.now()/1000, list, data: new Float32Array(data)});
  const cut = Date.now()/1000 - 3600;
  while (replay.snaps.length && replay.snaps[0].t < cut) replay.snaps.shift();
}
setTimeout(recordSnap, 15000); setInterval(() => { if (!document.hidden) recordSnap(); }, isPhone() ? 60000 : 30000);
function snapIdx(s){ if (!s.idx){ s.idx = new Map(); s.list.forEach((o,i)=>s.idx.set(o.key, i)); } return s.idx; }
function replayFrame(){
  const S = replay.snaps; if (S.length < 2) return [];
  const nowR = performance.now(), dt = replay.last ? (nowR - replay.last)/1000 : 0; replay.last = nowR;
  if (replay.playing) replay.t = Math.min(S.at(-1).t, replay.t + dt*replay.speed);
  if (replay.t >= S.at(-1).t) replay.playing = false;
  let i = 0; while (i < S.length-2 && S[i+1].t <= replay.t) i++;
  const a = S[i], b = S[i+1], f = Math.max(0, Math.min(1, (replay.t - a.t)/(b.t - a.t)));
  const bi = snapIdx(b), out = [];
  for (let k=0;k<a.list.length;k++){
    const o = a.list[k], d = a.data;
    let la = d[k*4], lo = d[k*4+1], hd = d[k*4+2], al = d[k*4+3];
    const j = bi.get(o.key);
    if (j != null){ const e = b.data; let lo2 = e[j*4+1]; if (lo2 - lo > 180) lo2 -= 360; if (lo - lo2 > 180) lo2 += 360;
      la += (e[j*4]-la)*f; lo += (lo2-lo)*f; al += (e[j*4+3]-al)*f; hd = e[j*4+2]; if (lo > 180) lo -= 360; if (lo < -180) lo += 360; }
    const r = (o.kind==='air' || o.kind==='balloon') ? 1 + al/EARTH_R*ALT_EXAG : 1.0012;
    out.push([o, la, lo, hd, r]);
  }
  const t0 = S[0].t, t1 = S.at(-1).t;
  $('rSlider').value = Math.round((replay.t - t0)/(t1 - t0 || 1)*1000);
  $('rTime').textContent = new Date(replay.t*1000).toLocaleTimeString('it-IT');
  $('rPlay').textContent = replay.playing ? '❚❚' : '▶';
  return out;
}
$('bReplay').onclick = () => {
  if (replay.snaps.length < 3) return toast('⏪ Sto registrando il traffico da quando hai aperto la pagina: il replay sarà disponibile tra un minuto (tiene fino all\'ultima ora).');
  replay.active = true; replay.t = replay.snaps[0].t; replay.playing = true; replay.last = 0;
  $('replay').classList.add('show'); $('bReplay').classList.add('on'); document.body.classList.add('replay-on'); openPage(null);
  toast(`⏪ Replay dalle ${new Date(replay.t*1000).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'})}: ${replay.snaps.length} istantanee registrate.`);
};
$('rPlay').onclick = () => { if (replay.t >= replay.snaps.at(-1).t) replay.t = replay.snaps[0].t; replay.playing = !replay.playing; replay.last = 0; };
$('rSlider').oninput = e => { const S = replay.snaps; replay.t = S[0].t + (S.at(-1).t - S[0].t)*e.target.value/1000; replay.playing = false; };
$('rSpeed').onchange = e => replay.speed = +e.target.value;
$('rLive').onclick = () => { replay.active = false; document.body.classList.remove('replay-on'); $('replay').classList.remove('show'); $('bReplay').classList.remove('on'); propagateSats(); rebuild(); };

// ------------------------------------------------------------------ passaggi dei satelliti sopra di te
const passCache = {};
function sunVec(date){
  const doy = (date - Date.UTC(date.getUTCFullYear(),0,0))/864e5, decl = -23.44*Math.cos(2*Math.PI/365*(doy+10));
  const hrs = date.getUTCHours()+date.getUTCMinutes()/60+date.getUTCSeconds()/3600, lon = -(hrs-12)*15;
  return [Math.cos(decl*D2R)*Math.cos(lon*D2R), Math.cos(decl*D2R)*Math.sin(lon*D2R), Math.sin(decl*D2R)]; // ECEF
}
function computePasses(o){
  const key = o.key + (me ? me.lat.toFixed(2)+me.lon.toFixed(2) : '');
  if (passCache[key] && Date.now() - passCache[key].at < 600000) return passCache[key].list;
  const obs = {latitude: me.lat*D2R, longitude: me.lon*D2R, height: 0.05};
  const ou = [Math.cos(obs.latitude)*Math.cos(obs.longitude), Math.cos(obs.latitude)*Math.sin(obs.longitude), Math.sin(obs.latitude)];
  const list = []; let cur = null; const t0 = Date.now(), step = 20000;
  for (let t = t0; t < t0 + 3*86400e3; t += step){
    const date = new Date(t), pv = satellite.propagate(o.satrec, date);
    if (!pv.position || typeof pv.position === 'boolean') continue;
    const ecf = satellite.eciToEcf(pv.position, satellite.gstime(date));
    const la = satellite.ecfToLookAngles(obs, ecf), el = la.elevation*R2D, az = la.azimuth*R2D;
    if (el > 10){
      const s = sunVec(date), pr = ecf.x*s[0]+ecf.y*s[1]+ecf.z*s[2];
      const perp = Math.hypot(ecf.x-pr*s[0], ecf.y-pr*s[1], ecf.z-pr*s[2]);
      const lit = pr > 0 || perp > 6371, sunEl = Math.asin(ou[0]*s[0]+ou[1]*s[1]+ou[2]*s[2])*R2D;
      const vis = lit && sunEl < -6;
      if (!cur) cur = {start:t, azStart:az, maxEl:el, vis:false};
      cur.end = t; cur.azEnd = az; if (el > cur.maxEl) cur.maxEl = el; cur.vis = cur.vis || vis;
    } else if (cur){ list.push(cur); cur = null; if (list.length >= 8) break; }
  }
  passCache[key] = {at: Date.now(), list};
  return list;
}
function passesHtml(o){
  if (!me) return `<div class="sec"><h3>Passaggi sopra di te</h3><div class="sub">Imposta la tua posizione per sapere quando passa sopra la tua testa.</div>
    <div class="btnrow" style="padding:8px 0 0"><button class="tg" id="bSetMe">📍 Usa la mia posizione</button></div></div>`;
  const L = computePasses(o);
  const day = t => new Date(t).toLocaleDateString('it-IT',{weekday:'short', day:'numeric'});
  const tm = t => new Date(t).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit'});
  return `<div class="sec"><h3>Passaggi sopra di te · prossimi 3 giorni</h3>${L.length ? `<table class="tbl">${L.map(p=>`<tr>
    <td>${day(p.start)} <b>${tm(p.start)}</b></td><td>${compass(p.azStart)} → ${compass(p.azEnd)}</td>
    <td class="r">max ${fmt(p.maxEl)}°</td><td class="r">${p.vis?'<span class="badge">👁 visibile</span>':'<span style="color:var(--muted)">non visibile</span>'}</td></tr>`).join('')}</table>
    <div class="sub" style="margin-top:6px">“Visibile” = il satellite è illuminato dal Sole mentre da te è buio: lo vedi a occhio nudo come una stella che si muove.</div>`
    : '<div class="sub">Nessun passaggio sopra 10° nei prossimi 3 giorni.</div>'}</div>`;
}

// ------------------------------------------------------------------ ricerca e opzioni
$('q').addEventListener('keydown', e=>{
  if (e.key!=='Enter') return;
  const raw = e.target.value.trim();
  if (!raw){ setPlace(''); return; }
  // prima i luoghi: "Bergamo", "Roma", "JFK", "Italia" -> aerei e treni partiti da lì
  if (!/^[A-Z]{2,3}\d/i.test(raw) && setPlace(raw)){ e.target.blur(); return; }
  const q = raw.toUpperCase();
  const qn = q.replace(/[\s-]+/g,'');
  let best=null, partial=null;
  for (const o of objs.values()){
    if (!isShown(o)) continue;
    if (o.kind === 'lightning') continue;
    const keys = [o.name, o.cs, o.reg, o.id, o.iata, o.city].filter(Boolean).map(s=>String(s).toUpperCase());
    if (keys.some(k=>k===q || k.replace(/[\s-]+/g,'')===qn)){ best=o; break; }
    if (!partial && keys.some(k=>k.includes(q))) partial=o;
  }
  best = best || partial;
  if (best){
    select(best);
    flyTo(best.cl ?? best.lat, best.co ?? best.lon, best.kind==='sat' ? radiusOf(best)+1.2 : best.kind==='air' ? 1.45 : 1.22);
    e.target.blur();
  } else {   // nessun mezzo con quel nome: forse è un posto qualunque del mondo
    const box = e.target;
    geocode(raw).then(g => {
      box.blur(); flyTo(g.latitude, g.longitude, 1.2); toast(`📍 ${esc(g.name)}${g.country ? ', '+esc(g.country) : ''}`, null, 3500);
    }).catch(() => { toast(`Non trovo “${esc(raw)}”. Prova con una città, un volo (es. RYR366N) o un treno.`); });
  }
});
document.querySelectorAll('.tg[data-k]').forEach(b=>{ if (b.dataset.k==='labels') b.classList.toggle('on', opt.labels); });
document.querySelectorAll('.tg[data-k]').forEach(b=>b.addEventListener('click',()=>{
  const k=b.dataset.k; opt[k]=!opt[k]; b.classList.toggle('on',opt[k]);
  if (k==='borders') borders.visible=opt.borders;
  if (k==='labels'){ try{ localStorage.setItem('globe-labels', opt.labels?'1':'0'); }catch(e){} if (!opt.labels) tip.style.display='none'; }
  if (k==='night') earthMat.uniforms.useNight.value=opt.night?1:0;
  if (k==='rotate') controls.autoRotate=opt.rotate;
  if (k==='altColor') $('legend').classList.toggle('show', opt.altColor);
  rebuild();
}));
addEventListener('keydown', e=>{ if (e.key==='Escape') select(null); });
// un solo pannello, quattro sezioni (più i risultati della ricerca)
const TITLES = {now:'Adesso', place:'Risultati', layers:'Strati', fav:'Preferiti', more:'Altro'};
function openPage(p){
  page = p; $('sheet').hidden = !p; document.body.classList.toggle('sheet-open', !!p);
  document.querySelectorAll('#nav button').forEach(b => { const on = b.dataset.p === p; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  document.querySelectorAll('.page').forEach(x => x.hidden = x.id !== 'p-'+p);
  updateViewOffset();
  if (!p) return;
  $('sheetT').textContent = p === 'place' ? '📍 ' + placeF.label : TITLES[p]; $('sbody').scrollTop = 0;
  if (isPhone() && selected) select(null);
  if (p === 'now') renderNow(); if (p === 'place') renderPlace(); if (p === 'fav') renderFavs(); if (p === 'more') renderHealth();
}
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => openPage(page === b.dataset.p ? null : b.dataset.p));
$('sheetX').onclick = () => page === 'place' ? ($('q').value = '', setPlace('')) : openPage(null);
$('live').onclick = () => openPage(page === 'more' ? null : 'more');

// strati principali a un tocco
const QUICK = {air:'✈️', ship:'🚢', train:'🚆', transit:'🚌', sat:'🛰️', wx:'☁️', lightning:'⚡', quake:'🌋', launch:'🚀', airport:'🛫'};
function buildQuick(){
  $('quick').innerHTML = Object.entries(QUICK).map(([k,i]) => `<button type="button" data-k="${k}" title="${KINDS[k].name}" aria-label="${KINDS[k].name}">${i}</button>`).join('');
  document.querySelectorAll('#quick button').forEach(b => b.onclick = () => document.querySelector(`.layer[data-k=${b.dataset.k}] .lrow`).click());
}
function syncQuick(){ document.querySelectorAll('#quick button').forEach(b => { const on = filt[b.dataset.k].on; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }
buildQuick(); syncQuick();

// ------------------------------------------------------------------ "Adesso": cosa succede nel mondo e sopra di te
const near = (o, km) => me && hav(me.lat, me.lon, o.cl ?? o.lat, o.co ?? o.lon) < km*1000;
const kmFrom = o => hav(me.lat, me.lon, o.cl ?? o.lat, o.co ?? o.lon)/1000;
function digest(){
  const world = [], mine = [], air = [], trains = [], quakes = [], launches = [], bolts = []; let alerts = 0;
  for (const o of objs.values()){
    if (o.lat == null) continue;
    if (o.kind === 'air') air.push(o); else if (o.kind === 'train') trains.push(o); else if (o.kind === 'quake') quakes.push(o);
    else if (o.kind === 'launch') launches.push(o); else if (o.kind === 'lightning') bolts.push(o);
    else if (o.kind === 'cyclone') world.push({i:'🌀', t:o.name, d:o.severity || 'Ciclone attivo', o, p:80});
    else if (o.kind === 'tornado' && o.sub === 'tornado') alerts++;
  }
  const sec = Date.now()/1000;
  for (const o of air.filter(o => o.sub === 'emergenza').slice(0,3))
    world.push({i:'🚨', t:`${o.cs || o.reg || o.id.toUpperCase()} segnala un’emergenza`, d:({7700:'Codice 7700: emergenza generale',7600:'Codice 7600: radio guasta',7500:'Codice 7500, spesso impostato per errore'})[o.squawk] || 'Emergenza segnalata', o, p:100});
  if (alerts) world.push({i:'🌪', t:`${alerts} ${alerts === 1 ? 'allerta' : 'allerte'} tornado`, d:'Negli Stati Uniti', o:[...objs.values()].find(o => o.kind==='tornado' && o.sub==='tornado'), p:95});
  const big = quakes.sort((a,b) => b.mag - a.mag)[0];
  if (big) world.push({i:'🌋', t:`Terremoto M${fmt(big.mag,1)}`, d:`${big.place || ''} · ${ago(big.t)}`, o:big, p: big.mag >= 6 ? 90 : 60});
  const nx = launches.filter(l => l.net > sec - 1800).sort((a,b) => a.net - b.net)[0];
  if (nx) world.push({i:'🚀', t:nx.mission || nx.name, d: nx.net > sec ? `Decollo tra ${nx.net - sec > 172800 ? Math.round((nx.net-sec)/86400)+' giorni' : dur(nx.net - sec)}` : 'Decollato da poco', o:nx, p: nx.net - sec < 7200 ? 92 : 50});
  const fast = air.filter(o => !o.ground && o.spd < 400).sort((a,b) => b.spd - a.spd)[0];
  if (fast) world.push({i:'💨', t:`Il più veloce: ${fast.cs || fast.id.toUpperCase()}`, d:`${fmt(fast.spd*3.6)} km/h${fast.type ? ' · '+fast.type : ''}`, o:fast, p:30});
  const late = trains.filter(o => o.sub === 'italia' && o.delay > 14).sort((a,b) => b.delay - a.delay);
  if (late.length) world.push({i:'🚆', t:`${late.length} treni italiani in forte ritardo`, d:`Il peggiore: ${(late[0].name||'').split(' →')[0]}, ${late[0].delay} min`, o:late[0], p:55});
  if (bolts.length) world.push({i:'⚡', t:`${fmt(bolts.length)} fulmini`, d:'Negli ultimi 15 minuti, nel mondo', o:bolts.at(-1), p:20});
  if (me){
    const over = air.filter(o => !o.ground && near(o, 60)).sort((a,b) => kmFrom(a) - kmFrom(b));
    for (const o of over.slice(0,3)){ const r = routeOf(o); mine.push({i:'✈️', t:`${o.cs || o.reg || o.id.toUpperCase()}${r ? ` · ${r.o.city || r.o.iata} → ${r.d.city || r.d.iata}` : ''}`, d:`A ${fmt(kmFrom(o))} km da te, quota ${fmt(o.alt)} m`, o}); }
    const zap = bolts.filter(o => near(o, 80)).sort((a,b) => kmFrom(a) - kmFrom(b))[0];
    if (zap) mine.unshift({i:'⛈', t:`Temporale a ${fmt(kmFrom(zap))} km`, d:`Ultimo fulmine ${ago(zap.t)}`, o:zap});
    const q = quakes.filter(o => near(o, 300) && o.mag >= 2).sort((a,b) => b.t - a.t)[0];
    if (q) mine.push({i:'🌋', t:`Scossa M${fmt(q.mag,1)} a ${fmt(kmFrom(q))} km`, d:`${q.place} · ${ago(q.t)}`, o:q});
    const iss = objs.get('sat:25544');
    if (iss?.satrec){ const L = computePasses(iss).filter(p => p.end > Date.now()), p = L.find(p => p.vis) || L[0];
      if (p) mine.push({i:'🛰️', t: p.vis ? 'Stazione spaziale visibile a occhio nudo' : 'Stazione spaziale sopra di te', d:`${new Date(p.start).toLocaleString('it-IT',{weekday:'long', hour:'2-digit', minute:'2-digit'})}, verso ${compass(p.azStart)}`, o:iss}); }
  }
  return {mine, world: world.sort((a,b) => b.p - a.p)};
}
let nowRows = [];
function renderNow(){
  if (page !== 'now') return;
  const {mine, world} = digest(); nowRows = [...mine, ...world];
  const row = (r,i) => `<button class="nrow" type="button" data-i="${i}"><i>${r.i}</i><span><b>${esc(r.t)}</b><small>${esc(r.d)}</small></span></button>`;
  const noAir = !counts.air?.all && net.up === false;
  $('p-now').innerHTML = `${noAir ? `<p class="warn">${net.cloud && Date.now()-net.bootAt < 150000 ? 'Sto svegliando il server degli aerei: ci vuole circa un minuto. Il resto è già in diretta.' : 'Gli aerei passano dal server, che ora non risponde. Riprovo da solo; il resto è in diretta.'}</p>` : ''}
    <button class="tg wide on" id="nowSky" type="button">🔭 Punta il cielo: che aereo è quello?</button>
    <h3 class="lgroup">Vicino a te</h3>${me ? (mine.map(row).join('') || '<p class="afhint">Niente di rilevante nei dintorni adesso.</p>') : '<button class="tg wide" id="nowMe" type="button">📍 Usa la mia posizione</button><p class="afhint">Ti dico quali aerei hai sopra, i temporali in arrivo e quando passa la Stazione spaziale. La posizione resta sul tuo telefono.</p>'}
    <h3 class="lgroup">Nel mondo</h3>${world.map((r,i) => row(r, i+mine.length)).join('') || '<p class="afhint">Sto raccogliendo i dati…</p>'}`;
}
$('p-now').addEventListener('click', e => {
  if (e.target.closest('#nowSky')) return startSky();
  if (e.target.closest('#nowMe')) return locateMe(() => renderNow());
  const r = nowRows[e.target.closest('.nrow')?.dataset.i]; if (!r?.o) return;
  select(r.o); flyTo(r.o.cl ?? r.o.lat, r.o.co ?? r.o.lon, r.o.kind==='sat' ? radiusOf(r.o)+1.2 : r.o.kind==='air' ? 1.35 : 1.5);
});
setInterval(() => { if (!document.hidden) renderNow(); }, 5000);

// ------------------------------------------------------------------ condividi un mezzo: il link apre l'app proprio su quello
const titleOf = o => o.kind === 'air' ? (o.cs || o.reg || o.id.toUpperCase()) : o.kind === 'airport' ? `${o.iata} ${o.city||''}`.trim() : (o.mission || o.name || o.id);
async function share(o){
  const base = /^(localhost|127\.|192\.168\.|10\.)/.test(location.hostname) && net.site ? net.site : location.origin + location.pathname;
  const r = o.kind === 'air' ? routeOf(o) : null, n = titleOf(o);
  // nel link c'è solo il mezzo: mai la posizione di chi lo manda
  const url = base + '#' + new URLSearchParams({k:o.kind, i:o.id, n:n.slice(0,40), p:`${(o.cl ?? o.lat).toFixed(2)},${(o.co ?? o.lon).toFixed(2)}`});
  const text = `${KINDS[o.kind].icon} ${n}${r ? ` · ${r.o.city || r.o.iata} → ${r.d.city || r.d.iata}` : o.kind === 'train' && o.to && !n.includes(o.to) ? ` → ${o.to}` : ''}: guardalo in diretta`;
  try{ if (navigator.share){ await navigator.share({title:'Mappamondo Live', text, url}); return; } }catch(e){ if (e.name === 'AbortError') return; }
  try{ await navigator.clipboard.writeText(`${text}\n${url}`); toast('Link copiato: incollalo dove vuoi.', null, 4000); }
  catch(e){ toast(`Copia questo link:<br><input readonly value="${esc(url)}" style="width:100%;margin-top:6px" onclick="this.select();event.stopPropagation()">`, null, 20000); }
}
// ------------------------------------------------------------------ punta il cielo
function startSky(){
  openSky({ esc, toast,
    setMe: p => { me = {lat:p.lat, lon:p.lon}; try{ localStorage.setItem('globe-me', JSON.stringify(me)); }catch(e){} drawMe(); flyTo(p.lat, p.lon, 1.15); },
    refresh: p => pollRegion(p.lat, p.lon, 70),
    sun: p => { const s = sunVec(new Date()); return look(p, Math.asin(s[2])*R2D, Math.atan2(s[1], s[0])*R2D, 1.496e11); },
    objects: p => {
      const out = [];
      for (const o of objs.values()){
        if (o.kind === 'air' && !o.ground && o.lat != null && nowSrc()-(o.t||0) < 90 && Math.abs(o.lat-p.lat) < 1.6 && Math.abs(o.lon-p.lon) < 2.6){
          const now = () => { const [la, lo] = currentPos(o); return look(p, la, lo, o.alt||0); }, l = now();
          if (l.el > 1.5 && l.dist < 130000) out.push({o, kind:'air', name:o.cs || o.reg || o.id.toUpperCase(), now, ...l});
        } else if (o.kind === 'sat' && o.sub === 'stations' && o.satrec && /ISS \(ZARYA\)|TIANHE/.test(o.name)){
          const now = () => { const s = satState(o, new Date()); return s ? look(p, s.lat, s.lon, s.altKm*1000) : {el:-90, az:0, dist:1e9, v:[0,0,-1]}; }, l = now();
          if (l.el > 0) out.push({o, kind:'sat', name: /ISS/.test(o.name) ? 'Stazione spaziale' : 'Stazione cinese', now, ...l});
        }
      }
      return out.sort((a,b) => a.dist-b.dist).slice(0, 60);
    },
    describe: (o, l) => {
      if (o.kind === 'sat') return `<b>🛰 ${/ISS/.test(o.name) ? 'Stazione spaziale internazionale' : 'Stazione spaziale cinese'}</b><small>A ${fmt(l.dist/1000)} km, corre a ${fmt((o.vel||7.6)*3600)} km/h · tocca per i dettagli</small>`;
      const r = routeOf(o), t = flightTimes(o, r);
      return `<b>✈ ${esc(o.cs || o.reg || o.id.toUpperCase())}${r ? ` · ${esc(r.o.city || r.o.iata)} → ${esc(r.d.city || r.d.iata)}` : ''}</b><small>${[o.desc || o.type, `quota ${fmt(o.alt)} m`, `${fmt((o.spd||0)*3.6)} km/h`, `a ${fmt(l.dist/1000)} km da te`, t.arr ? 'arriva ~'+hm(t.arr) : ''].filter(Boolean).map(esc).join(' · ')}</small>`;
    },
    pick: (o, close) => { close(); openPage(null); select(o); flyTo(o.cl ?? o.lat, o.co ?? o.lon, o.kind === 'sat' ? radiusOf(o)+1.2 : 1.3); },
  });
}
let sharedRun = 0;
async function openShared(){
  if (!/[#&]k=/.test(location.hash)) return;
  const h = new URLSearchParams(location.hash.slice(1)), k = h.get('k'), id = h.get('i') || '', name = (h.get('n') || '').slice(0,40), run = ++sharedRun;
  history.replaceState(null, '', location.pathname + location.search);
  if (!Object.keys(KINDS).includes(k) || KINDS[k].overlay || !/^[\w.:|-]{1,120}$/.test(id)) return;
  openPage(null); follow = false;
  const [la, lo] = (h.get('p') || '').split(',').map(Number);
  if (Math.abs(la) <= 90 && Math.abs(lo) <= 180) flyTo(la, lo, k === 'air' ? 1.5 : 1.3);
  if (!filt[k].on){ filt[k].on = true; document.querySelector(`.layer[data-k=${k}]`)?.classList.remove('off'); syncQuick(); }   // solo per ora: le tue scelte salvate non cambiano
  const wait = document.createElement('div'); wait.className = 'toast'; wait.textContent = `Cerco ${name || 'il mezzo'}…`; $('toasts').appendChild(wait);
  const t0 = Date.now(), limit = KINDS[k].event || k === 'sat' ? 30000 : 120000; let answered = 0;
  while (run === sharedRun && Date.now() - t0 < limit){
    const o = objs.get(k + ':' + id);
    if (o && (o.lat != null || o.cl != null)){
      wait.remove(); select(o); flyTo(o.cl ?? o.lat, o.co ?? o.lon, k === 'sat' ? radiusOf(o)+1.2 : k === 'air' ? 1.4 : k === 'station' ? 1.05 : 1.2);
      if (KINDS[k].vehicle && k !== 'sat') setTimeout(() => { if (selected === o){ follow = true; renderDetail(true); } }, 1600);
      return;
    }
    try{
      if (k === 'air'){ const j = await api('/api/live/'+id); ingestAdsb(j); if (!j.ac?.length) answered++; }
      else if (k === 'ship' && /^\d{9}$/.test(id)){ if (!await seaShip(id)) answered++; ingestItems('ship', seaItems(), true); }
      else if (k === 'sat'){ if (Date.now() - t0 > 6000) for (const g in KINDS.sat.subs) await loadSats(g); propagateSats(); }
      else if (EVENT_POLL[k]) await EVENT_POLL[k]();
      else { await pollLayer(k); if (net.up && !objs.has(k+':'+id)) answered++; }
    }catch(e){}
    // il server appena sveglio ci mette un po' a ritrovare i treni italiani
    if (answered >= (id.startsWith('it') ? 25 : 4)) break;
    if (!net.up && !['ship','sat'].includes(k) && !KINDS[k].event && Date.now() - t0 > 6000) wait.textContent = `Sveglio il server per trovare ${name || 'il mezzo'}: circa un minuto…`;
    await new Promise(r => setTimeout(r, 3500));
  }
  wait.remove();
  if (run === sharedRun) toast(`<b>${esc(name || 'Questo mezzo')}</b> non è visibile adesso: ${k === 'air' ? 'forse è già atterrato' : k === 'train' || k === 'transit' ? 'forse ha finito la corsa' : 'forse è fuori copertura'}.`, null, 9000);
}
addEventListener('hashchange', openShared);
setTimeout(openShared, 1200);

// ------------------------------------------------------------------ salute dei dati e installazione
function ready(){ if (!firstData){ firstData = true; $('loading').style.display = 'none'; } }
setTimeout(() => { if (!firstData) $('loading').textContent = navigator.onLine === false ? 'Sei senza rete: riparto da solo appena torna.' : 'Le fonti rispondono lentamente, continuo a provare…'; }, 12000);
function renderLive(){
  const age = net.lastOk ? (Date.now() - net.lastOk)/1000 : Infinity;
  const st = navigator.onLine === false || (net.lastOk && age > 60) ? 'off' : net.up === false ? 'part' : net.lastOk ? 'ok' : 'wait';
  $('live').className = st;
  $('live').title = {ok:'Tutto in diretta', part:'In diretta dalle fonti, senza server', off:`Senza rete: dati di ${ago(net.lastOk/1000)}`, wait:'Mi collego…'}[st];
  return st;
}
net.listeners.add(() => { renderLive(); if (page === 'more') renderHealth(); });
setInterval(renderLive, 2000);
function renderHealth(){
  if (page !== 'more') return;
  const st = renderLive();
  const rows = (status?.sources || []).map(s => { const a = s.ok_at ? Date.now()/1000 - s.ok_at : null;
    const c = s.error || a == null || a > 600 ? 'off' : 'ok';
    return `<div class="hrow"><i class="${c}"></i><span>${esc(s.name)}</span><em>${[s.count != null ? fmt(s.count) : '', a != null ? ago(s.ok_at) : 'in attesa'].filter(Boolean).join(' · ')}</em></div>`; }).join('');
  $('health').innerHTML = `<div class="hrow big"><i class="${st}"></i><span>${esc($('live').title)}</span></div>${rows}`;
}
setInterval(renderHealth, 5000);
$('srvUrl').value = net.server || '';
try{ $('srvUrl').value = JSON.parse(localStorage.getItem('globe-server')) || ''; }catch(e){}
$('srvSave').onclick = async () => { const ok = await setServer($('srvUrl').value); toast(ok ? '✓ Server collegato' : 'Quel server non risponde: continuo con le fonti dirette e riprovo da solo.'); wake(); };

let installEvt = null;
function renderInstall(){
  const app = matchMedia('(display-mode: standalone)').matches || navigator.standalone, ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  $('install').innerHTML = app ? '' : installEvt ? '<button class="tg wide on" id="bInstall" type="button">⬇ Installa come app</button>'
    : ios ? '<p class="afhint">Per averla come app: tocca Condividi in Safari, poi <b>Aggiungi alla schermata Home</b>.</p>' : '';
  if ($('bInstall')) $('bInstall').onclick = async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; renderInstall(); };
}
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; renderInstall(); });
renderInstall();
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});

openPage(isPhone() ? null : 'now');

// ------------------------------------------------------------------ loop
addEventListener('resize', ()=>{
  camera.aspect=innerWidth/innerHeight; updateViewOffset();
  renderer.setSize(innerWidth, innerHeight); pmat.uniforms.uAspect.value=camera.aspect; dirty = true;
  for (const g of [routeGroup, alertGroup]) g.traverse(o => o.material?.resolution?.set(innerWidth, innerHeight));
});
// memoria grafica: three.js ricrea tutto da solo; se non succede si ricarica, in versione leggera (al massimo 2 volte ogni 10 minuti)
const safeReload = why => { let l = []; try{ l = JSON.parse(sessionStorage.getItem('reloads')||'[]').filter(t => Date.now()-t < 6e5); }catch(e){}
  if (l.length >= 2) return; l.push(Date.now()); try{ sessionStorage.setItem('reloads', JSON.stringify(l)); sessionStorage.setItem('lite', '1'); }catch(e){} console.warn('ricarico:', why); location.reload(); };
let glLost = 0;
renderer.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); glLost = Date.now(); setTimeout(() => { if (glLost) safeReload('grafica'); }, 5000); });
renderer.domElement.addEventListener('webglcontextrestored', () => { glLost = 0; dirty = true; });
function hudTick(){
  if (page !== 'more') return;
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString('it-IT') + ' · UTC ' + d.toISOString().slice(11,19);
  {
    const ago = Math.round((Date.now()/1000 - globalMeta.fetched)/60);
    const nxt = Math.max(0, Math.round((globalMeta.next - Date.now()/1000)/60));
    $('src').innerHTML = `<b>Aerei</b>: OpenSky (mondo${globalMeta.fetched ? `, agg. ${ago} min fa, prossimo tra ${nxt} min` : ''}) + adsb.lol/adsb.fi (live) · rotte adsbdb · aerei hexdb.io<br>
      <b>Navi</b>: <a href="https://openwaters.io/ais/" target="_blank" rel="noopener">Open Waters AIS</a>, <a href="https://www.aishub.net" target="_blank" rel="noopener">AISHub</a>, Kystverket e BarentsWatch (dati norvegesi con licenza NLOD), Digitraffic, Entur, MBTA<br>
      <b>Treni</b>: ViaggiaTreno (Italia, posizione stimata), VR/Digitraffic, HSL, Amtraker (Amtrak, VIA Rail, Brightline), Entur, MBTA<br>
      <b>Bus/tram/metro</b>: OVapi (Paesi Bassi), HSL (Helsinki), Entur (Norvegia), MBTA (Boston) · <b>Sonde</b>: SondeHub · <b>Satelliti</b>: CelesTrak · <b>Lanci</b>: Launch Library 2<br>
      <b>Meteo</b>: nuvole matteason/EUMETSAT, radar RainViewer, pioggia NASA IMERG, temperatura e vento Open-Meteo, fulmini Blitzortung, allerte NWS/SPC, cicloni GDACS<br>
      <b>Natura</b>: terremoti USGS, eventi NASA EONET · <b>Aeroporti</b>: OurAirports<br>
      Tra un dato e l'altro le posizioni vengono stimate da velocità e direzione.`;
  }
}
setInterval(hudTick, 1000); hudTick();
// il ritmo si adatta al telefono: più è lento a disegnare, meno spesso ridisegna
(function beat(){ let ms = 0; if (!document.hidden){ const t = performance.now(); try{ rebuild(); }catch(e){ console.warn(e); } ms = performance.now() - t; }
  setTimeout(beat, Math.min(1500, Math.max(isPhone() ? 400 : 250, ms*8))); })();
setInterval(() => { if (!document.hidden && (opt.labels || lblPool[0].style.display === 'block')) updateLabels(); }, 250);
every(20000, pollGlobal);
(()=>{ const c=toLatLon(camera.position); pollRegion(c.lat,c.lon); })();
for (const ev of ['pointerdown','touchstart','scroll','wheel']) detail.addEventListener(ev, () => detailTouchAt = performance.now(), {passive:true, capture:true});
setInterval(()=>{ if (selected && performance.now() - detailTouchAt > 2500) renderDetail(); }, 1000);

// disegna solo quando qualcosa cambia (batteria) e abbassa la risoluzione se il telefono fatica
const lastCam = new THREE.Vector3(); let frames = 0, slow = 0, lastT = 0, lastFrame = performance.now();
function animate(now){
  requestAnimationFrame(animate);
  lastFrame = performance.now();
  if (skyOpen()) return;   // il globo è coperto: non sprecare batteria
  const dist = camera.position.length();
  controls.rotateSpeed = Math.max(0.03, Math.min(1, (dist-1)*0.45));
  controls.zoomSpeed = Math.max(0.3, Math.min(1.2, (dist-1)));
  if (follow && selected && selected.cl != null)
    camera.position.lerp(xyz(selected.cl, selected.co).normalize().multiplyScalar(dist), 0.08);
  controls.update();
  const moving = lastCam.distanceToSquared(camera.position) > 1e-12;
  if (!moving && !dirty && !OV.vento.visible){ lastT = 0; return; }
  if (lastT && moving){ slow += now - lastT; if (++frames >= 60){ if (slow/frames > 42 && pxRatio > 1){ pxRatio = Math.max(1, pxRatio - .25); renderer.setPixelRatio(pxRatio); } frames = slow = 0; } }
  lastT = now; lastCam.copy(camera.position); dirty = false;
  windStep();
  for (const m of meGroup.children) if (m.userData.pulse){ const k = 1 + (performance.now()/1800 % 1)*2.2; m.scale.setScalar(k); m.material.opacity = 1 - (k-1)/2.2; }
  pmat.uniforms.uPx.value = Math.min(24, Math.max(4.5, 9/(dist-0.92))) * renderer.getPixelRatio();
  try{ renderer.render(scene, camera); }catch(e){ console.warn(e); }
}
requestAnimationFrame(animate);

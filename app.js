'use strict';
// =====================================================================
//  SUBITO KURIER v2 – Zettel fotografieren → Tour → Navi → Geliefert
// =====================================================================
const VERSION = '2.0';

// ---------- Speicher (nur auf diesem Handy) ----------
const KEY = 'subito.v2';
const DEF = () => ({ stops: [], manual: false, settings: { voice: true, style: 'auto' }, ai: null });
let S = load();
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d) return { ...DEF(), ...d, settings: { ...DEF().settings, ...(d.settings || {}) } };
  } catch (e) { /* leer starten */ }
  return migrate();
}
// Offene Lieferungen aus der alten App übernehmen
function migrate() {
  const out = DEF();
  try {
    const o = JSON.parse(localStorage.getItem('kurier.v1'));
    for (const t of (o?.tour || []).filter(x => !x.done)) {
      const c = o.customers?.[t.custId]; if (!c) continue;
      out.stops.push({ id: t.id || uid(), name: c.name || '', street: c.street || '', plz: c.plz || '', ort: c.ort || '', phone: c.phone || '',
        floor: t.etage || '', pay: t.pay || 'bar', amount: +t.amount || 0, collect: t.toPay != null && t.toPay !== '' ? +t.toPay : null, time: t.time || '',
        items: t.items || [], note: t.note || '', tags: c.tags || [], lat: c.lat ?? null, lng: c.lng ?? null, check: !!t.check, ref: t.ref || '',
        created: t.addedAt || Date.now(), done: false });
    }
    if (o?.settings?.aiUse) out.ai = o.settings.aiUse;
  } catch (e) { /* nichts zu übernehmen */ }
  return out;
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Speichern fehlgeschlagen'); } }
// Alte Daten automatisch löschen (Datenschutz): Gelieferte nach 8 h, Offene nach 16 h
(function clean() {
  const now = Date.now(), n = S.stops.length;
  S.stops = S.stops.filter(s => s.done ? now - (s.doneAt || 0) < 8 * 3600e3 : now - (s.created || now) < 16 * 3600e3);
  if (S.stops.length !== n) save();
})();

const open = () => S.stops.filter(s => !s.done);
const byId = id => S.stops.find(s => s.id === id);
const collectOf = s => s.pay === 'online' ? 0 : (s.collect != null ? +s.collect : +s.amount || 0);
const cityLine = s => [s.plz, s.ort].filter(Boolean).join(' ');
function dueMs(s) {
  if (!s.time) return null;
  const added = s.created || Date.now();
  const [h, m] = s.time.split(':').map(Number);
  const d = new Date(added); d.setHours(h, m, 0, 0);
  if (d.getTime() < added - 3 * 3600e3) d.setDate(d.getDate() + 1);
  if (Date.now() - d.getTime() > 3 * 3600e3) return null;
  return d.getTime();
}
const floorTxt = f => !f ? '' : /^-?\d+$/.test(f) ? (f === '0' ? 'Parterre' : `${f}. Stock`) : /^eg$/i.test(f) ? 'Parterre' : /^ug$/i.test(f) ? 'Untergeschoss' : f;

// ---------- Zustand der Oberfläche ----------
const U = {
  sel: null, pos: null, gps: 'off', follow: false, nav: false, home: false, route: null, eta: {},
  mapReady: false, pick: null, lastDrag: 0, mute: !S.settings.voice, theme: 'hell'
};
function target() {
  if (U.home) return { id: 'base', street: 'Subito', ort: SUBITO.ort, lat: SUBITO.lat, lng: SUBITO.lng, base: true };
  const os = open();
  let s = os.find(x => x.id === U.sel);
  if (!s) { s = os[0] || null; U.sel = s ? s.id : null; }
  return s;
}

// =====================================================================
//  ADRESSEN – amtliches Verzeichnis (swisstopo), sonst OpenStreetMap
// =====================================================================
async function swissSearchRaw(q, limit, signal, bbox) {
  const r = await fetch(`https://api3.geo.admin.ch/rest/services/api/SearchServer?searchText=${enc(q)}&type=locations&origins=address&limit=${limit}&sr=4326${bbox ? '&bbox=' + bbox : ''}`, { signal });
  const j = await r.json();
  return (j.results || []).map(x => {
    const a = x.attrs || {}, lab = String(a.label || '');
    const m = lab.match(/^(.*?)\s*<b>\s*(\d{4})\s+(.+?)\s*<\/b>/);
    const street = (m ? m[1] : lab.replace(/<[^>]+>/g, '')).trim();
    const plz = m ? m[2] : '', ort = m ? m[3].replace(/\s+[A-Z]{2}$/, '') : '';
    return { street, plz, ort: ort || PLZ_ORT[plz] || '', lat: +a.lat, lng: +a.lon };
  }).filter(h => h.street && !isNaN(h.lat));
}
async function swissSearch(q, limit = 6, signal) {
  let hits = await swissSearchRaw(q, 30, signal, '745000,185000,785000,218000');   // Liefergebiet zuerst
  if (hits.length < 3) hits = hits.concat(await swissSearchRaw(q, 30, signal));
  const seen = new Set();
  hits = hits.filter(h => { const k = norm(h.street + h.plz); if (seen.has(k)) return false; seen.add(k); return true; });
  hits = hits.filter(h => !/\d\.\d+\s*$/.test(h.street));   // Nebeneingänge (4.5, 51.1) weglassen
  const qm = q.match(/^(.*?)\s+(\d{1,3}[a-z]?)\b(?![\d.])/i);   // „Bahnhofstrasse 5 Landquart“ → Nr. 5
  const want = qm ? qm[2].replace(/\s/g, '').toLowerCase() : '', sq = norm(qm ? qm[1] : q).slice(0, 5);
  hits.forEach(h => { h.km = hav(SUBITO, h); h.score = (want && hnOf(h.street) === want ? 0 : .5) + (sq && norm(h.street).startsWith(sq) ? 0 : 1); });
  const near = hits.filter(h => h.km < 35 || PLZ_ORT[h.plz]).sort((x, y) => x.score - y.score || x.km - y.km);
  return (near.length ? near : hits).slice(0, limit);
}
const hnOf = s => ((s || '').match(/(\d+\s?[a-z]?)\s*$/i) || ['', ''])[1].replace(/\s/g, '').toLowerCase();
const streetOnly = s => (s || '').replace(/\s*\d+(\.\d+)?\s?[a-z]?\s*$/i, '');
let lastNomi = 0;
async function geocode(street, plz, ort) {
  const hn = hnOf(street);
  // 1) amtlich & exakt (Hausnummer muss stimmen)
  try {
    const hits = await swissSearchRaw([street, plz, ort].filter(Boolean).join(' '), 10);
    const ok = hits.find(h => !/\d\.\d+\s*$/.test(h.street) && (!plz || h.plz === plz) && hn && hnOf(h.street) === hn && lev(norm(streetOnly(h.street)), norm(streetOnly(street))) <= 2);
    if (ok) return { lat: ok.lat, lng: ok.lng, approx: false, street: ok.street, plz: ok.plz, ort: ok.ort };
  } catch (e) { /* weiter */ }
  // 2) OpenStreetMap (Photon), Hausnummer muss stimmen
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${enc([street, cityLine({ plz, ort })].filter(Boolean).join(', '))}&limit=5&lang=de&lat=${SUBITO.lat}&lon=${SUBITO.lng}`);
    const j = await r.json();
    const f = (j.features || []).find(x => {
      const p = x.properties || {};
      return p.countrycode === 'CH' && hn && String(p.housenumber || '').toLowerCase() === hn && (!plz || p.postcode === plz) && norm(p.street || p.name || '').slice(0, 5) === norm(street).slice(0, 5);
    });
    if (f) return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], approx: false };
  } catch (e) { /* weiter */ }
  // 3) ungefähr: Strasse oder Ort (Punkt muss geprüft werden)
  try {
    const hits = await swissSearchRaw([streetOnly(street), plz, ort].filter(Boolean).join(' '), 5);
    const h = hits.find(x => !plz || x.plz === plz);
    if (h) return { lat: h.lat, lng: h.lng, approx: true };
  } catch (e) { /* weiter */ }
  try {
    const wait = 1100 - (Date.now() - lastNomi); if (wait > 0) await sleep(wait); lastNomi = Date.now();
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=ch&q=${enc([streetOnly(street), plz, ort].filter(Boolean).join(', '))}`);
    const j = await r.json(); if (j[0]) return { lat: +j[0].lat, lng: +j[0].lon, approx: true };
  } catch (e) { /* nichts */ }
  return null;
}

// =====================================================================
//  ROUTEN (OSRM, gratis) & beste Reihenfolge
// =====================================================================
async function osrmFetch(path) {
  const hosts = ['https://routing.openstreetmap.de/routed-car/', 'https://router.project-osrm.org/'];
  let last;
  for (const h of hosts) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 7000);
    try { const r = await fetch(h + path, { signal: ctl.signal }); if (r.ok) return r; last = new Error('HTTP ' + r.status); }
    catch (e) { last = e; } finally { clearTimeout(t); }
  }
  throw last;
}
const osrmCoords = pts => pts.map(p => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
async function osrmTable(pts) {
  const r = await osrmFetch(`table/v1/driving/${osrmCoords(pts)}?annotations=duration`);
  const j = await r.json(); if (j.code !== 'Ok') throw new Error(j.code);
  return j.durations.map(row => row.map(v => v == null ? 1e6 : v));
}
const DIR = { left: 'links', right: 'rechts', 'slight left': 'leicht links', 'slight right': 'leicht rechts', 'sharp left': 'scharf links', 'sharp right': 'scharf rechts', straight: 'geradeaus', uturn: 'wenden' };
async function osrmNav(a, b) {
  const r = await osrmFetch(`route/v1/driving/${osrmCoords([a, b])}?overview=full&geometries=geojson&steps=true`);
  const j = await r.json(); if (j.code !== 'Ok') throw new Error(j.code);
  const rt = j.routes[0];
  const steps = rt.legs[0].steps.map(s => {
    const m = s.maneuver || {}, dir = DIR[m.modifier] || '', name = s.name || s.ref || '';
    const on = name ? ` auf ${name}` : '';
    let text = m.type === 'depart' ? `Losfahren${on}` : m.type === 'arrive' ? 'Ziel erreicht'
      : m.type === 'roundabout' || m.type === 'rotary' ? `Im Kreisel ${m.exit ? m.exit + '. Ausfahrt' : 'weiter'}`
      : dir === 'geradeaus' ? `Geradeaus${on}` : dir === 'wenden' ? 'Wenden' : dir ? `${dir[0].toUpperCase() + dir.slice(1)} abbiegen` : `Weiter${on}`;
    return { lat: m.location[1], lng: m.location[0], text, street: name, exit: m.exit,
      man: m.type === 'roundabout' || m.type === 'rotary' ? 'ROUNDABOUT' : m.type === 'arrive' ? 'ARRIVE' : (m.modifier || m.type || '').toUpperCase().replace(/ /g, '_') };
  });
  return { path: rt.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })), dur: rt.duration, dist: rt.distance, steps };
}

// Beste Reihenfolge: wenig Verspätung, dann wenig Fahrzeit. Bis 7 Stopps alle Möglichkeiten, sonst Näherung.
const SVC = 150;   // Sek. pro Übergabe
async function sortTour() {
  const os = open().filter(s => s.lat != null);
  const start = U.pos || SUBITO;
  if (!os.length) { U.eta = {}; return; }
  let M;
  try { M = await osrmTable([start, ...os]); }
  catch (e) { M = [start, ...os].map(a => [start, ...os].map(b => hav(a, b) * 110)); }   // ohne Internet: Luftlinie
  const n = os.length, now = Date.now(), due = os.map(dueMs);
  const cost = perm => {
    let t = 0, prev = 0, late = 0;
    perm.forEach(i => { t += M[prev][i + 1] + SVC; prev = i + 1; if (due[i]) late += Math.max(0, now + t * 1000 - due[i]) / 1000; });
    return late * 3 + t;
  };
  let order = os.map((_, i) => i);
  if (!S.manual && n > 1) {
    if (n <= 7) {
      let best = null, bc = Infinity;
      const perm = (a, k) => { if (k === a.length) { const c = cost(a); if (c < bc) { bc = c; best = a.slice(); } return; }
        for (let i = k; i < a.length; i++) { [a[k], a[i]] = [a[i], a[k]]; perm(a, k + 1); [a[k], a[i]] = [a[i], a[k]]; } };
      perm(order.slice(), 0); order = best;
    } else {
      const left = new Set(order); order = []; let cur = 0;
      while (left.size) { let bi = null, bd = Infinity; for (const i of left) if (M[cur][i + 1] < bd) { bd = M[cur][i + 1]; bi = i; } order.push(bi); left.delete(bi); cur = bi + 1; }
      let imp = true;
      while (imp) { imp = false; for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
        const t = order.slice(0, i).concat(order.slice(i, j + 1).reverse(), order.slice(j + 1));
        if (cost(t) < cost(order) - 1) { order = t; imp = true; } } }
    }
    const sorted = order.map(i => os[i]).filter(s => S.stops.includes(s) && !s.done);
    const rest = S.stops.filter(s => !sorted.includes(s));
    S.stops = [...sorted, ...rest.filter(s => !s.done), ...rest.filter(s => s.done)];
    save();
  }
  U.mat = { ids: ['start', ...os.map(s => s.id)], M };
  // Ankunftszeiten
  U.eta = {}; let t = 0, prev = 0;
  open().filter(s => s.lat != null).forEach(s => { const i = os.indexOf(s) + 1; t += M[prev][i]; U.eta[s.id] = now + t * 1000; t += SVC; prev = i; });
}
// Fahrzeit zwischen zwei Stopps (aus der Tabelle, sonst Luftlinie)
function legSec(a, b) {
  const m = U.mat; if (m) { const i = m.ids.indexOf(a.id), j = m.ids.indexOf(b.id); if (i >= 0 && j >= 0) return m.M[i][j]; }
  return hav(a, b) * 110;
}
// Ankunftszeiten der späteren Stopps ab dem aktuellen Ziel neu rechnen
function chainEta() {
  const os = open().filter(s => s.lat != null), tg = target(); if (!tg || tg.base) return;
  const k = os.indexOf(tg); if (k < 0 || !U.eta[tg.id]) return;
  let t = U.eta[tg.id];
  for (let i = k + 1; i < os.length; i++) { t += (SVC + legSec(os[i - 1], os[i])) * 1000; U.eta[os[i].id] = t; }
}
let sortTimer = null;
function resort(delay = 400) {
  clearTimeout(sortTimer);
  sortTimer = setTimeout(async () => { await sortTour(); if (!U.nav) U.sel = null; renderAll(); updateRoute(true); }, delay);
}

// =====================================================================
//  GPS
// =====================================================================
let watch = null, prevFix = null;
function startGps() {
  if (!navigator.geolocation) { U.gps = 'none'; return renderTop(); }
  if (watch != null) return;
  if (U.gps !== 'ok') U.gps = 'search';
  renderTop();
  watch = navigator.geolocation.watchPosition(onGps, err => {
    U.gps = err.code === 1 ? 'denied' : 'error';
    if (err.code === 1) { navigator.geolocation.clearWatch(watch); watch = null; }
    renderTop();
  }, { enableHighAccuracy: true, maximumAge: 1500, timeout: 25000 });
}
function stopGps() { if (watch != null) { navigator.geolocation.clearWatch(watch); watch = null; } }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { startGps(); if (U.nav) lockScreen(); }
  else { stopGps(); if (cam.stream) closeCamera(); }
});
function headingOf(p) {
  if (p.heading != null && !isNaN(p.heading) && (p.speed || 0) > 1.5) return p.heading;
  if (prevFix && hav(prevFix, p) > 0.008) return bearing(prevFix, p);
  return U.hd ?? 0;
}
function onGps(g) {
  const p = { lat: g.coords.latitude, lng: g.coords.longitude, acc: g.coords.accuracy, heading: g.coords.heading, speed: g.coords.speed, t: Date.now() };
  const first = !U.pos;
  p.hd = headingOf(p); U.hd = p.hd;
  if (!prevFix || hav(prevFix, p) > 0.008) prevFix = p;
  U.pos = p;
  if (U.gps !== 'ok') { U.gps = 'ok'; renderTop(); }
  MapX.me(p, U.nav || (p.speed || 0) > 1.5 ? p.hd : null);
  // automatisch folgen, sobald du fährst (ausser du schaust gerade selbst auf der Karte herum)
  if (!U.follow && !U.pick && (p.speed || 0) > 4 && Date.now() - U.lastDrag > 15000) U.follow = true;
  if (U.follow) MapX.follow(p, p.hd, U.nav, pad());
  if (p.acc <= 80) checkArrival(p);
  if (first) { if (open().length > 1 && !S.manual) resort(0); else updateRoute(true); if (!U.nav && !U.follow) overview(); }
  else updateRoute(false);
}

// =====================================================================
//  ROUTE ZUM AKTUELLEN ZIEL
// =====================================================================
let routeReq = 0;
function updateRoute(force) {
  const tg = target();
  if (!tg || tg.lat == null) { U.route = null; MapX.line(null); renderCards(); renderBanner(); return; }
  const from = U.pos || SUBITO, key = `${tg.lat.toFixed(5)},${tg.lng.toFixed(5)}`;
  const R = U.route, changed = !R || R.key !== key;
  if (!force && !changed && R.path) {
    const off = U.pos ? distToPath(U.pos, R.path).d : 0, age = Date.now() - R.at;
    if (U.nav) { if (off < 45 || age < 6000) return navTick(); }
    else if (age < 120000 && (!U.pos || hav(R.from, U.pos) < 0.3)) return renderCards();
  }
  if (!force && !changed && R && (R.loading || (R.fail && Date.now() - R.at < 10000))) return renderBanner();
  const req = ++routeReq;
  if (changed) { U.route = { key, at: Date.now(), from, path: null, loading: true }; renderCards(); }
  else { U.route.at = Date.now(); U.route.fail = false; }
  osrmNav(from, tg).then(r => {
    if (req !== routeReq) return;
    U.route = { key, at: Date.now(), from, ...r, prog: 0, said: {}, stepIdx: r.steps.map(s => nearestIdx(s, r.path, 0, r.path.length)) };
    if (!tg.base) { U.eta[tg.id] = Date.now() + r.dur * 1000; chainEta(); }
    MapX.line(r.path); navTick(); renderCards();
    if (changed && !U.follow && !U.nav) preview();
  }).catch(() => { if (req === routeReq && U.route) { U.route.loading = false; U.route.fail = true; renderCards(); } });
}

// ---------- Geometrie ----------
function segDist(p, a, b) {
  const k = Math.cos(p.lat * Math.PI / 180) * 111320, ky = 110540;
  const ax = (a.lng - p.lng) * k, ay = (a.lat - p.lat) * ky, bx = (b.lng - p.lng) * k, by = (b.lat - p.lat) * ky;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
function distToPath(p, path, from = 0, to = path.length) {
  let d = Infinity, idx = from;
  for (let i = Math.max(0, from); i < Math.min(path.length - 1, to); i++) { const x = segDist(p, path[i], path[i + 1]); if (x < d) { d = x; idx = i; } }
  return { d, idx };
}
const nearestIdx = (p, path, a, b) => distToPath(p, path, a, b).idx;
function pathLen(path, i, j) { let s = 0; for (let k = i; k < j && k < path.length - 1; k++) s += hav(path[k], path[k + 1]) * 1000; return s; }
function bearing(a, b) {
  const r = x => x * Math.PI / 180, y = Math.sin(r(b.lng - a.lng)) * Math.cos(r(b.lat));
  const x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lng - a.lng));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// =====================================================================
//  NAVI – Abbiege-Hinweis oben, Ansage, Karte fährt mit
// =====================================================================
let wake = null;
function lockScreen() { try { navigator.wakeLock?.request('screen').then(l => { wake = l; }).catch(() => {}); } catch (e) { /* egal */ } }
function navStart() {
  const tg = target();
  if (!tg || tg.lat == null) return toast('Adresse zuerst prüfen');
  U.nav = true; U.follow = true; document.body.classList.add('nav');
  if (U.gps !== 'ok') { startGps(); toast('Warte auf GPS …'); }
  lockScreen(); haptic(15);
  updateRoute(true); renderAll();
  if (U.pos) MapX.follow(U.pos, U.pos.hd, true, pad());
  speak(tg.base ? 'Zurück zu Subito' : `Los. ${tg.street}`);
}
function navStop() {
  U.nav = false; U.home = false; U.follow = false; document.body.classList.remove('nav', 'free');
  try { wake?.release(); } catch (e) { /* egal */ } wake = null;
  try { speechSynthesis.cancel(); } catch (e) { /* egal */ }
  renderAll(); updateRoute(true); overview();
}
function navTick() {
  const R = U.route;
  if (!R || !R.path || !U.pos) return renderBanner();
  const path = R.path;
  const win = distToPath(U.pos, path, Math.max(0, R.prog - 3), R.prog + 60);
  if (win.d < 60) R.prog = Math.max(R.prog, win.idx);
  const left = pathLen(path, R.prog, path.length - 1);
  R.left = left; R.leftSec = R.dist > 0 ? R.dur * Math.min(1, left / R.dist) : R.dur;
  const k = R.stepIdx.findIndex((ix, i) => i > 0 && ix > R.prog);
  if (k > 0) {
    const st = R.steps[k], d = pathLen(path, R.prog, R.stepIdx[k]), nx = R.steps[k + 1];
    R.next = { ...st, d, k, then: nx && d < 300 && pathLen(path, R.stepIdx[k], R.stepIdx[k + 1]) < 120 ? nx : null };
    if (U.nav) {
      const fast = (U.pos.speed || 0) > 16;
      if (d < (fast ? 700 : 350) && d > 140 && !R.said[k + 'a']) { R.said[k + 'a'] = 1; speak(`In ${sayDist(d)} ${st.text}${st.street && st.man !== 'ROUNDABOUT' ? ' auf ' + st.street : ''}`); }
      if (d <= (fast ? 130 : 60) && !R.said[k + 'b']) { R.said[k + 'b'] = R.said[k + 'a'] = 1; speak(st.text + (R.next.then ? `, dann ${R.next.then.text}` : '')); }
    }
  } else R.next = { text: 'Ziel erreicht', man: 'ARRIVE', d: left, k: -1 };
  const tg = target(); if (tg && !tg.base) { U.eta[tg.id] = Date.now() + R.leftSec * 1000; chainEta(); }
  renderBanner(); renderCards(); renderTop();
}
const sayDist = d => d >= 1000 ? `${(d / 1000).toFixed(1).replace('.0', '').replace('.', ',')} Kilometern` : `${Math.max(50, Math.round(d / 50) * 50)} Metern`;
const MAN = m => {
  m = String(m || '');
  if (/ROUNDABOUT/.test(m)) return 'arrows-clockwise';
  if (/UTURN/.test(m)) return 'arrow-u-up-left';
  if (/ARRIVE/.test(m)) return 'flag-checkered';
  if (/SLIGHT_LEFT|SHARP_LEFT/.test(m)) return 'arrow-up-left';
  if (/SLIGHT_RIGHT|SHARP_RIGHT/.test(m)) return 'arrow-up-right';
  if (/LEFT/.test(m)) return 'arrow-bend-up-left';
  if (/RIGHT/.test(m)) return 'arrow-bend-up-right';
  return 'arrow-up';
};
function speak(t) {
  if (U.mute || !('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(t); u.lang = 'de-CH'; u.rate = 1.04;
    const vs = speechSynthesis.getVoices();
    const v = vs.find(x => /de-CH/i.test(x.lang)) || vs.find(x => /^de/i.test(x.lang)); if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) { /* ohne Ton */ }
}

// ---------- Ankunft ----------
function checkArrival(p) {
  const tg = target(); if (!tg || tg.lat == null) return;
  const d = hav(p, tg);
  if (tg.base) { if (U.nav && d < 0.08) { speak('Zurück bei Subito'); navStop(); } return; }
  if (!tg.arrived && d < 0.06) {
    tg.arrived = Date.now(); save(); haptic([40, 40, 40]);
    const c = collectOf(tg);
    if (U.nav) speak(['Angekommen', tg.floor ? floorTxt(tg.floor) : '', c > 0 ? `${fr(c).replace('.00', '')} Franken kassieren` : 'Schon bezahlt'].filter(Boolean).join('. '));
    renderAll();
  } else if (tg.arrived && d > 0.25 && !tg.done) { tg.arrived = null; save(); renderAll(); }
}

// ---------- Geliefert ----------
let undo = null;
function delivered(id) {
  const s = byId(id); if (!s) return;
  s.done = true; s.doneAt = Date.now(); s.arrived = null; save();
  haptic([20, 40, 60]); celebrate();
  undo = { id, sel: U.sel };
  const next = open().find(x => x.lat != null) || open()[0];
  U.sel = next ? next.id : null;
  toastUndo(next ? `Geliefert · noch ${open().length}` : 'Geliefert');
  if (next) {
    if (U.nav && next.lat == null) { navStop(); toast('Nächste Adresse zuerst prüfen', 3500); }
    else if (U.nav) setTimeout(() => speak(`Nächster Stopp: ${next.street}`), 900);
  } else {
    if (U.nav) { U.nav = false; document.body.classList.remove('nav', 'free'); try { wake?.release(); } catch (e) { /* egal */ } }
    U.follow = false;
    setTimeout(tourDone, 700);
  }
  U.route = null; renderAll(); updateRoute(true);
}
function toastUndo(msg) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span><button type="button" id="undoBtn">Rückgängig</button>`;
  t.classList.add('show', 'act'); clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show', 'act'), 5000);
  $('#undoBtn').onclick = () => {
    const s = undo && byId(undo.id); if (!s) return;
    s.done = false; s.doneAt = null; save(); U.sel = s.id; undo = null; closeSheet();
    t.classList.remove('show', 'act'); U.route = null; renderAll(); updateRoute(true);
  };
}
function celebrate() {
  const el = $('#yay'); el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
}
function tourDone() {
  const done = S.stops.filter(s => s.done && Date.now() - s.doneAt < 8 * 3600e3);
  const cash = done.reduce((a, s) => a + collectOf(s), 0);
  openSheet(`<div class="done-sheet">
    <div class="done-badge">${ic('check-fat', true)}</div>
    <h2>Tour fertig</h2>
    <p>${done.length} ${done.length === 1 ? 'Lieferung' : 'Lieferungen'}${cash > 0 ? ` · CHF ${fr(cash)} bar kassiert` : ''}</p>
    <button class="btn primary xl" type="button" data-a="home">${ic('house', true)} Zurück zu Subito</button>
    <button class="btn ghost" type="button" data-a="close">Schliessen</button>
  </div>`, 'done');
}

// =====================================================================
//  KARTE
// =====================================================================
function isNight() {
  const d = new Date(), h = d.getHours() + d.getMinutes() / 60, mo = d.getMonth();
  const rise = [8, 7.5, 7, 6.6, 6, 5.6, 5.8, 6.3, 7, 7.6, 7.4, 8][mo], set = [17.1, 17.8, 18.5, 20.1, 20.7, 21.2, 21.2, 20.6, 19.6, 18.6, 17.1, 16.8][mo];
  return h < rise || h > set + 0.4;
}
function themeFor() { const s = S.settings.style; return s === 'auto' ? (isNight() ? 'dunkel' : 'hell') : s; }
function applyTheme() {
  const t = themeFor(); U.theme = t;
  document.documentElement.classList.toggle('dark', t !== 'hell');
  $('meta[name=theme-color]').content = t !== 'hell' ? '#000000' : '#f2f2f7';
  if (U.mapReady) MapX.setStyle(t);
}
setInterval(() => { if (S.settings.style === 'auto' && themeFor() !== U.theme) applyTheme(); }, 60000);
function pad() {
  const H = innerHeight;
  const topEl = U.nav ? $('#banner') : $('#top');
  const top = (topEl?.getBoundingClientRect().bottom || 60) + 12;
  const dock = $('#dock').getBoundingClientRect();
  let bottom = Math.max(40, H - dock.top + 12);
  if (H - top - bottom < 160) bottom = Math.max(0, H - top - 160);
  return { top, bottom, left: 24, right: 24 };
}
// Fahrmodus: eigener Punkt im unteren Drittel, damit man weit nach vorne sieht
function drivePad() { const p = pad(); const v = innerHeight - p.top - p.bottom; return { ...p, top: p.top + v * .42 }; }
function overview() {
  const pts = open().filter(s => s.lat != null);
  if (U.pos) pts.push(U.pos);
  if (!pts.length) pts.push(SUBITO);
  MapX.fit(pts, pad());
}
function preview() {
  const tg = target(); if (!tg) return overview();
  const pts = [U.pos || SUBITO, tg, ...(U.route?.path || [])];
  MapX.fit(pts, pad());
}
async function initMap() {
  const t = themeFor(); U.theme = t; applyTheme();
  try {
    await MapX.init($('#map'), { lat: 46.85, lng: 8.4 }, t);
  } catch (e) { toast('Karte lädt nicht – Internet?', 4000); return; }
  U.mapReady = true;
  MapX.base(SUBITO);
  MapX.onDrag(() => {
    U.lastDrag = Date.now();
    if (U.follow) { U.follow = false; renderTop(); }
    if (U.nav && !U.pick) freeMap();
  });
  MapX.onClick(() => { if ($('#dock').classList.contains('peek')) return; });
  renderMarkers();
  // Einflug: Schweiz → Liefergebiet
  setTimeout(() => {
    const pts = open().filter(s => s.lat != null);
    if (pts.length) overview(); else MapX.flyIn(U.pos || SUBITO, 14.2);
  }, 350);
  updateRoute(true);
}
// Karte verschoben während der Fahrt → „Zentrieren“, nach 8 Sek. automatisch zurück
let freeT = null;
function freeMap() { document.body.classList.add('free'); clearTimeout(freeT); freeT = setTimeout(recenter, 8000); }
function recenter() {
  clearTimeout(freeT); document.body.classList.remove('free');
  if (U.pick) return;
  U.follow = true; renderTop();
  if (U.pos) MapX.follow(U.pos, U.pos.hd, U.nav, U.nav ? drivePad() : pad());
}
const _follow = MapX.follow;
MapX.follow = (p, hd, driving) => _follow(p, hd, driving, driving ? drivePad() : pad());

// =====================================================================
//  OBERFLÄCHE
// =====================================================================
function renderAll() { renderTop(); renderMarkers(); renderCards(); renderBanner(); }
function renderMarkers() { if (U.mapReady) MapX.stops(open(), target()?.id, selectStop); }

function renderTop() {
  const os = open(), last = os.length ? U.eta[os[os.length - 1].id] : null;
  const g = U.gps;
  $('#tourPill').innerHTML = `<span class="gdot ${g}"></span>
    <span class="tp-t"><b>${os.length ? `${os.length} ${os.length === 1 ? 'Stopp' : 'Stopps'}` : 'Subito'}</b>${os.length && last ? `<small>fertig ca. ${tm(last + SVC * 1000)}</small>` : g === 'denied' ? '<small>GPS aus – antippen</small>' : g === 'search' ? '<small>suche GPS …</small>' : '<small>Kurier</small>'}</span>
    ${ic('caret-down')}`;
  $('#btnLoc').classList.toggle('on', U.follow);
  $('#btnLoc').innerHTML = ic(U.follow ? 'navigation-arrow' : 'navigation-arrow', U.follow);
  $('#btnMute').innerHTML = ic(U.mute ? 'speaker-slash' : 'speaker-high', true);
  $('#btnStyle').innerHTML = ic(U.theme === 'luftbild' ? 'globe-hemisphere-west' : U.theme === 'dunkel' ? 'moon-stars' : 'map-trifold', true);
}

function foodHtml(items, cls = '') {
  if (!items?.length) return '';
  return `<div class="food ${cls}">${items.map(it => `<figure class="fi">
      <span class="fi-img">${it.img ? `<img src="${esc(it.img)}" alt="" loading="lazy" decoding="async">` : ic('bowl-food', true)}${it.q > 1 ? `<b>${it.q}×</b>` : ''}</span>
      <figcaption>${esc(it.n)}${it.opt ? `<small>${esc(it.opt)}</small>` : ''}</figcaption></figure>`).join('')}</div>`;
}
function payChip(s) {
  const c = collectOf(s);
  if (c > 0) return `<span class="chip cash">${ic(s.pay === 'karte' ? 'credit-card' : 'money', true)}CHF ${fr(c)}${s.pay === 'karte' ? ' Karte' : ''}</span>`;
  return `<span class="chip paid">${ic('check-circle', true)}Bezahlt</span>`;
}
function etaInfo(s, i) {
  const tg = target(), isT = tg && tg.id === s.id, R = U.route;
  const due = dueMs(s), eta = U.eta[s.id], late = due && eta ? Math.round((eta - due) / 60000) : 0;
  let big = '', small = '';
  if (isT && R && R.path) { big = fmtMin(R.leftSec ?? R.dur); small = fmtDist(R.left ?? R.dist); }
  else if (isT && R && R.loading) { big = '<span class="spin"></span>'; }
  else if (eta) { big = tm(eta); small = 'an'; }
  return { big, small, eta, due, late };
}
function cardHtml(s, i, mode) {
  const e = etaInfo(s, i), c = collectOf(s);
  const tags = (s.tags || []).map(t => `<span class="chip warn">${ic(t === 'Hund' ? 'dog' : t.startsWith('Klingel') ? 'bell-slash' : t === 'Hintereingang' ? 'door' : 'warning', true)}${esc(t.replace(' – anrufen', ''))}</span>`).join('');
  const meta = [s.name ? `<span>${ic('user', true)}${esc(s.name)}</span>` : '', s.floor ? `<span>${ic('stairs', true)}${esc(floorTxt(s.floor))}</span>` : '', s.time && e.due ? `<span class="${e.late > 0 ? 'red' : ''}">${ic('clock', true)}bis ${esc(s.time)}</span>` : ''].filter(Boolean);
  const arrived = !!s.arrived && mode !== 'list';
  const call = s.phone ? `<a class="btn round" href="tel:${esc(s.phone)}" aria-label="Anrufen">${ic('phone', true)}</a>` : '';
  if (mode === 'nav' && !arrived) {
    return `<article class="card navc" data-id="${s.id}">
      <div class="nv-top">
        <div class="nv-eta"><b>${e.big || '–'}</b><span>${e.small}${U.eta[s.id] ? ` · an ${tm(U.eta[s.id])}` : ''}</span></div>
        <button class="btn round end" type="button" data-a="stop" aria-label="Navi beenden">${ic('x')}</button>
      </div>
      <button class="nv-dest" type="button" data-a="expand">
        <span class="num">${i + 1}</span>
        <span class="nv-d"><b>${esc(s.street)}</b><small>${[s.name, floorTxt(s.floor)].filter(Boolean).map(esc).join(' · ') || esc(cityLine(s))}</small></span>
        ${payChip(s)}
      </button>
      <div class="nv-more">${s.note ? `<p class="note">${ic('chat-teardrop-text', true)}${esc(s.note)}</p>` : ''}${foodHtml(s.items)}
        <div class="row">${call}<button class="btn" type="button" data-a="done" data-id="${s.id}">${ic('check', true)} Geliefert</button></div></div>
    </article>`;
  }
  return `<article class="card ${arrived ? 'arrived' : ''} ${e.late > 0 ? 'late' : ''} ${s.check ? 'check' : ''}" data-id="${s.id}">
    ${arrived ? `<div class="arr-row"><div class="arr">${ic('map-pin-area', true)} Angekommen</div>${U.nav ? `<button class="btn round sm end" type="button" data-a="stop" aria-label="Navi beenden">${ic('x')}</button>` : ''}</div>` : ''}
    <header>
      <span class="num">${i + 1}</span>
      <div class="ttl" data-a="edit" data-id="${s.id}"><h2>${esc(s.street || 'Adresse fehlt')}</h2><p>${esc(cityLine(s))}</p></div>
      ${arrived ? '' : `<div class="eta"><b>${e.big}</b><small>${e.small}</small></div>`}
    </header>
    ${meta.length ? `<div class="meta">${meta.join('')}</div>` : ''}
    <div class="chips">${payChip(s)}${s.check ? `<button class="chip bad" type="button" data-a="edit" data-id="${s.id}">${ic('warning-circle', true)}Adresse prüfen</button>` : ''}${tags}</div>
    ${s.note ? `<p class="note">${ic('chat-teardrop-text', true)}${esc(s.note)}</p>` : ''}
    ${foodHtml(s.items)}
    <footer>
      ${call}
      <button class="btn round" type="button" data-a="edit" data-id="${s.id}" aria-label="Bearbeiten">${ic('pencil-simple', true)}</button>
      ${arrived
        ? `<button class="btn primary grow" type="button" data-a="done" data-id="${s.id}">${ic('check-fat', true)} Geliefert${c > 0 ? ` · ${fr(c)}` : ''}</button>`
        : `<button class="btn primary grow" type="button" data-a="go" data-id="${s.id}">${ic('navigation-arrow', true)} Los</button>
           <button class="btn round ok" type="button" data-a="done" data-id="${s.id}" aria-label="Geliefert">${ic('check', true)}</button>`}
    </footer>
  </article>`;
}
let cardsKey = '';
function renderCards() {
  const box = $('#cards'), os = open(), tg = target();
  document.body.classList.toggle('empty', !os.length && !U.home);
  if (U.home) {
    const R = U.route;
    const html = `<article class="card navc home"><div class="nv-top"><div class="nv-eta"><b>${R?.path ? fmtMin(R.leftSec ?? R.dur) : '<span class="spin"></span>'}</b><span>${R?.path ? fmtDist(R.left ?? R.dist) : ''} · zurück zu Subito</span></div>
      <button class="btn round end" type="button" data-a="stop" aria-label="Beenden">${ic('x')}</button></div></article>`;
    if (box._h !== html) { box.innerHTML = html; box._h = html; }
    return;
  }
  if (!os.length) {
    const html = `<article class="card empty-card">
      <div class="ec-ic">${ic('receipt', true)}</div>
      <h2>Keine Lieferungen</h2>
      <p>Fotografiere die Zettel. Die App liest Adresse, Essen und Betrag und plant die Tour.</p>
      <button class="btn primary xl" type="button" data-a="cam">${ic('camera', true)} Zettel fotografieren</button>
      <button class="btn ghost" type="button" data-a="add">${ic('keyboard', true)} Adresse eintippen</button>
    </article>`;
    if (box._h !== html) { box.innerHTML = html; box._h = html; box.classList.remove('multi'); box.firstElementChild.classList.add('enter'); cardsKey = ''; }
    return;
  }
  if (U.nav) {
    const i = os.indexOf(tg), html = cardHtml(tg, i, 'nav');
    if (box._h === html) return;
    const navKey = tg.id + (tg.arrived ? 'a' : '') + collectOf(tg) + (tg.street || '');
    const cur = box.querySelector('.navc');
    if (cur && box._nk === navKey) {          // nur Zeit/Distanz austauschen – kein Neuaufbau, kein Flackern
      const tmp = document.createElement('div'); tmp.innerHTML = html;
      const a = cur.querySelector('.nv-eta'), b = tmp.querySelector('.nv-eta');
      if (a && b) a.innerHTML = b.innerHTML;
      box._h = html; return;
    }
    const wasOpen = !!box.querySelector('.navc.open');
    box.innerHTML = html; box._h = html; box._nk = navKey; box.classList.remove('multi');
    box.firstElementChild?.classList.add('enter');
    if (wasOpen && cur && cur.dataset.id === tg.id) box.querySelector('.navc')?.classList.add('open');
    return;
  }
  box._nk = null;
  const html = os.map((s, i) => cardHtml(s, i, 'idle')).join('');
  const key = os.map(s => s.id).join();
  if (box._h === html) return;
  const sl = box.scrollLeft;
  box.innerHTML = html; box._h = html;
  if (key !== cardsKey) [...box.children].forEach(c => c.classList.add('enter'));
  box.classList.toggle('multi', os.length > 1);
  // ausgewählten Stopp zeigen
  const idx = Math.max(0, os.indexOf(tg));
  if (key !== cardsKey) { cardsKey = key; requestAnimationFrame(() => scrollToCard(idx, false)); }
  else box.scrollLeft = sl;
}
function scrollToCard(i, smooth = true) {
  const box = $('#cards'), el = box.children[i]; if (!el) return;
  box._prog = true;
  box.scrollTo({ left: el.offsetLeft - (box.clientWidth - el.clientWidth) / 2, behavior: smooth ? 'smooth' : 'instant' });
  setTimeout(() => { box._prog = false; }, smooth ? 500 : 50);
}
// Wischen zwischen den Stopps → Karte zeigt den Stopp
(() => {
  const box = $('#cards'); let t = null;
  box.addEventListener('scroll', () => {
    if (U.nav || box._prog) return;
    clearTimeout(t); t = setTimeout(() => {
      const mid = box.scrollLeft + box.clientWidth / 2;
      let best = 0, bd = Infinity;
      [...box.children].forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.clientWidth / 2 - mid); if (d < bd) { bd = d; best = i; } });
      const s = open()[best];
      if (s && s.id !== target()?.id) { U.sel = s.id; U.follow = false; haptic(6); renderMarkers(); renderTop(); updateRoute(true); if (s.lat != null) MapX.fit([U.pos || SUBITO, s], pad()); }
    }, 120);
  }, { passive: true });
})();
function selectStop(id) {
  if (U.nav) return;
  const os = open(), i = os.findIndex(s => s.id === id); if (i < 0) return;
  U.sel = id; U.follow = false; renderMarkers(); renderTop(); scrollToCard(i); updateRoute(true);
}

function renderBanner() {
  const el = $('#banner'), R = U.route, tg = target();
  const show = U.nav && R && R.next && !(tg && tg.arrived);
  el.classList.toggle('show', !!show);
  document.body.classList.toggle('arrived', !!(U.nav && tg && tg.arrived));
  if (!show) return;
  const n = R.next, soon = n.k !== -1 && n.d < 90;
  const html = `<div class="bn-main ${soon ? 'soon' : ''}">
      <span class="bn-ic">${ic(MAN(n.man), true)}${n.man === 'ROUNDABOUT' && n.exit ? `<b class="bn-exit">${n.exit}</b>` : ''}</span>
      <div class="bn-t"><b>${n.k === -1 ? 'Ziel' : fmtDist(n.d)}</b><span>${esc(n.street && n.man !== 'ARRIVE' ? n.street : n.text)}</span>${n.street && n.man !== 'ARRIVE' ? `<small>${esc(n.text)}</small>` : ''}</div>
    </div>
    ${n.then ? `<div class="bn-then">Dann ${ic(MAN(n.then.man), true)} ${esc(n.then.street || n.then.text)}</div>` : ''}`;
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}

// ---------- Klicks ----------
document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a, id = b.dataset.id;
  if (a === 'go') { if (id) U.sel = id; navStart(); }
  else if (a === 'stop') navStop();
  else if (a === 'done') delivered(id || target()?.id);
  else if (a === 'edit') editSheet(byId(id));
  else if (a === 'cam') { closeSheet(); openCamera(); }
  else if (a === 'add') editSheet(null);
  else if (a === 'mute') { U.mute = !U.mute; S.settings.voice = !U.mute; save(); if (U.mute) try { speechSynthesis.cancel(); } catch (x) { /* egal */ } renderTop(); renderCards(); }
  else if (a === 'expand') { b.closest('.navc').classList.toggle('open'); setTimeout(() => U.follow && U.pos && MapX.follow(U.pos, U.pos.hd, true), 350); }
  else if (a === 'close') closeSheet();
  else if (a === 'home') { closeSheet(); U.home = true; navStart(); }
});
$('#tourPill').addEventListener('click', () => { listSheet(); if (U.gps === 'denied') toast('GPS aus: Einstellungen → Datenschutz → Ortungsdienste → Safari-Websites', 4500); });
$('#btnLoc').addEventListener('click', () => {
  if (U.gps !== 'ok') { startGps(); return toast('Suche GPS …'); }
  if (U.follow) { U.follow = false; overview(); } else { U.follow = true; MapX.follow(U.pos, U.pos.hd, U.nav); }
  renderTop();
});
$('#btnStyle').addEventListener('click', () => {
  const order = ['auto', 'hell', 'dunkel', 'luftbild'], names = { auto: 'Karte: automatisch hell/dunkel', hell: 'Karte: hell', dunkel: 'Karte: Nacht', luftbild: 'Karte: Luftbild' };
  S.settings.style = order[(order.indexOf(S.settings.style) + 1) % order.length]; save();
  applyTheme(); renderTop(); toast(names[S.settings.style], 1600);
});
$('#btnMute').addEventListener('click', () => { U.mute = !U.mute; S.settings.voice = !U.mute; save(); renderTop(); renderCards(); toast(U.mute ? 'Ansagen aus' : 'Ansagen an', 1400); });
$('#recenter').addEventListener('click', recenter);
$('#fabCam').addEventListener('click', openCamera);

// =====================================================================
//  BLATT (Liste, Bearbeiten, Einstellungen)
// =====================================================================
function openSheet(html, cls = '') {
  const sh = $('#sheet');
  sh.className = 'sheet ' + cls; $('#sheetBody').innerHTML = html;
  sh.hidden = false; requestAnimationFrame(() => sh.classList.add('in'));
  document.body.classList.add('sheet-open');
}
function closeSheet() {
  const sh = $('#sheet'); if (sh.hidden) return;
  sh.classList.remove('in'); document.body.classList.remove('sheet-open');
  setTimeout(() => { if (!sh.classList.contains('in')) { sh.hidden = true; $('#sheetBody').innerHTML = ''; } }, 380);
}
$('#sheetBg').addEventListener('click', closeSheet);
// Blatt nach unten ziehen = schliessen
(() => {
  const p = $('#sheetPanel'); let y0 = null, dy = 0;
  p.addEventListener('pointerdown', e => { if (!e.target.closest('.grab, .sh-head') || e.target.closest('button')) return; y0 = e.clientY; dy = 0; p.style.transition = 'none'; });
  addEventListener('pointermove', e => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); p.style.transform = `translateY(${dy}px)`; }, { passive: true });
  const end = () => { if (y0 == null) return; p.style.transition = ''; p.style.transform = ''; if (dy > 90) closeSheet(); y0 = null; };
  addEventListener('pointerup', end); addEventListener('pointercancel', end);
})();

// ---------- Liste ----------
function listSheet() {
  const os = open(), done = S.stops.filter(s => s.done);
  const row = (s, i) => {
    const e = etaInfo(s, i);
    return `<li class="lr ${s.check ? 'check' : ''}" data-id="${s.id}">
      <span class="num">${i + 1}</span>
      <button class="lr-main" type="button" data-l="sel"><b>${esc(s.street || 'Adresse fehlt')}</b><small>${[s.name, cityLine(s)].filter(Boolean).map(esc).join(' · ')}</small>
        <span class="lr-chips">${payChip(s)}${s.check ? `<span class="chip bad">${ic('warning-circle', true)}prüfen</span>` : ''}${e.eta ? `<span class="chip">${ic('clock', true)}${tm(e.eta)}</span>` : ''}</span></button>
      ${i > 0 ? `<button class="btn round sm" type="button" data-l="first" aria-label="Als Nächstes">${ic('arrow-line-up')}</button>` : ''}
      <button class="btn round sm del" type="button" data-l="del" aria-label="Löschen">${ic('trash', true)}</button>
    </li>`;
  };
  openSheet(`<div class="grab"></div>
    <div class="sh-head"><h2>Tour</h2><button class="btn round" type="button" id="toSettings" aria-label="Einstellungen">${ic('gear-six', true)}</button><button class="btn round" type="button" data-a="close" aria-label="Schliessen">${ic('x')}</button></div>
    ${os.length ? `<ol class="list">${os.map(row).join('')}</ol>` : '<p class="muted center">Noch keine Lieferungen.</p>'}
    ${S.manual && os.length > 1 ? `<button class="btn ghost wide" type="button" id="autoSort">${ic('magic-wand', true)} Wieder automatisch sortieren</button>` : ''}
    <div class="two">
      <button class="btn primary" type="button" data-a="cam">${ic('camera', true)} Zettel</button>
      <button class="btn" type="button" data-a="add">${ic('plus', true)} Adresse</button>
    </div>
    ${done.length ? `<details class="donebox"><summary>${done.length} geliefert${(() => { const c = done.reduce((a, s) => a + collectOf(s), 0); return c ? ` · CHF ${fr(c)} kassiert` : ''; })()}</summary>
      <ul>${done.map(s => `<li><span>${esc(s.street)}</span><small>${tm(s.doneAt)}</small></li>`).join('')}</ul></details>` : ''}`, 'list');
  $('#toSettings').onclick = settingsSheet;
  const as = $('#autoSort'); if (as) as.onclick = () => { S.manual = false; save(); closeSheet(); resort(0); toast('Tour neu sortiert'); };
  $('#sheetBody').querySelector('.list')?.addEventListener('click', e => {
    const b = e.target.closest('[data-l]'); if (!b) return;
    const li = b.closest('.lr'), s = byId(li.dataset.id); if (!s) return;
    if (b.dataset.l === 'sel') { closeSheet(); U.sel = s.id; renderAll(); scrollToCard(open().indexOf(s)); updateRoute(true); }
    if (b.dataset.l === 'first') { S.stops = [s, ...S.stops.filter(x => x !== s)]; S.manual = true; save(); U.sel = s.id; sortTour().then(() => { renderAll(); updateRoute(true); }); listSheet(); }
    if (b.dataset.l === 'del') {
      if (!b.classList.contains('sure')) { b.classList.add('sure'); b.innerHTML = 'Löschen?'; setTimeout(() => { if (b.isConnected) { b.classList.remove('sure'); b.innerHTML = ic('trash', true); } }, 3000); return; }
      S.stops = S.stops.filter(x => x !== s); save(); U.route = null; renderAll(); updateRoute(true); listSheet();
    }
  });
}

// ---------- Bearbeiten / neue Adresse ----------
function editSheet(s) {
  const isNew = !s;
  const v = s || { name: '', street: '', plz: '', ort: '', phone: '', floor: '', pay: 'bar', amount: '', time: '', note: '' };
  openSheet(`<div class="grab"></div>
    <div class="sh-head"><h2>${isNew ? 'Neue Lieferung' : 'Lieferung'}</h2><button class="btn round" type="button" data-a="close" aria-label="Schliessen">${ic('x')}</button></div>
    ${s?.check ? `<p class="warnbox">${ic('warning-circle', true)} Adresse unsicher. Bitte prüfen: Vorschlag antippen oder Punkt auf der Karte setzen.</p>` : ''}
    <form id="ef" class="form" autocomplete="off">
      <label class="f addr"><span>Adresse</span><input name="q" value="${esc([v.street, cityLine(v)].filter(Boolean).join(', '))}" placeholder="Strasse Nr, Ort" enterkeyhint="search" autocapitalize="words"></label>
      <div id="hits" class="hits"></div>
      <div class="f2">
        <label class="f"><span>Name</span><input name="name" value="${esc(v.name)}" autocapitalize="words"></label>
        <label class="f"><span>Etage</span><input name="floor" value="${esc(v.floor)}" placeholder="z. B. 2"></label>
      </div>
      <div class="f2">
        <label class="f"><span>Telefon</span><input name="phone" value="${esc(v.phone)}" inputmode="tel"></label>
        <label class="f"><span>Bis Uhrzeit</span><input name="time" value="${esc(v.time)}" placeholder="19:30" inputmode="numeric"></label>
      </div>
      <div class="f2">
        <label class="f"><span>Betrag CHF</span><input name="amount" value="${v.amount !== '' && v.amount != null ? fr(s ? collectOf(s) || v.amount : v.amount) : ''}" inputmode="decimal"></label>
        <div class="f"><span>Bezahlung</span><div class="seg" id="paySeg">${['bar', 'karte', 'online'].map(p => `<button type="button" data-p="${p}" class="${v.pay === p ? 'on' : ''}">${{ bar: 'Bar', karte: 'Karte', online: 'Bezahlt' }[p]}</button>`).join('')}</div></div>
      </div>
      <label class="f"><span>Bemerkung</span><input name="note" value="${esc(v.note)}" placeholder="Code, Eingang, …"></label>
      ${s?.items?.length ? `<div class="f"><span>Bestellung</span>${foodHtml(s.items, 'wrap')}</div>` : ''}
      <div class="two">
        ${isNew ? '' : `<button class="btn" type="button" id="pickBtn">${ic('crosshair', true)} Punkt auf Karte</button>`}
        <button class="btn primary ${isNew ? 'wide' : ''}" type="submit">${ic('check', true)} ${isNew ? 'Hinzufügen' : 'Speichern'}</button>
      </div>
    </form>`, 'edit');
  const f = $('#ef'); let pay = v.pay || 'bar', chosen = null, ctl = null, t = null;
  $('#paySeg').onclick = e => { const b = e.target.closest('[data-p]'); if (!b) return; pay = b.dataset.p; $$('#paySeg button').forEach(x => x.classList.toggle('on', x === b)); };
  const q = f.q;
  const search = async () => {
    const val = q.value.trim(); ctl?.abort(); if (val.length < 3) { $('#hits').innerHTML = ''; return; }
    ctl = new AbortController();
    try {
      const hits = await swissSearch(val, 6, ctl.signal);
      $('#hits').innerHTML = hits.map((h, i) => `<button type="button" class="hit" data-i="${i}">${ic('map-pin', true)}<span><b>${esc(h.street)}</b><small>${esc(cityLine(h))}</small></span></button>`).join('');
      $('#hits').onclick = e => { const b = e.target.closest('.hit'); if (!b) return; chosen = hits[+b.dataset.i]; q.value = `${chosen.street}, ${cityLine(chosen)}`; $('#hits').innerHTML = ''; haptic(6); };
    } catch (e) { /* abgebrochen */ }
  };
  q.addEventListener('input', () => { chosen = null; clearTimeout(t); t = setTimeout(search, 220); });
  if (s?.check) search();
  if (isNew) setTimeout(() => q.focus(), 350);
  const pb = $('#pickBtn'); if (pb) pb.onclick = () => { closeSheet(); startPick(s); };
  f.onsubmit = async e => {
    e.preventDefault();
    const st = s || { id: uid(), created: Date.now(), done: false, items: [], tags: [], lat: null, lng: null };
    let addr = chosen;
    const qv = q.value.trim();
    if (!addr && qv && qv !== [v.street, cityLine(v)].filter(Boolean).join(', ')) {
      const m = qv.match(/^(.*?)(?:,\s*|\s+)(\d{4})\s+(.+)$/);
      const street = (m ? m[1] : qv.split(',')[0]).trim(), plz = m ? m[2] : '', ort = m ? m[3].trim() : (qv.split(',')[1] || '').trim();
      st.street = street; st.plz = plz; st.ort = matchOrt(ort, plz) || ort; st.lat = null;
    }
    if (addr) { st.street = addr.street; st.plz = addr.plz; st.ort = addr.ort; st.lat = addr.lat; st.lng = addr.lng; st.check = false; }
    if (!st.street) return toast('Adresse fehlt');
    Object.assign(st, { name: f.name.value.trim(), floor: f.floor.value.trim(), phone: f.phone.value.replace(/[^\d+]/g, ''),
      time: /^\d{1,2}[:.]\d{2}$/.test(f.time.value.trim()) ? f.time.value.trim().replace('.', ':').padStart(5, '0') : '', note: f.note.value.trim(), pay });
    const amt = parseFloat(f.amount.value.replace(',', '.'));
    if (!isNaN(amt)) { st.amount = amt; st.collect = pay === 'online' ? 0 : amt; } else if (isNew) { st.amount = 0; st.collect = null; }
    if (pay === 'online') st.collect = 0;
    if (isNew) S.stops.push(st);
    save(); closeSheet();
    if (st.lat == null) {
      toast('Suche Adresse …');
      const g = await geocode(st.street, st.plz, st.ort);
      if (g) { st.lat = g.lat; st.lng = g.lng; if (g.street) { st.street = g.street; st.plz = g.plz || st.plz; st.ort = g.ort || st.ort; } st.check = !!g.approx; }
      else st.check = true;
      save(); toast(st.check ? 'Adresse nicht genau gefunden – bitte prüfen' : '✓ Adresse gefunden');
    }
    U.route = null; renderAll(); resort(0);
  };
}

// ---------- Punkt auf der Karte setzen ----------
function startPick(s) {
  U.pick = s; U.follow = false; document.body.classList.add('picking');
  if (s.lat != null) MapX.fit([s], pad(), 600);
  $('#pickTitle').textContent = s.street || 'Adresse';
}
$('#pickCancel').addEventListener('click', () => { U.pick = null; document.body.classList.remove('picking'); });
$('#pickOk').addEventListener('click', () => {
  const s = U.pick; if (!s) return;
  const c = MapX.center(); s.lat = c.lat; s.lng = c.lng; s.check = false; save();
  U.pick = null; document.body.classList.remove('picking'); haptic(12); toast('✓ Punkt gespeichert');
  U.route = null; renderAll(); resort(0);
});

// ---------- Einstellungen ----------
function settingsSheet() {
  const ai = S.ai && S.ai.m === new Date().toISOString().slice(0, 7) ? S.ai : null;
  openSheet(`<div class="grab"></div>
    <div class="sh-head"><h2>Einstellungen</h2><button class="btn round" type="button" data-a="close" aria-label="Schliessen">${ic('x')}</button></div>
    <section class="group">
      <h3>${ic('sparkle', true)} Zettel lesen mit KI</h3>
      <p class="muted">${keys.claude ? (keys.claudeOk ? 'Aktiv: Claude liest die Zettel.' : 'Schlüssel eingetragen.') : 'Ohne Schlüssel liest das Handy selbst (weniger genau).'}${ai ? ` Diesen Monat: ${ai.n} Zettel, ca. CHF ${fr(ai.usd * 0.9)}.` : ''}</p>
      <label class="f"><span>Claude-Schlüssel</span><input id="kClaude" type="password" value="${esc(keys.claude || '')}" placeholder="sk-ant-…" autocomplete="off" spellcheck="false"></label>
      <div class="two"><button class="btn" type="button" id="kTest">Testen</button><button class="btn primary" type="button" id="kSave">Speichern</button></div>
    </section>
    <section class="group">
      <h3>${ic('speaker-high', true)} Navi</h3>
      <label class="tog"><span>Sprachansagen</span><input type="checkbox" id="sVoice" ${!U.mute ? 'checked' : ''}><i></i></label>
      <div class="f"><span>Karte</span><div class="seg" id="sStyle">${[['auto', 'Auto'], ['hell', 'Hell'], ['dunkel', 'Nacht'], ['luftbild', 'Luftbild']].map(([k, l]) => `<button type="button" data-s="${k}" class="${S.settings.style === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    </section>
    <section class="group">
      <h3>${ic('shield-check', true)} Daten</h3>
      <p class="muted">Alles bleibt nur auf diesem Handy. Gelieferte Stopps werden nach 8 Stunden automatisch gelöscht.</p>
      <button class="btn danger wide" type="button" id="wipe">${ic('trash', true)} Alle Lieferungen löschen</button>
    </section>
    <p class="muted center small">Subito Kurier ${VERSION}</p>`, 'settings');
  $('#kSave').onclick = () => { saveKeys({ claude: $('#kClaude').value.trim(), claudeOk: false }); toast('Gespeichert'); settingsSheet(); };
  $('#kTest').onclick = async () => { saveKeys({ claude: $('#kClaude').value.trim() }); $('#kTest').innerHTML = '<span class="spin"></span>'; toast(await testAiKey(), 3500); settingsSheet(); };
  $('#sVoice').onchange = e => { U.mute = !e.target.checked; S.settings.voice = !U.mute; save(); renderTop(); };
  $('#sStyle').onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; S.settings.style = b.dataset.s; save(); $$('#sStyle button').forEach(x => x.classList.toggle('on', x === b)); applyTheme(); renderTop(); };
  $('#wipe').onclick = e => {
    const b = e.currentTarget;
    if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Wirklich alles löschen? Nochmal tippen'; return; }
    S.stops = []; save(); if (U.nav) navStop(); U.route = null; MapX.line(null); closeSheet(); renderAll(); toast('Gelöscht');
  };
}

// =====================================================================
//  KAMERA – Zettel fotografieren (mehrere hintereinander)
// =====================================================================
const cam = { stream: null, track: null, torch: false, queue: [], busy: false, added: 0 };
async function openCamera() {
  if (cam.stream || cam.opening) return;
  cam.added = 0; $('#camList').innerHTML = ''; updCamDone(); $('#cam').classList.remove('nocam');
  if (!navigator.mediaDevices?.getUserMedia) return $('#camFile').click();
  cam.opening = true;
  try { cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false }); }
  catch (e) { cam.opening = false; $('#cam').hidden = false; $('#cam').classList.add('in', 'nocam'); toast('Kamera nicht erlaubt – Foto unten links wählen', 3500); return; }
  cam.opening = false;
  const v = $('#camVideo'); v.srcObject = cam.stream; await v.play().catch(() => {});
  cam.track = cam.stream.getVideoTracks()[0];
  try { $('#camTorch').hidden = !(cam.track.getCapabilities?.() || {}).torch; } catch (e) { $('#camTorch').hidden = true; }
  $('#cam').hidden = false; requestAnimationFrame(() => $('#cam').classList.add('in'));
  warmOcr();
}
function closeCamera() {
  if (cam.stream) cam.stream.getTracks().forEach(t => t.stop());
  cam.stream = null; cam.torch = false;
  $('#cam').classList.remove('in'); setTimeout(() => { $('#cam').hidden = true; }, 300);
  if (cam.added) { U.sel = null; cardsKey = ''; resort(cam.busy ? 1500 : 0); }
  renderAll();
}
function shoot() {
  const v = $('#camVideo'); if (!v.videoWidth) return;
  const box = v.getBoundingClientRect(), fr8 = $('.cam-frame').getBoundingClientRect();
  const sc = Math.max(box.width / v.videoWidth, box.height / v.videoHeight);
  const offX = (v.videoWidth * sc - box.width) / 2, offY = (v.videoHeight * sc - box.height) / 2;
  let sx = (fr8.left - box.left + offX) / sc, sy = (fr8.top - box.top + offY) / sc, sw = fr8.width / sc, sh = fr8.height / sc;
  sx -= sw * .05; sy -= sh * .05; sw *= 1.1; sh *= 1.1;
  sx = Math.max(0, sx); sy = Math.max(0, sy); sw = Math.min(v.videoWidth - sx, sw); sh = Math.min(v.videoHeight - sy, sh);
  const c = document.createElement('canvas'); c.width = Math.round(sw); c.height = Math.round(sh);
  c.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const fl = $('#camFlash'); fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
  haptic(20); enqueue(c);
}
function enqueue(img) {
  const li = document.createElement('li'); li.className = 'cr wait';
  let thumb = '';
  try { const t = document.createElement('canvas'), s = 96 / Math.max(img.width || 1, img.height || 1); t.width = img.width * s; t.height = img.height * s; t.getContext('2d').drawImage(img, 0, 0, t.width, t.height); thumb = t.toDataURL('image/jpeg', .6); } catch (e) { /* ohne */ }
  li.innerHTML = `<span class="cr-img" style="${thumb ? `background-image:url(${thumb})` : ''}"></span><span class="cr-t"><b>Lese Zettel …</b><small>${hasAi() ? 'KI liest' : 'Texterkennung'}</small></span><span class="cr-st"><span class="spin"></span></span>`;
  $('#camList').prepend(li);
  cam.queue.push({ img, li }); processQueue();
}
async function processQueue() {
  if (cam.busy) return; cam.busy = true;
  while (cam.queue.length) {
    const { img, li } = cam.queue.shift();
    const set = (cls, t, sm, st) => { li.className = 'cr ' + cls; li.querySelector('.cr-t').innerHTML = `<b>${t}</b><small>${sm}</small>`; li.querySelector('.cr-st').innerHTML = st; };
    try {
      const p = await readSlip(img);
      if (!p.isOrder) { set('bad', 'Kein Zettel erkannt', 'Nochmal fotografieren', ic('x-circle', true)); continue; }
      if (S.stops.some(s => !s.done && ((p.ref && s.ref === p.ref) || (p.street && norm(s.street) === norm(p.street) && (s.time || '') === (p.time || ''))))) { set('dup', esc(p.street), 'Schon in der Tour', ic('copy', true)); continue; }
      const st = await addFromSlip(p);
      cam.added++; updCamDone();
      set(st.check ? 'warn' : 'ok', esc(st.street || 'Adresse fehlt'), esc([st.name, cityLine(st), collectOf(st) > 0 ? `CHF ${fr(collectOf(st))}` : 'bezahlt'].filter(Boolean).join(' · ')), st.check ? ic('warning-circle', true) : ic('check-circle', true));
      if (st.check) { li.onclick = () => { closeCamera(); editSheet(st); }; li.querySelector('small').textContent = 'Adresse prüfen – antippen'; }
      renderAll();
    } catch (e) { set('bad', 'Nicht lesbar', 'Nochmal fotografieren', ic('x-circle', true)); }
  }
  cam.busy = false;
  if ($('#cam').hidden && cam.added) resort(0);
}
async function addFromSlip(p) {
  const st = { id: uid(), created: Date.now(), done: false,
    name: p.name || '', street: p.street || '', plz: p.plz || '', ort: p.ort || '', phone: p.phone || '',
    floor: p.etage && p.etage !== '0' ? p.etage : (p.etage || ''), pay: p.pay || 'bar', amount: +(p.total || p.amount) || 0,
    collect: p.toPay !== '' && p.toPay != null ? +p.toPay : null, time: p.time || '', items: p.items || [], note: p.remark || '', tags: p.tags || [],
    ref: p.ref || '', lat: null, lng: null, check: (p.unsure || []).some(f => ['street', 'house_number', 'plz', 'ort'].includes(f)) };
  if (st.pay === 'online') st.collect = 0;
  S.stops.push(st); save();
  if (st.street) {
    const g = await geocode(st.street, st.plz, st.ort);
    if (g) { st.lat = g.lat; st.lng = g.lng; if (g.street) { st.street = g.street; st.plz = g.plz || st.plz; st.ort = g.ort || st.ort; } if (g.approx || !g.street) st.check = true; }
    else st.check = true;
  } else st.check = true;
  save();
  return st;
}
function updCamDone() { $('#camDone').innerHTML = cam.added ? `Fertig <b>${cam.added}</b>` : 'Fertig'; }
function warmOcr() {
  if (ocrWorker || !navigator.onLine || hasAi()) return;
  (async () => { try { if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'); if (!ocrWorker) { ocrWorker = Tesseract.createWorker('deu'); ocrWorker.catch(() => { ocrWorker = null; }); } } catch (e) { /* später */ } })();
}
async function fileToImg(f) { try { return await createImageBitmap(f); } catch (e) { return f; } }
$('#camShot').addEventListener('click', shoot);
$('#camClose').addEventListener('click', closeCamera);
$('#camDone').addEventListener('click', closeCamera);
$('#camTorch').addEventListener('click', async () => {
  cam.torch = !cam.torch;
  try { await cam.track.applyConstraints({ advanced: [{ torch: cam.torch }] }); $('#camTorch').classList.toggle('on', cam.torch); } catch (e) { toast('Licht geht nicht'); }
});
$('#camLib').addEventListener('change', async e => { for (const f of [...e.target.files]) enqueue(await fileToImg(f)); e.target.value = ''; });
$('#camFile').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
  $('#cam').hidden = false; $('#cam').classList.add('in', 'nocam');
  for (const f of files) enqueue(await fileToImg(f));
});

// =====================================================================
//  START
// =====================================================================
function start() {
  U.mute = !S.settings.voice;
  renderTop(); renderCards();
  initMap();
  startGps();
  if (open().length && !S.manual) resort(1200);
  setTimeout(() => { $('#splash').classList.add('out'); setTimeout(() => $('#splash').remove(), 700); }, 450);
  addEventListener('resize', () => { MapX.resize(); });
  const dock = $('#dock');
  new ResizeObserver(() => document.documentElement.style.setProperty('--dock-h', Math.round(dock.getBoundingClientRect().height) + 'px')).observe(dock);
  addEventListener('online', () => updateRoute(true));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  setInterval(() => { if (!U.nav) renderCards(); }, 30000);
}
start();

'use strict';
// =====================================================================
//  SUBITO KURIER v2 – Grunddaten & kleine Helfer
//  Alle Kundendaten bleiben nur auf diesem Handy (localStorage).
// =====================================================================
const SUBITO = { name: 'Subito Pizzakurier', street: 'Kantonstrasse 24', plz: '7302', ort: 'Landquart', phone: '0813222020', lat: 46.96799, lng: 9.56295 };
// Liefergebiet (für Zettel lesen & Adresssuche)
const ORTE = {
  'Landquart': 20, 'Landquart Fabriken': 20, 'Zizers': 20, 'Igis': 20, 'Malans': 20,
  'Seewis Pardisla': 20, 'Seewis-Schmitten': 20, 'Grüsch': 20, 'Mastrils': 20, 'Maienfeld': 20,
  'Jenins': 20, 'Trimmis': 20, 'Untervaz': 20, 'Schiers': 20, 'Fläsch': 20, 'Bad Ragaz': 20,
  'Seewis Dorf': 30, 'Fanas': 30, 'Pfäfers': 30,
  'Valzeina': 50, 'Pragg-Jenaz': 50, 'Jenaz': 50, 'Valens': 50,
  'Chur': 70, 'Fideris': 90, 'Sargans': 90, 'Küblis': 100
};

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = n => (Math.round((+n || 0) * 100) / 100).toFixed(2);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const enc = encodeURIComponent;
const tm = t => new Date(t).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
const ic = (name, fill) => `<i class="${fill ? 'ph-fill' : 'ph-bold'} ph-${name}" aria-hidden="true"></i>`;
function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/strasse\b/g, 'str').replace(/str\./g, 'str')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
function hav(a, b) {
  const R = 6371, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Laden fehlgeschlagen')); document.head.appendChild(s); });
}
const haptic = (p = 10) => { try { navigator.vibrate?.(p); } catch (e) { /* iPhone kann das nicht */ } };
function toast(msg, ms = 2600) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.classList.remove('act'); t.classList.add('show');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms);
}
const fmtDist = d => d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(d / 10) * 10)} m`;
const fmtMin = s => { const m = Math.max(1, Math.round(s / 60)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };

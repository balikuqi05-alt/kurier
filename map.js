'use strict';
// =====================================================================
//  KARTE – swisstopo (gratis): Strassenkarte mit Hausnummern & Geschäften,
//  Nachtkarte (automatisch abends) und Luftbild. MapLibre zeichnet.
// =====================================================================
window.MapX = (() => {
  const E = {};
  const URLS = {
    hell: 'https://vectortiles.geo.admin.ch/styles/ch.swisstopo.basemap.vt/style.json',
    luftbild: 'https://vectortiles.geo.admin.ch/styles/ch.swisstopo.imagerybasemap.vt/style.json'
  };
  let m = null, styleName = null, path = null, shownEnd = null, anim = 0, me = null, mode = 'free';
  const cache = {}, marks = new Map();

  function need() {
    if (window.maplibregl) return Promise.resolve();
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css'; document.head.appendChild(css);
    return loadScript('https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js');
  }

  // ---------- Nachtkarte: Farben der Tageskarte umrechnen ----------
  function parse(s) {
    if (typeof s !== 'string') return null;
    let m2 = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m2) { let h = m2[1]; if (h.length === 3) h = h.split('').map(c => c + c).join(''); return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 }; }
    m2 = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/i);
    if (m2) return { r: +m2[1], g: +m2[2], b: +m2[3], a: m2[4] != null ? +m2[4] : 1 };
    m2 = s.match(/^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*(?:,\s*([\d.]+))?\s*\)$/i);
    if (m2) return { h: +m2[1], s: +m2[2] / 100, l: +m2[3] / 100, a: m2[4] != null ? +m2[4] : 1 };
    return null;
  }
  function toHsl(c) {
    if (c.h != null) return c;
    const r = c.r / 255, g = c.g / 255, b = c.b / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (mx !== mn) {
      const d = mx - mn; s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60;
    }
    return { h, s, l, a: c.a };
  }
  const hsl = (h, s, l, a) => `hsla(${h.toFixed(0)}, ${(s * 100).toFixed(0)}%, ${(Math.max(0, Math.min(1, l)) * 100).toFixed(0)}%, ${a})`;
  function walk(v, f) {
    if (typeof v === 'string') { const c = parse(v); return c ? f(toHsl(c)) : v; }
    if (Array.isArray(v)) return v.map(x => walk(x, f));
    if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = walk(v[k], f); return o; }
    return v;
  }
  function darken(s) {
    for (const L of s.layers) {
      const p = L.paint; if (!p) continue;
      const sl = L['source-layer'] || '';
      const road = sl === 'transportation' && L.type === 'line';
      for (const k of Object.keys(p)) {
        if (!/color/.test(k)) continue;
        p[k] = walk(p[k], c => {
          if (/halo/.test(k)) return hsl(c.h, c.s * .4, .08, Math.min(1, c.a));
          if (/text/.test(k)) return hsl(c.h, c.s * .55, Math.max(.62, 1 - c.l * .9), c.a);
          if (road) return hsl(c.h, c.s * .45, .23 + c.l * .21, c.a);
          if (sl === 'building') return hsl(220, .06, .19, c.a);
          if (/water/.test(sl)) return hsl(c.h, c.s * .55, .16, c.a);
          return hsl(c.h, c.s * .5, .075 + (1 - c.l) * .42, c.a);
        });
      }
      if (L.type === 'background') p['background-color'] = '#121417';
      if (sl === 'hillshade' || sl === 'hachure') { p['fill-opacity'] = .18; }
    }
    return s;
  }
  async function getStyle(name) {
    const base = name === 'luftbild' ? 'luftbild' : 'hell';
    if (!cache[base]) cache[base] = await (await fetch(URLS[base])).json();
    const s = structuredClone(cache[base]);
    return name === 'dunkel' ? darken(s) : s;
  }

  // Hausnummern auf dem Luftbild (OpenStreetMap)
  function addHousenumbers() {
    if (styleName !== 'luftbild' || m.getSource('osm')) return;
    try {
      m.addSource('osm', { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap' });
      m.addLayer({ id: 'hnr', type: 'symbol', source: 'osm', 'source-layer': 'housenumber', minzoom: 17,
        layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Frutiger Neue Condensed Bold'], 'text-size': 12 },
        paint: { 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,.85)', 'text-halo-width': 1.6 } });
    } catch (e) { /* optional */ }
  }
  function addRouteLayers() {
    if (m.getSource('route')) return;
    m.addSource('route', { type: 'geojson', data: geo(null), lineMetrics: true });
    const before = m.getLayer('housenumber') ? 'housenumber' : undefined;
    m.addLayer({ id: 'rt-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#0A4FB8', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 6, 17, 15, 19, 22] } }, before);
    m.addLayer({ id: 'rt-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 3.5, 17, 10, 19, 15],
        'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#2E9BFF', 1, '#0A84FF'] } }, before);
  }

  E.init = async (el, center, name) => {
    await need();
    styleName = name;
    m = E.map = new maplibregl.Map({
      container: el, style: await getStyle(name), center: [center.lng, center.lat], zoom: 9.2, pitch: 0, bearing: 0,
      maxPitch: 70, minZoom: 7.5, attributionControl: { compact: true }, fadeDuration: 200, dragRotate: true, pitchWithRotate: false
    });
    m.touchZoomRotate.disableRotation();
    m.on('style.load', () => { addRouteLayers(); addHousenumbers(); shownEnd = null; E.line(path, true); });
    m.on('dragstart', () => { mode = 'free'; E._drag?.(); });
    m.on('click', e => { if (!e.originalEvent.target.closest('.mk')) E._click?.({ lat: e.lngLat.lat, lng: e.lngLat.lng }); });
    await new Promise(r => m.once('load', r));
  };
  E.setStyle = async name => {
    if (!m || name === styleName) return;
    styleName = name;
    m.setStyle(await getStyle(name), { diff: false });
  };
  E.style = () => styleName;
  E.onDrag = cb => { E._drag = cb; };
  E.onClick = cb => { E._click = cb; };
  E.center = () => { const el = m.getContainer(), c = m.unproject([el.clientWidth / 2, el.clientHeight / 2]); return { lat: c.lat, lng: c.lng }; };   // Bildschirmmitte (dort ist das Kreuz)

  // ---------- Stopps als nummerierte Punkte ----------
  E.stops = (list, selId, onTap) => {
    if (!m) return;
    const keep = new Set();
    list.forEach((s, i) => {
      if (s.lat == null) return;
      keep.add(s.id);
      let mk = marks.get(s.id);
      if (!mk) {
        const wrap = document.createElement('div'); wrap.className = 'mk';
        wrap.innerHTML = '<div class="pin drop"><span></span></div>';
        wrap.addEventListener('click', e => { e.stopPropagation(); onTap(s.id); });
        mk = new maplibregl.Marker({ element: wrap, anchor: 'bottom' }).setLngLat([s.lng, s.lat]).addTo(m);
        marks.set(s.id, mk);
      }
      mk.setLngLat([s.lng, s.lat]);
      const el = mk.getElement(), pin = el.firstChild;
      pin.firstChild.textContent = i + 1;
      pin.classList.toggle('sel', s.id === selId);
      pin.classList.toggle('warn', !!s.check);
      el.style.zIndex = s.id === selId ? 5 : 1;
    });
    for (const [id, mk] of marks) if (!keep.has(id)) { mk.remove(); marks.delete(id); }
  };
  E.base = p => {
    if (!m || E._base) return;
    const el = document.createElement('div'); el.className = 'mk-base'; el.innerHTML = '<img src="subito-logo.png" alt="">';
    E._base = new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(m);
  };

  // ---------- Ich (blauer Punkt mit Blickrichtung) ----------
  E.me = (p, hd) => {
    if (!m) return;
    if (!me) {
      const el = document.createElement('div'); el.className = 'me'; el.innerHTML = '<span class="me-cone"></span><span class="me-halo"></span><span class="me-dot"></span>';
      me = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([p.lng, p.lat]).addTo(m);
    } else me.setLngLat([p.lng, p.lat]);
    const el = me.getElement();
    if (hd != null && !isNaN(hd)) { el.classList.add('dir'); el.style.setProperty('--hd', hd + 'deg'); }
    el.classList.toggle('weak', (p.acc || 0) > 60);
  };

  // ---------- Route (zeichnet sich beim ersten Mal von Start zu Ziel) ----------
  const geo = pts => pts && pts.length > 1 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.map(p => [p.lng, p.lat]) } } : { type: 'FeatureCollection', features: [] };
  E.line = (pts, noAnim) => {
    path = pts;
    if (!m || !m.getSource('route')) return;
    const src = m.getSource('route');
    cancelAnimationFrame(anim);
    const end = pts && pts[pts.length - 1];
    const isNew = end && (!shownEnd || hav(shownEnd, end) > 0.03);
    shownEnd = end || null;
    if (!pts || !isNew || noAnim || matchMedia('(prefers-reduced-motion: reduce)').matches) { src.setData(geo(pts)); return; }
    const t0 = performance.now(), D = 650, n = pts.length;
    const step = now => {
      const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3);
      src.setData(geo(pts.slice(0, Math.max(2, Math.ceil(n * e)))));
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  };

  // ---------- Kamera ----------
  E.fit = (pts, pad, dur = 900) => {
    if (!m || !pts?.length) return;
    const ok = pts.filter(p => p && p.lat != null); if (!ok.length) return;
    mode = 'free';
    if (ok.length === 1) { m.easeTo({ center: [ok[0].lng, ok[0].lat], zoom: 16, pitch: 0, bearing: 0, padding: pad, duration: dur }); return; }
    const bb = ok.reduce((b, p) => b.extend([p.lng, p.lat]), new maplibregl.LngLatBounds([ok[0].lng, ok[0].lat], [ok[0].lng, ok[0].lat]));
    m.fitBounds(bb, { padding: pad, pitch: 0, bearing: 0, maxZoom: 16.5, duration: dur });
  };
  E.flyIn = (p, z) => m && m.flyTo({ center: [p.lng, p.lat], zoom: z, duration: 2200, curve: 1.6, essential: true });
  E.follow = (p, hd, driving, pad) => {
    if (!m) return;
    const first = mode !== (driving ? 'drive' : 'follow');
    mode = driving ? 'drive' : 'follow';
    const sp = p.speed || 0;
    m.easeTo({
      center: [p.lng, p.lat], padding: pad,
      zoom: driving ? (sp > 22 ? 15.6 : sp > 13 ? 16.3 : 17) : Math.max(m.getZoom(), 16),
      pitch: driving ? 58 : 0, bearing: driving ? (hd || 0) : 0,
      duration: first ? 1200 : 950, easing: first ? undefined : t => t
    });
  };
  E.mode = () => mode;
  E.resize = () => m && m.resize();
  return E;
})();

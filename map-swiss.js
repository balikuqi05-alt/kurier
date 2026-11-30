// =====================================================================
//  KARTEN-MOTOR: swisstopo-Luftbild (gratis, aktuell) + Geschäfte & Hausnummern (OpenStreetMap)
//  Route kommt von OSRM (gratis).
// =====================================================================
window.SWISSMAP = (() => {
  const E = { name: 'swiss' };
  const STYLE = 'https://vectortiles.geo.admin.ch/styles/ch.swisstopo.imagerybasemap.vt/style.json';
  let m = null, me = null, path = null, shown = null, mode = 'overview', drawAnim = 0;
  const seen = new Set();   // Pins, die schon da waren (nur neue fallen animiert herunter)

  function need() {
    if (window.maplibregl) return Promise.resolve();
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css'; document.head.appendChild(css);
    return loadScript('https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js');
  }

  // Geschäfte, Restaurants & Hausnummern auf dem Luftbild (wie bei search.ch)
  const FOOD = ['restaurant', 'fast_food', 'cafe', 'bar', 'beer', 'ice_cream', 'bakery'];
  const SHOP = ['shop', 'grocery', 'supermarket', 'convenience', 'clothing_store', 'alcohol_shop', 'butcher', 'hairdresser', 'pharmacy', 'bank', 'fuel', 'lodging', 'post', 'kiosk'];
  function addPlaces() {
    try {
      if (m.getSource('osm')) return;
      m.addSource('osm', { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '© OpenStreetMap' });
      const halo = { 'text-color': '#fff', 'text-halo-color': 'rgba(20,33,15,.92)', 'text-halo-width': 1.6 };
      m.addLayer({ id: 'hnr', type: 'symbol', source: 'osm', 'source-layer': 'housenumber', minzoom: 17.3,
        layout: { 'text-field': ['get', 'housenumber'], 'text-font': ['Frutiger Neue Condensed Bold'], 'text-size': 12, 'text-allow-overlap': false, 'text-padding': 1 },
        paint: { 'text-color': '#E9FFD9', 'text-halo-color': 'rgba(20,33,15,.95)', 'text-halo-width': 1.8 } });
      const cls = ['match', ['get', 'class'], FOOD, '#FF9A4D', SHOP, '#8DDD58', '#ffffff'];
      const flt = ['all', ['has', 'name'], ['match', ['get', 'class'], [...FOOD, ...SHOP], true, false]];
      m.addLayer({ id: 'poi-dot', type: 'circle', source: 'osm', 'source-layer': 'poi', minzoom: 15.5, filter: flt,
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15.5, 3, 18, 5.5], 'circle-color': cls, 'circle-stroke-color': '#14210F', 'circle-stroke-width': 1.5,
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16, 1], 'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16, 1] } });
      m.addLayer({ id: 'poi-txt', type: 'symbol', source: 'osm', 'source-layer': 'poi', minzoom: 16, filter: flt,
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Frutiger Neue Condensed Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 16, 11, 19, 13.5],
          'text-anchor': 'top', 'text-offset': [0, 0.6], 'text-max-width': 9, 'text-optional': true, 'symbol-sort-key': ['get', 'rank'] },
        paint: { ...halo, 'text-opacity': ['interpolate', ['linear'], ['zoom'], 16, 0, 16.4, 1] } });
      // Geschäft antippen → Name + „Hinfahren“
      ['poi-dot', 'poi-txt'].forEach(id => {
        m.on('click', id, e => {
          const f = e.features?.[0]; if (!f || pick) return;
          const [lng, lat] = f.geometry.coordinates, name = f.properties.name || '';
          new maplibregl.Popup({ offset: 12, closeButton: false, maxWidth: '240px' }).setLngLat([lng, lat])
            .setHTML(`<b>${esc(name)}</b><div class="pop-btns"><button class="btn sm primary" type="button" data-navpt="${lat},${lng},${esc(name)}">Hinfahren</button></div>`).addTo(m);
        });
        m.on('mouseenter', id, () => { m.getCanvas().style.cursor = 'pointer'; });
        m.on('mouseleave', id, () => { m.getCanvas().style.cursor = ''; });
      });
    } catch (e) { /* Zusatz-Ebene ist optional */ }
  }

  E.init = async (el, c) => {
    await need();
    m = E.map = new maplibregl.Map({ container: el, style: STYLE, center: [c.lng, c.lat], zoom: 15.5, pitch: 0, bearing: 0, maxPitch: 70, minZoom: 7.5, attributionControl: { compact: true }, fadeDuration: 250 });
    m.on('style.load', () => { addPlaces(); shown = null; E.line(path); });
  };

  // Marker: Hülle (MapLibre bewegt sie) + innerer Pin (den animieren wir)
  E.marker = (p, cls, inner, html) => {
    const wrap = document.createElement('div'); wrap.className = 'mk' + (/now/.test(cls) ? ' mk-now' : '');
    const key = cls.replace(/ now| late/g, '') + inner + p.lat.toFixed(5) + p.lng.toFixed(5);
    const el = document.createElement('div'); el.className = 'pin ' + cls + (seen.has(key) ? '' : ' drop'); el.innerHTML = inner;
    seen.add(key); wrap.appendChild(el);
    const mk = new maplibregl.Marker({ element: wrap }).setLngLat([p.lng, p.lat]);
    if (html) mk.setPopup(new maplibregl.Popup({ offset: 22, closeButton: false, maxWidth: '260px' }).setHTML(html));
    return mk.addTo(m);
  };
  E.me = (p) => {
    if (!m) return;
    if (!me) {
      const el = document.createElement('div'); el.className = 'me-dot'; el.innerHTML = '<span class="me-ring"></span><span class="me-cone"></span><span class="me-core"></span>';
      me = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([p.lng, p.lat]).addTo(m);
    } else me.setLngLat([p.lng, p.lat]);
    if (p.hd != null && !isNaN(p.hd)) { const el = me.getElement(); el.classList.add('dir'); el.style.setProperty('--hd', p.hd + 'deg'); }
  };

  // Route: neue Route „zeichnet“ sich vom Start zum Ziel (0.7 s), Updates ohne Animation
  const geo = pts => pts ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.map(p => [p.lng, p.lat]) } } : { type: 'FeatureCollection', features: [] };
  function ensureLayers(data) {
    if (m.getSource('route')) return true;
    m.addSource('route', { type: 'geojson', data, lineMetrics: true });
    m.addLayer({ id: 'route-glow', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#8DDD58', 'line-width': 18, 'line-opacity': .22, 'line-blur': 6 } });
    m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#14210F', 'line-width': 10, 'line-opacity': .9 } });
    m.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-width': 6, 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#C9F5A8', 1, '#8DDD58'] } });
    return false;
  }
  E.line = (pts) => {
    path = pts;
    if (!m) return;
    if (!m.getStyle() || !m.style?._loaded) { if (!E._wait) { E._wait = true; m.once('idle', () => { E._wait = false; E.line(path); }); } return; }
    try {
      const existed = ensureLayers(geo(null));
      const src = m.getSource('route');
      cancelAnimationFrame(drawAnim);
      const isNew = pts && (!shown || hav(shown[shown.length - 1], pts[pts.length - 1]) > 0.03);
      shown = pts;
      if (!pts || !isNew || !existed || matchMedia('(prefers-reduced-motion: reduce)').matches) { src.setData(geo(pts)); return; }
      const t0 = performance.now(), D = 700, n = pts.length;
      const step = now => {
        const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3), upto = Math.max(2, Math.ceil(n * e));
        src.setData(geo(pts.slice(0, upto)));
        if (k < 1) drawAnim = requestAnimationFrame(step);
      };
      drawAnim = requestAnimationFrame(step);
    } catch (e) { m.once('idle', () => E.line(path)); }
  };
  E.fit = (pts, pad) => {
    if (!m || !pts?.length) return;
    const bb = pts.reduce((b, p) => b.extend([p.lng, p.lat]), new maplibregl.LngLatBounds([pts[0].lng, pts[0].lat], [pts[0].lng, pts[0].lat]));
    m.stop(); m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); mode = 'overview';
    m.fitBounds(bb, { padding: pad, pitch: 0, bearing: 0, maxZoom: 17, duration: 1100, essential: true });
  };
  E.fly = (p, z) => { if (m) { m.stop(); m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); m.flyTo({ center: [p.lng, p.lat], zoom: z || 17, pitch: 0, bearing: 0, duration: 900 }); } mode = 'overview'; };
  E.overview = () => { if (m && mode !== 'overview') { mode = 'overview'; m.stop(); m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); m.easeTo({ pitch: 0, bearing: 0, duration: 600 }); } };
  E.follow = (p, hd, driving) => {
    if (!m) return;
    const first = driving && mode !== 'drive';
    mode = driving ? 'drive' : 'follow';
    m.easeTo({ center: [p.lng, p.lat], zoom: driving ? ((p.speed || 0) > 16 ? 16.5 : 17) : Math.max(m.getZoom(), 17), pitch: driving ? 55 : 0, bearing: driving ? hd || 0 : 0,
      padding: (() => { const a = viewArea(), v = a.H - a.top - a.bottom; return driving ? { top: a.top + v * 0.4, bottom: a.bottom, left: 0, right: 0 } : { top: a.top, bottom: a.bottom, left: 0, right: 0 }; })(),
      duration: first ? 1400 : 800 });
  };
  E.onClick = cb => m.on('click', e => cb({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
  E.onDrag = cb => m.on('dragstart', cb);
  return E;
})();

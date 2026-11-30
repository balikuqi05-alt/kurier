// =====================================================================
//  KARTEN-MOTOR: swisstopo (gratis, aktuelles Luftbild, 3D) – wenn kein Google-Schlüssel da ist.
//  Route kommt dann von OSRM (gratis, ohne Live-Verkehr).
// =====================================================================
window.SWISSMAP = (() => {
  const E = { name: 'swiss' };
  const STYLE = 'https://vectortiles.geo.admin.ch/styles/ch.swisstopo.imagerybasemap.vt/style.json';
  let m = null, me = null, path = null, mode = 'overview';

  function need() {
    if (window.maplibregl) return Promise.resolve();
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css'; document.head.appendChild(css);
    return loadScript('https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js');
  }
  E.init = async (el, c) => {
    await need();
    m = E.map = new maplibregl.Map({ container: el, style: STYLE, center: [c.lng, c.lat], zoom: 15.5, pitch: 45, bearing: 0, maxPitch: 75, minZoom: 7.5, attributionControl: { compact: true } });
    m.on('style.load', () => {
      // kein 3D-Gelände: verfälscht Zoom/Punkte (Landquart ist flach, bringt nichts)
      E.line(path);
    });
  };
  E.marker = (p, cls, inner, html) => {
    const el = document.createElement('div'); el.className = 'pin ' + cls; el.innerHTML = inner;
    const mk = new maplibregl.Marker({ element: el }).setLngLat([p.lng, p.lat]);
    if (html) mk.setPopup(new maplibregl.Popup({ offset: 20, closeButton: false, maxWidth: '260px' }).setHTML(html));
    return mk.addTo(m);
  };
  E.me = (p) => {
    if (!m) return;
    if (!me) {
      const el = document.createElement('div'); el.className = 'me-dot'; el.innerHTML = '<span class="me-cone"></span><span class="me-core"></span>';
      me = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([p.lng, p.lat]).addTo(m);
    } else me.setLngLat([p.lng, p.lat]);
    if (p.hd != null && !isNaN(p.hd)) { const el = me.getElement(); el.classList.add('dir'); el.style.setProperty('--hd', p.hd + 'deg'); }
  };
  E.line = (pts) => {
    path = pts;
    if (!m) return;
    if (!m.getStyle() || !m.style?._loaded) { if (!E._wait) { E._wait = true; m.once('idle', () => { E._wait = false; E.line(path); }); } return; }
    const data = pts ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.map(p => [p.lng, p.lat]) } } : { type: 'FeatureCollection', features: [] };
    try {
      if (m.getSource('route')) { m.getSource('route').setData(data); return; }
      m.addSource('route', { type: 'geojson', data });
      m.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#14210F', 'line-width': 10, 'line-opacity': .85 } });
      m.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#8DDD58', 'line-width': 6 } });
    } catch (e) { m.once('idle', () => E.line(path)); }
  };
  E.fit = (pts, pad) => {
    if (!m || !pts?.length) return;
    const bb = pts.reduce((b, p) => b.extend([p.lng, p.lat]), new maplibregl.LngLatBounds([pts[0].lng, pts[0].lat], [pts[0].lng, pts[0].lat]));
    m.stop(); m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); mode = 'overview';
    m.fitBounds(bb, { padding: pad, pitch: 0, bearing: 0, maxZoom: 17, duration: 900 });
  };
  E.fly = (p, z) => { if (m) { m.stop(); m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); m.flyTo({ center: [p.lng, p.lat], zoom: z || 17, pitch: 0, bearing: 0, duration: 800 }); } mode = 'overview'; };
  E.overview = () => { if (m && mode !== 'overview') { mode = 'overview'; m.stop(); m.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); m.easeTo({ pitch: 0, bearing: 0, duration: 600 }); } };
  E.follow = (p, hd, driving) => {
    if (!m) return;
    mode = driving ? 'drive' : 'follow';
    m.easeTo({ center: [p.lng, p.lat], zoom: driving ? ((p.speed || 0) > 16 ? 16.5 : 17) : Math.max(m.getZoom(), 17), pitch: driving ? 55 : 0, bearing: driving ? hd || 0 : 0,
      padding: (() => { const a = viewArea(), v = a.H - a.top - a.bottom; return driving ? { top: a.top + v * 0.4, bottom: a.bottom, left: 0, right: 0 } : { top: a.top, bottom: a.bottom, left: 0, right: 0 }; })(), duration: 800 });
  };
  E.onClick = cb => m.on('click', e => cb({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
  E.onDrag = cb => m.on('dragstart', cb);
  return E;
})();

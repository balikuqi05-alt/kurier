// =====================================================================
//  KARTEN-MOTOR: Google Maps – Satellit in der Übersicht, 3D-Strassenkarte beim Fahren,
//  Route mit Live-Verkehr, beste Reihenfolge der Stopps.
//  Wird nur benutzt, wenn unter „Mehr → Schlüssel“ ein Google-Schlüssel eingetragen ist.
// =====================================================================
window.GMAP = (() => {
  const E = { name: 'google' };
  let map = null, me = null, lineA = null, lineB = null, AME = null, Route = null, mode = 'overview';
  let anim = null;

  function load(key) {
    return new Promise((res, rej) => {
      if (window.google?.maps?.importLibrary) return res();
      const t = setTimeout(() => rej(new Error('Google lädt nicht')), 15000);
      window.__gmReady = () => { clearTimeout(t); res(); };
      // ungültiger Schlüssel → Google ruft diese Funktion auf
      window.gm_authFailure = () => { localStorage.setItem('gmapsBad', keys.gmaps); toast('Google-Schlüssel ungültig – nutze swisstopo', 4000); setTimeout(() => location.reload(), 1500); };
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&language=de&region=CH&callback=__gmReady`;
      s.async = true; s.onerror = () => { clearTimeout(t); rej(new Error('Google nicht erreichbar')); };
      document.head.appendChild(s);
    });
  }

  E.init = async (el, c) => {
    await load(keys.gmaps);
    const [{ Map }, mk, rt] = await Promise.all([
      google.maps.importLibrary('maps'), google.maps.importLibrary('marker'), google.maps.importLibrary('routes')
    ]);
    AME = mk.AdvancedMarkerElement; Route = rt.Route;
    el.innerHTML = '';
    map = new Map(el, {
      center: c, zoom: 16, mapId: keys.gmapId || 'DEMO_MAP_ID', mapTypeId: 'hybrid',
      disableDefaultUI: true, gestureHandling: 'greedy', clickableIcons: false, keyboardShortcuts: false,
      tilt: 0, heading: 0, renderingType: google.maps.RenderingType?.VECTOR
    });
    const opts = (color, w, z) => ({ map, strokeColor: color, strokeWeight: w, strokeOpacity: 1, zIndex: z, clickable: false });
    lineA = new google.maps.Polyline(opts('#14210F', 11, 1));
    lineB = new google.maps.Polyline(opts('#8DDD58', 6, 2));
    E.map = map;
  };

  // Marker: eigenes HTML (gleiches Aussehen wie vorher), Mitte = Punkt
  E.marker = (p, cls, inner, html) => {
    const wrap = document.createElement('div'); wrap.className = 'gm-anchor';
    const el = document.createElement('div'); el.className = 'pin ' + cls; el.innerHTML = inner; wrap.appendChild(el);
    const m = new AME({ map, position: p, content: wrap, zIndex: /now/.test(cls) ? 50 : /stop/.test(cls) ? 20 : 10, gmpClickable: !!html });
    let iw = null;
    if (html) m.addListener('gmp-click', () => {
      if (E._iw) E._iw.close();
      iw = E._iw = new google.maps.InfoWindow({ content: `<div class="gm-pop">${html}</div>`, headerDisabled: true, pixelOffset: new google.maps.Size(0, -18) });
      iw.open({ map, anchor: m });
    });
    return { remove() { m.map = null; if (iw) iw.close(); } };
  };

  // Mein Standort: blauer Punkt, Kegel zeigt Fahrtrichtung (relativ zur gedrehten Karte)
  E.me = (p) => {
    if (!map) return;
    if (!me) {
      const wrap = document.createElement('div'); wrap.className = 'gm-anchor';
      wrap.innerHTML = '<div class="me-dot"><span class="me-cone"></span><span class="me-core"></span></div>';
      me = new AME({ map, position: p, content: wrap, zIndex: 100 });
    } else me.position = p;
    const el = me.content.firstChild;
    if (p.hd != null && !isNaN(p.hd)) { el.classList.add('dir'); el.style.setProperty('--hd', ((p.hd - (map.getHeading() || 0)) + 360) % 360 + 'deg'); }
  };

  E.line = (path) => { if (!lineA) return; const pts = path || []; lineA.setPath(pts); lineB.setPath(pts); };

  E.fit = (path, pad) => {
    if (!map || !path?.length) return;
    const b = new google.maps.LatLngBounds(); path.forEach(p => b.extend(p));
    map.fitBounds(b, pad);
  };
  E.fly = (p, z) => { if (!map) return; E.overview(); map.panTo(p); if (z) map.setZoom(z); };

  // Übersicht: Satellit von oben
  E.overview = () => {
    if (!map || mode === 'overview') return;
    mode = 'overview'; cancelAnimationFrame(anim);
    map.setMapTypeId('hybrid'); map.moveCamera({ tilt: 0, heading: 0 });
  };

  // Fahren: Strassenkarte schräg, dreht mit, Standort im unteren Drittel. Weich animiert.
  E.follow = (p, hd, driving) => {
    if (!map) return;
    if (driving && mode !== 'drive') { mode = 'drive'; map.setMapTypeId('roadmap'); }
    if (!driving && mode === 'drive') E.overview();
    const zoom = driving ? ((p.speed || 0) > 20 ? 17 : 18) : Math.max(map.getZoom() || 17, 17);
    const tilt = driving ? 60 : 0, heading = driving ? hd || 0 : 0;
    // Kamera so schieben, dass du im freien Bereich (zwischen Banner und Karte unten) bei ca. 70 % stehst
    const a = viewArea(), wantY = a.top + (a.H - a.top - a.bottom) * (driving ? 0.7 : 0.5);
    const mpp = 156543.03 * Math.cos(p.lat * Math.PI / 180) / Math.pow(2, zoom);
    const ahead = (wantY - a.H / 2) * mpp * (driving ? 1.7 : 1) / 111320, r = heading * Math.PI / 180;
    const target = { lat: p.lat + Math.cos(r) * ahead, lng: p.lng + Math.sin(r) * ahead / Math.cos(p.lat * Math.PI / 180) };
    const from = { c: map.getCenter(), h: map.getHeading() || 0, t: map.getTilt() || 0, z: map.getZoom() || zoom };
    const dh = ((heading - from.h + 540) % 360) - 180, t0 = performance.now(), D = 700;
    cancelAnimationFrame(anim);
    const step = now => {
      const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3);
      map.moveCamera({
        center: { lat: from.c.lat() + (target.lat - from.c.lat()) * e, lng: from.c.lng() + (target.lng - from.c.lng()) * e },
        heading: (from.h + dh * e + 360) % 360, tilt: from.t + (tilt - from.t) * e, zoom: from.z + (zoom - from.z) * e
      });
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  };

  E.onClick = cb => map.addListener('click', e => e.latLng && cb({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
  E.onDrag = cb => map.addListener('dragstart', cb);

  // ---------- Routen ----------
  const ll = p => ({ lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng });
  E.route = async (a, b) => {
    const { routes } = await Route.computeRoutes({
      origin: { lat: a.lat, lng: a.lng }, destination: { lat: b.lat, lng: b.lng },
      travelMode: 'DRIVING', routingPreference: 'TRAFFIC_AWARE', language: 'de-CH', region: 'ch',
      fields: ['durationMillis', 'distanceMeters', 'path', 'legs']
    });
    const r = (routes || [])[0]; if (!r || !r.path?.length) throw new Error('keine Route');
    const steps = (r.legs?.[0]?.steps || []).filter(s => s.startLocation).map(s => ({
      ...ll(s.startLocation), dist: s.distanceMeters || 0, text: (s.instructions || '').replace(/\n/g, ' '), man: s.maneuver || ''
    }));
    return { path: r.path.map(ll), dur: (r.durationMillis || 0) / 1000, dist: r.distanceMeters || 0, steps, src: 'google' };
  };
  // Beste Reihenfolge (Google rechnet alle Kombinationen mit Live-Verkehr) – start → Stopps → end
  E.optimize = async (start, pts, end) => {
    const { routes } = await Route.computeRoutes({
      origin: start, destination: end, intermediates: pts.map(p => ({ location: { lat: p.lat, lng: p.lng } })),
      travelMode: 'DRIVING', routingPreference: 'TRAFFIC_AWARE', optimizeWaypointOrder: true, region: 'ch',
      fields: ['durationMillis', 'distanceMeters', 'legs', 'optimizedIntermediateWaypointIndices']
    });
    const r = (routes || [])[0]; if (!r) throw new Error('keine Route');
    return { order: r.optimizedIntermediateWaypointIndices || pts.map((_, i) => i), legs: (r.legs || []).map(l => (l.durationMillis || 0) / 1000), dist: r.distanceMeters || 0 };
  };
  // Feste Reihenfolge (zum Vergleichen mit Lieferzeiten)
  E.legs = async (start, pts) => {
    const { routes } = await Route.computeRoutes({
      origin: start, destination: pts[pts.length - 1], intermediates: pts.slice(0, -1).map(p => ({ location: { lat: p.lat, lng: p.lng } })),
      travelMode: 'DRIVING', routingPreference: 'TRAFFIC_AWARE', region: 'ch', fields: ['durationMillis', 'distanceMeters', 'legs']
    });
    const r = (routes || [])[0]; if (!r) throw new Error('keine Route');
    return { legs: (r.legs || []).map(l => (l.durationMillis || 0) / 1000), dist: r.distanceMeters || 0 };
  };

  // ---------- Adressen ----------
  E.geocode = async (street, plz, ort) => {
    const Geocoder = google.maps.Geocoder || (await google.maps.importLibrary('geocoding')).Geocoder;
    const { results } = await new Geocoder().geocode({ address: `${street}, ${plz} ${ort}`, componentRestrictions: { country: 'CH', ...(plz ? { postalCode: plz } : {}) }, language: 'de' });
    const g = (results || [])[0]; if (!g) return null;
    const comp = t => (g.address_components || []).find(c => c.types.includes(t))?.long_name || '';
    const exact = g.geometry.location_type === 'ROOFTOP' && !!comp('street_number');
    return { lat: g.geometry.location.lat(), lng: g.geometry.location.lng(), approx: !exact, street: exact ? `${comp('route')} ${comp('street_number')}` : '', plz: comp('postal_code'), ort: comp('locality') };
  };
  let token = null;
  E.suggest = async (q, near) => {
    const { AutocompleteSuggestion, AutocompleteSessionToken } = await google.maps.importLibrary('places');
    token = token || new AutocompleteSessionToken();
    const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
      input: q, includedRegionCodes: ['ch'], language: 'de', sessionToken: token, origin: near,
      locationBias: { center: near, radius: 30000 }
    });
    return (suggestions || []).filter(s => s.placePrediction).slice(0, 5).map(s => {
      const p = s.placePrediction;
      return { kind: 'poi', title: p.mainText?.text || p.text.toString(), sub: p.secondaryText?.text || '', street: p.mainText?.text || '', plz: '', ort: '',
        resolve: async () => {
          const pl = p.toPlace(); token = null;   // Sitzung endet mit dem Abruf
          await pl.fetchFields({ fields: ['location', 'formattedAddress', 'addressComponents', 'displayName'] });
          const comp = t => (pl.addressComponents || []).find(c => c.types.includes(t))?.longText || '';
          const st = [comp('route'), comp('street_number')].filter(Boolean).join(' ');
          return { lat: pl.location.lat(), lng: pl.location.lng(), street: st || pl.displayName || '', plz: comp('postal_code'), ort: comp('locality') };
        } };
    });
  };
  return E;
})();

// =====================================================================
//  ZETTEL LESEN MIT KI (Claude Opus 5.5) – Foto rein, saubere Bestellung raus
//  Ohne Schlüssel oder ohne Internet: alte Texterkennung auf dem Handy (Tesseract).
// =====================================================================

// Schlüssel liegen NUR auf diesem Handy, getrennt von den Kundendaten
// (kommen nie ins Backup und nie auf GitHub).
const KEYS_KEY = 'kurier.keys';
function loadKeys() { try { return JSON.parse(localStorage.getItem(KEYS_KEY)) || {}; } catch (e) { return {}; } }
let keys = loadKeys();
function saveKeys(k) { keys = { ...keys, ...k }; Object.keys(keys).forEach(x => { if (!keys[x]) delete keys[x]; }); localStorage.setItem(KEYS_KEY, JSON.stringify(keys)); }
const hasAi = () => !!keys.claude && navigator.onLine;

const AI_MODEL = 'claude-opus-5-5';

// Was die KI zurückgeben muss (wird von der API garantiert eingehalten)
const ORDER_SCHEMA = {
  type: 'object',
  properties: {
    is_order: { type: 'boolean', description: 'true, wenn auf dem Foto eine Bestellung / ein Lieferzettel ist' },
    name: { type: 'string', description: 'Name des Kunden (Vorname Nachname oder Firma), sonst leer' },
    street: { type: 'string', description: 'Strassenname OHNE Hausnummer, korrekt geschrieben' },
    house_number: { type: 'string', description: 'Hausnummer inkl. Buchstabe, z. B. "12a"' },
    plz: { type: 'string', description: '4-stellige Postleitzahl' },
    ort: { type: 'string' },
    phone: { type: 'string', description: 'Telefonnummer des Kunden, nur Ziffern und +, sonst leer' },
    floor: { type: 'string', description: 'Etage/Stock, z. B. "2", "EG", "UG", sonst leer' },
    delivery_time: { type: 'string', description: 'gewünschte Lieferzeit HH:MM (24h), sonst leer' },
    payment: { type: 'string', enum: ['bar', 'karte', 'online', 'unklar'], description: 'bar = Fahrer kassiert bar; karte = Fahrer kassiert mit Karte; online = schon bezahlt (Online/TWINT/„nichts einkassieren“/„zu bezahlen 0.00“)' },
    total_chf: { type: 'number', description: 'Total der Bestellung in CHF' },
    to_collect_chf: { type: 'number', description: 'Betrag, den der Fahrer beim Kunden einkassieren muss (0 wenn schon bezahlt)' },
    reference: { type: 'string', description: 'Bestell-/Referenznummer, sonst leer' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          qty: { type: 'integer' },
          name: { type: 'string', description: 'Produktname, wenn möglich genau wie auf der Speisekarte' },
          extras: { type: 'string', description: 'Zusätze/Saucen/Wünsche zu diesem Produkt, sonst leer' }
        },
        required: ['qty', 'name', 'extras'],
        additionalProperties: false
      }
    },
    remark: { type: 'string', description: 'Bemerkung/Hinweis des Kunden für den Fahrer (Code, Klingel, Eingang …), wörtlich, sonst leer' },
    hints: {
      type: 'array',
      items: { type: 'string', enum: ['Hund', 'Hintereingang', 'Klingel kaputt – anrufen', 'Kein Lift', 'Viele Treppen'] },
      description: 'nur wenn klar auf dem Zettel erwähnt'
    },
    unsure: {
      type: 'array',
      items: { type: 'string', enum: ['name', 'street', 'house_number', 'plz', 'ort', 'phone', 'delivery_time', 'payment', 'total', 'items'] },
      description: 'Felder, die schlecht lesbar oder geraten sind'
    }
  },
  required: ['is_order', 'name', 'street', 'house_number', 'plz', 'ort', 'phone', 'floor', 'delivery_time', 'payment', 'total_chf', 'to_collect_chf', 'reference', 'items', 'remark', 'hints', 'unsure'],
  additionalProperties: false
};

function aiSystemPrompt() {
  const menu = typeof PRODUCTS !== 'undefined' ? PRODUCTS.map(p => p.n).join(' | ') : '';
  const area = Object.entries(PLZ_ORT).map(([p, o]) => `${p} ${o}`).join(', ');
  return `Du liest Fotos von Bestellzetteln für einen Pizza-Kurier in der Schweiz (Graubünden).
Die Fotos sind oft im Auto gemacht: schief, dunkel, verwackelt, Thermopapier.

WICHTIG:
- Der Kopf des Zettels (meist oben rechts) ist das Restaurant selbst: „${SUBITO.name}, ${SUBITO.street}, ${SUBITO.plz} ${SUBITO.ort}“. Das ist NIE die Kundenadresse – ignorieren.
- Die Kundenadresse steht meist unter „Kunden-Adresse“ / „Lieferadresse“. Name, Strasse + Nr., PLZ Ort, Telefon, Etage.
- Liefergebiet (PLZ Ort): ${area}. Passt die PLZ nicht zum Ort, nimm die Kombination aus dieser Liste, die am besten passt, und setze "plz" oder "ort" auf unsure.
- Schreibe Strassennamen so, wie sie amtlich heissen (z. B. „Bahnhofstrasse“, in Graubünden gibt es auch „…strass“ wie „Landstrass“). Nichts erfinden: Was du nicht lesen kannst, bleibt leer und kommt in "unsure".
- Bezahlt: „nichts einkassieren“, „Online bezahlt“, „TWINT“, „zu bezahlen 0.00“ → payment "online", to_collect_chf 0. „Barzahlung“ → "bar". „Kartenzahlung“ → "karte".
- Lieferzeit: die gewünschte Zeit (z. B. „Lieferzeit 19:30“), nicht die Druckzeit des Zettels.
- Produkte: Verwende wenn möglich genau einen Namen von dieser Speisekarte: ${menu}
- Bemerkungen des Kunden (Türcode, „bitte anrufen“, „Hintereingang“, „bei Müller klingeln“) gehören wörtlich in "remark".
- Ist auf dem Foto keine Bestellung, setze is_order false.`;
}

// Bild → JPEG (max. 1600 px), als Base64 für die API
async function imgToJpeg(img, max = 1600) {
  let src = img;
  if (img instanceof Blob) src = await createImageBitmap(img);
  const w = src.width || src.videoWidth, h = src.height || src.videoHeight;
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85).split(',')[1];
}

async function callClaude(b64, effort) {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 60000);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': keys.claude,
        'anthropic-version': '2026-10-21',
        'anthropic-dangerous-direct-browser-access': 'true'   // nötig, weil die App direkt aus dem Browser fragt
      },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: 8000,
        system: [{ type: 'text', text: aiSystemPrompt(), cache_control: { type: 'ephemeral' } }],
        output_config: { effort, format: { type: 'json_schema', schema: ORDER_SCHEMA } },
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } },
          { type: 'text', text: 'Lies diesen Zettel.' }
        ] }]
      })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = j?.error?.message || `Fehler ${r.status}`;
      const e = new Error(r.status === 401 ? 'KI-Schlüssel ungültig' : r.status === 429 ? 'KI gerade überlastet' : /credit|balance|billing/i.test(msg) ? 'KI-Guthaben leer' : msg);
      e.status = r.status; throw e;
    }
    if (j.stop_reason === 'refusal') throw new Error('KI hat das Foto abgelehnt');
    const t = (j.content || []).find(b => b.type === 'text');
    if (!t) throw new Error('KI-Antwort leer');
    aiUsage(j.usage); if (!keys.claudeOk) saveKeys({ claudeOk: true });
    return JSON.parse(t.text);
  } finally { clearTimeout(to); }
}

// Verbrauch mitzählen (damit man die Kosten sieht)
function aiUsage(u) {
  if (!u) return;
  const m = new Date().toISOString().slice(0, 7);
  db.settings.aiUse = db.settings.aiUse && db.settings.aiUse.m === m ? db.settings.aiUse : { m, n: 0, usd: 0 };
  const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.05;
  db.settings.aiUse.n++;
  db.settings.aiUse.usd += inTok * 4 / 1e6 + (u.output_tokens || 0) * 20 / 1e6;   // Opus 5.5: $4 / $20 pro Mio. Tokens
  save();
}

// KI-Antwort → gleiches Format wie der alte Zettel-Leser (damit der Rest der App gleich bleibt)
function aiToParsed(a) {
  const street = [a.street, a.house_number].map(s => (s || '').trim()).filter(Boolean).join(' ');
  let plz = (a.plz || '').replace(/\D/g, '').slice(0, 4);
  let ort = matchOrt((a.ort || '').trim(), plz);
  if (!plz) { const e = Object.entries(PLZ_ORT).find(([, o]) => norm(o) === norm(ort)); if (e) plz = e[0]; }
  const items = (a.items || []).filter(it => it.name).map(it => {
    const prod = matchProduct(it.name);
    return { q: it.qty > 0 ? it.qty : 1, n: prod ? prod.n : it.name, img: prod ? prod.img : '', c: prod ? prod.c : '', opt: it.extras || '' };
  });
  let phone = (a.phone || '').replace(/[^\d+]/g, '');
  if (phone.startsWith('+41')) phone = '0' + phone.slice(3); else if (phone.startsWith('0041')) phone = '0' + phone.slice(4);
  const pay = a.payment === 'unklar' ? '' : a.payment;
  const collect = typeof a.to_collect_chf === 'number' ? a.to_collect_chf : null;
  const total = typeof a.total_chf === 'number' && a.total_chf > 0 ? a.total_chf : null;
  const time = /^\d{1,2}:\d{2}$/.test(a.delivery_time || '') ? a.delivery_time.padStart(5, '0') : '';
  return {
    ai: true, isOrder: a.is_order !== false,
    name: (a.name || '').trim(), street, plz, ort, phone,
    amount: fr(total ?? collect ?? 0), total: total != null ? fr(total) : '', toPay: collect != null ? fr(collect) : '',
    pay: pay || (collect === 0 ? 'online' : 'bar'),
    time, etage: (a.floor || '').trim(), ref: (a.reference || '').trim(),
    items, remark: (a.remark || '').trim(), tags: a.hints || [], unsure: a.unsure || []
  };
}

// Hauptfunktion: Foto lesen. Zuerst schnell; wenn die Adresse unsicher ist, gründlicher nochmal.
async function aiRead(img) {
  const b64 = await imgToJpeg(img);
  let a = await callClaude(b64, 'low');
  const weak = x => !x.street || !x.house_number || (x.unsure || []).some(f => ['street', 'house_number', 'plz', 'ort'].includes(f));
  if (a.is_order !== false && weak(a)) {
    try { const b = await callClaude(b64, 'high'); if (!weak(b) || (b.street && !a.street)) a = b; } catch (e) { /* erste Antwort behalten */ }
  }
  return aiToParsed(a);
}

// Für die App: KI wenn möglich, sonst Texterkennung auf dem Handy
async function readSlip(img) {
  if (hasAi()) {
    try { return await aiRead(img); }
    catch (e) {
      if (/Schlüssel|Guthaben/.test(e.message)) toast(e.message + ' – lese ohne KI', 3500);
      else if (e.name === 'AbortError') toast('KI zu langsam – lese ohne KI', 3000);
    }
  }
  const p = parseOrder(await ocr(img, () => {}));
  p.ai = false; p.isOrder = true; p.unsure = [];
  return p;
}

// Schlüssel prüfen (kostet nichts: fragt nur die Modell-Liste bzw. eine kurze Route ab)
async function testKeys() {
  const out = [];
  if (keys.claude) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': keys.claude, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' } });
      if (r.ok) saveKeys({ claudeOk: true });
      out.push(r.ok ? '✓ KI-Schlüssel ok' : r.status === 401 ? '✗ KI-Schlüssel falsch' : `✗ KI: Fehler ${r.status}`);
    } catch (e) { out.push('✗ KI nicht erreichbar'); }
  } else out.push('– kein KI-Schlüssel');
  if (keys.gmaps) {
    if (MAP && MAP.name === 'google' && db.settings.base) {
      try { await MAP.route(db.settings.base, { lat: db.settings.base.lat + 0.004, lng: db.settings.base.lng }); out.push('✓ Google-Route ok'); }
      catch (e) { out.push('✗ Google-Route: Routes API aktiviert?'); }
    } else out.push('… Google wird nach dem Neuladen getestet');
  } else out.push('– kein Google-Schlüssel');
  await ask('Test', out.join('\n'), 'OK');
}

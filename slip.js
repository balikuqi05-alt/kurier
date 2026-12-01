'use strict';
// =====================================================================
//  ZETTEL LESEN: KI (Claude) wenn Schlüssel da, sonst Texterkennung auf dem Handy
// =====================================================================
// ---------- Texterkennung (gratis, läuft auf dem Handy) ----------
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Laden fehlgeschlagen')); document.head.appendChild(s); });
}
async function ocr(file, onStatus) {
  if (!window.Tesseract) { onStatus('Lade Texterkennung (nur beim ersten Mal)…'); await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'); }
  let img = file;
  try { img = await prepImage(file); } catch (e) { /* Originalbild verwenden */ }
  if (!ocrWorker) { onStatus('Starte Texterkennung…'); ocrWorker = Tesseract.createWorker('deu'); ocrWorker.catch(() => { ocrWorker = null; }); }
  const worker = await ocrWorker;
  onStatus('Lese Zettel…');
  const { data } = await worker.recognize(img);
  return data.text || '';
}
let ocrWorker = null; // wird einmal gestartet und für alle Zettel benutzt
// Foto verkleinern, in Graustufen umwandeln und Kontrast strecken (dunkle Fotos im Auto!)
async function prepImage(file) {
  const bmp = await createImageBitmap(file);
  const mx = Math.max(bmp.width, bmp.height);
  const s = mx < 1400 ? 1700 / mx : Math.min(1, 2000 / mx);   // kleine Ausschnitte vergrössern = bessere Erkennung
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, c.width, c.height);
  const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
  const hist = new Uint32Array(256), lum = new Uint8Array(d.length / 4);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { const v = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; lum[j] = v; hist[v]++; }
  const n = lum.length; let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.02) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { const v = Math.max(0, Math.min(255, (lum[j] - lo) * 255 / span)); d[i] = d[i + 1] = d[i + 2] = v; }
  g.putImageData(im, 0, 0);
  return c;
}

// Liest Bestellzettel (Subito-Zettel, WhatsApp-Text, andere Zettel).
// Subito-Zettel: Kopf oben rechts = Subito selbst → wird ignoriert.
// Gelesen wird nur der Block unter „Kunden-Adresse“: Name, Strasse, PLZ Ort, Telefon, Etage.
const SUBITO_LINE = /subito|pizza\s*k|center\s*au|kantons?.?strasse\s*24|322\s?20\s?20|www\.|mwst|che[-\s]?\d{3}/i;
// PLZ → Ort im Liefergebiet (zum Korrigieren, wenn die Texterkennung den Ort verunstaltet)
const PLZ_ORT = {
  '7302': 'Landquart', '7206': 'Igis', '7205': 'Zizers', '7208': 'Malans', '7203': 'Trimmis', '7204': 'Untervaz',
  '7304': 'Maienfeld', '7307': 'Jenins', '7306': 'Fläsch', '7310': 'Bad Ragaz', '7303': 'Mastrils', '7214': 'Grüsch',
  '7212': 'Seewis Dorf', '7220': 'Schiers', '7215': 'Fanas', '7213': 'Valzeina', '7233': 'Jenaz', '7235': 'Fideris',
  '7240': 'Küblis', '7000': 'Chur', '7320': 'Sargans', '7312': 'Pfäfers', '7317': 'Valens'
};
function lev(a, b) {
  a = norm(a); b = norm(b);
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function matchOrt(ort, plz) {
  if (ort) {
    let best = null, bd = 99;
    for (const o of Object.keys(ORTE)) {
      const dd = norm(ort).startsWith(norm(o)) ? 0 : lev(ort, o);
      if (dd < bd) { bd = dd; best = o; }
    }
    if (best && bd <= Math.max(1, Math.floor(best.length / 4))) return best;
  }
  return PLZ_ORT[plz] || ort;
}
function parseOrder(text) {
  const all = text.split(/\r?\n|[,;|]/).map(l => l.trim()).filter(Boolean);
  const out = { name: '', street: '', plz: '', ort: '', phone: '', amount: '', pay: '', time: '', etage: '', ref: '' };
  const phoneRe = /(?:\+41|0041|0)\s?\(?0?\)?\s?([1-9]\d)[\s./-]?(\d{3})[\s./-]?(\d{2})[\s./-]?(\d{2})\b/;
  const plzRe = /\b(\d{4})\s+([A-ZÄÖÜ][A-Za-zÄÖÜäöüéèàç .\-]{1,30})/;
  const streetRe = /([A-Za-zÄÖÜäöüéèàç.\-' ]{3,40}?)\s+(\d{1,4}[a-zA-Z]?)\b/;
  const streetWord = /(str|weg|gasse|platz|rain|halde|quai|allee|ring|hof|matt|acker|bühl|buehl|feld|via|park|berg|dorf|boden|wiese|egg|rank|zelg|gut|au)\b|strasse/i;
  const isDate = l => /\d{1,2}\.\d{1,2}\.\d{2,4}/.test(l);

  // 1) Kundenblock finden: alles nach „Kunden-Adresse“ (OCR-tolerant), ohne Subito-Zeilen
  const anchor = all.findIndex(l => /kunden|k.nden.?adr|adress?e/i.test(l));
  const lines = (anchor >= 0 ? all.slice(anchor + 1) : all).filter(l => !SUBITO_LINE.test(l));

  // 2) Strasse = erste Zeile mit Strassenwort + Hausnummer (keine Telefonnummer, kein Datum)
  let si = lines.findIndex(l => { const m = l.match(streetRe); return m && streetWord.test(m[1]) && !phoneRe.test(l) && !isDate(l); });
  // 3) PLZ/Ort = direkt unter der Strasse (max. 2 Zeilen tiefer); sonst erste PLZ-Zeile
  let pi = -1;
  if (si >= 0) {
    for (let k = si + 1; k <= si + 2 && k < lines.length; k++) { const m = lines[k].match(plzRe); if (m && !isDate(lines[k])) { pi = k; break; } }
  }
  if (pi < 0) pi = lines.findIndex(l => { const m = l.match(plzRe); return m && +m[1] >= 1000 && !isDate(l) && !phoneRe.test(l); });
  if (si < 0 && pi > 0) { const m = lines[pi - 1].match(streetRe); if (m && !phoneRe.test(lines[pi - 1])) si = pi - 1; }
  if (si >= 0) { const m = lines[si].match(streetRe); out.street = cleanStreet(`${m[1].trim()} ${m[2]}`); }
  if (pi >= 0) { const m = lines[pi].match(plzRe); out.plz = m[1]; out.ort = m[2].trim().replace(/\s+(\d|lieferzeit).*$/i, ''); }

  // 4) Telefon und Etage: erst im Kundenblock, nach der Strasse
  const from = Math.max(0, si);
  for (const l of lines.slice(from)) {
    if (!out.phone) { const m = l.match(phoneRe); if (m) out.phone = '0' + m[1] + m[2] + m[3] + m[4]; }
    if (!out.etage) { const m = l.match(/etage\s*:?\s*(-?\d+|eg|ug|og)/i); if (m) out.etage = m[1]; }
  }

  // 5) Name = Zeile vor der Strasse, ohne Uhrzeit und OCR-Krümel
  if (si > 0) {
    let nm = lines[si - 1].replace(/kunden.?adresse|lieferzeit:?|kopie/ig, '').replace(/\d{1,2}[:.]\d{2}/g, '').trim();
    const words = nm.split(/\s+/).filter(Boolean);
    while (words.length > 2 && (words[words.length - 1].length <= 2 || /^[A-ZÄÖÜ]{2,3}$/.test(words[words.length - 1]))) words.pop();
    while (words.length > 2 && words[0].length <= 2 && !/\.$/.test(words[0])) words.shift();
    nm = words.filter(w => !(w.length === 1)).join(' ');
    if (/^[A-Za-zÄÖÜäöüéèàç.' \-]{3,40}$/.test(nm) && !streetWord.test(nm)) out.name = nm;
  }

  // 6) Lieferzeit: „Lieferzeit 20:30“, sonst Uhrzeit auf der Namenszeile / im Kopf, sonst „Lieferdatum … 20:30“
  let lt = text.match(/lieferzeit\D{0,25}(\d{1,2})[:.](\d{2})/i);
  if (!lt) {
    const head = all.slice(0, Math.max(0, anchor) + (si >= 0 ? si + 2 : 6));
    for (const l of head) { if (isDate(l)) continue; const m = l.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/); if (m) { lt = m; break; } }
  }
  if (!lt) lt = text.match(/lieferdatum[^\n]*?(\d{1,2}):(\d{2})/i);
  if (lt && +lt[1] < 24) out.time = `${String(lt[1]).padStart(2, '0')}:${lt[2]}`;

  // 7) Bezahlt?
  if (/nichts\s*einkassieren|online\s*bez|bezahlt\s*:?\s*online|bereits\s*bezahlt|twint/i.test(text)) out.pay = 'online';
  else if (/kartenzahlung|mit\s*karte|kreditkarte|debitkarte/i.test(text)) out.pay = 'karte';
  else if (/barzahlung|\bbar\b|zu\s*bezahlen/i.test(text)) out.pay = 'bar';

  // 8) Betrag = grösster Geldbetrag (das Total), Referenznummer gegen doppelte Zettel
  const nums = (lines.join('\n').match(/\d{1,4}[.,]\d{2}(?!\.\d)/g) || []).map(n => +n.replace(',', '.')).filter(n => n > 0 && n < 2000);
  if (nums.length) out.amount = fr(Math.max(...nums));
  // Total vom Zettel hat Vorrang vor „grösster Zahl“ (die kann auch eine Ref-Nummer sein)
  const rf = text.match(/\b(?:ref|rat|rof|rel)\.?\s*:?\s*(\d{5,})/i); if (rf) out.ref = rf[1];

  // 9) Bestellte Produkte (mit Bildern von subitopizzakurier.ch)
  out.items = parseItems(all);

  // 9b) Bemerkung des Kunden („Bemerkung: bitte anrufen“, „Hinweis: Hintereingang“ …)
  const notes = [];
  const rawLines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);   // ganze Zeilen (Kommas gehören zur Bemerkung)
  for (let k = 0; k < rawLines.length; k++) {
    const m = rawLines[k].match(/^(?:bemerkung|bemerkungen|hinweis|hinweise|kommentar|info|anmerkung|notiz|wunsch)\s*:?\s*(.*)$/i);
    if (m) { let t = m[1].trim(); if (!t && rawLines[k + 1] && !/^\d+\s/.test(rawLines[k + 1])) t = rawLines[k + 1].trim(); if (t.length > 2) notes.push(t); }
  }
  // Codes & Klingelhinweise auch ohne „Bemerkung:“ (z. B. „Code 4711“, „bei Müller klingeln“)
  const code = text.match(/\b(?:code|türcode|tuercode|pin)\s*:?\s*([0-9A-Z#*]{3,8})\b/i);
  if (code) notes.push(`Code ${code[1]}`);
  const klingel = text.match(/(?:klingeln|klingel|läuten)\s+(?:bei|an)\s+([A-ZÄÖÜ][\wäöüé\- ]{2,25})/i);
  if (klingel) notes.push(`Klingel: ${klingel[1].trim()}`);
  out.remark = [...new Set(notes)].join(' · ');
  // Hinweis-Wörter → passende Merkmale vorschlagen
  const hint = (all.join(' ') + ' ' + out.remark).toLowerCase();
  out.tags = [];
  if (/\bhund\b/.test(hint)) out.tags.push('Hund');
  if (/hinter\s*eingang|hintereingang|hinten/.test(hint)) out.tags.push('Hintereingang');
  if (/klingel\s*(geht\s*nicht|kaputt|defekt)|bitte\s*anrufen|anrufen\s*statt/.test(hint)) out.tags.push('Klingel kaputt – anrufen');
  if (/kein\s*lift|ohne\s*lift/.test(hint)) out.tags.push('Kein Lift');

  // 9c) Beträge genauer: „zu bezahlen“ (zu kassieren) und „Total“
  const money = re => { const m = text.match(re); return m ? +m[1].replace(',', '.') : null; };
  const total = money(/\btotal\b[^\d\n-]{0,20}(\d{1,4}[.,]\d{2})/i);
  const toPay = money(/zu\s*bezahlen[^\d\n-]{0,20}(-?\d{1,4}[.,]\d{2})/i);
  if (total && total > 0) out.total = fr(total);
  if (toPay != null) out.toPay = fr(Math.max(0, toPay));
  if (out.pay !== 'online' && toPay === 0 && /bezahlt/i.test(text)) out.pay = 'online';

  // 10) Ort angleichen + Sicherung: niemals die Subito-Adresse als Kunde
  if (out.total) out.amount = out.total;
  out.ort = matchOrt(out.ort, out.plz);
  if (/^kantons?.?str/i.test(norm(out.street)) && /^24\b/.test(out.street.replace(/^\D+/, '')) || (out.plz === '7302' && /kanton/i.test(out.street))) {
    out.street = ''; out.plz = ''; out.ort = '';
  }
  return out;
}

// Strasse säubern: OCR-Krümel vorne, falsche Endungen
function cleanStreet(st) {
  let w = st.replace(/\s+/g, ' ').trim().split(' ');
  while (w.length > 2 && w[0].length <= 2 && !/\.$/.test(w[0])) w.shift();
  st = w.join(' ');
  return st.replace(/strase\b/i, 'strasse');
}

// ---------- Produkte auf dem Zettel erkennen ----------
// Zeilen wie „1 KEBAB 12.90 12.90“, darunter Zusätze („Knoblauch Sauce“). Stopp bei Zwischensumme/Total.
function parseItems(all) {
  const items = [];
  const stop = /zwischensumme|^total|ergänzung|erganzung|bezahlt|zu\s*bezahlen|mindestbestell/i;
  const head = /^\s*(\d{1,2})\s*[x×*]?\s+(.+)$/;
  let started = false;
  for (const raw of all) {
    const l = raw.replace(/\s+/g, ' ').trim();
    if (started && stop.test(l)) break;
    const m = l.match(head);
    if (m && +m[1] > 0 && +m[1] < 30 && !/^\d{4}\b/.test(l)) {
      let name = m[2].replace(/(\s*-?\d+[.,]\d{2})+\s*$/, '').replace(/[^A-Za-zÄÖÜäöüéèàç0-9'&.\- ]/g, ' ').replace(/\s+/g, ' ').trim();
      if (name.length < 3 || !/[A-Za-zÄÖÜäöü]{3}/.test(name)) continue;
      const prod = matchProduct(name);
      if (!prod && !started) continue;           // vor der ersten echten Zeile nichts raten
      started = true;
      items.push({ q: +m[1], n: prod ? prod.n : titleCase(name), img: prod ? prod.img : '', c: prod ? prod.c : '', opt: '' });
      continue;
    }
    // Zusatz-Zeile unter einem Produkt (z. B. „Knoblauch Sauce“)
    if (started && items.length && /^[^\d]{3,40}$/.test(l) && !stop.test(l)) {
      const ow = l.split(' ');
      while (ow.length > 1 && (ow[0].length <= 2 || !/[A-Za-zÄÖÜäöü]/.test(ow[0]))) ow.shift();
      const opt = ow.join(' ').replace(/[^A-Za-zÄÖÜäöüéèàç0-9'&.\- ]/g, '').trim();
      if (opt.length >= 3 && /[a-zäöü]{3}/i.test(opt)) { const it = items[items.length - 1]; it.opt = it.opt ? it.opt + ', ' + opt : opt; }
    }
  }
  return items;
}
const titleCase = s => s.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
// Produkt aus der Speisekarte finden (tolerant gegenüber OCR-Fehlern)
const FILL = /\b(pizza|pizzas|normal|klein|gross|familie|family|portion|stk|stueck|mit|und|extra)\b/g;
const sizeNorm = s => s.replace(/\b0[.,]?5\s?l\b/g, '50cl').replace(/\b1[.,]5\s?l\b/g, '150cl').replace(/\b0[.,]?33\s?l\b/g, '33cl');
function matchProduct(name) {
  if (typeof PRODUCTS === 'undefined') return null;
  const nn = norm(sizeNorm(name.toLowerCase())).replace(FILL, ' ').replace(/\s+/g, ' ').trim();
  if (!nn) return null;
  let best = null, bs = 0;
  for (const p of PRODUCTS) {
    const pn = norm(p.n).replace(FILL, ' ').replace(/\s+/g, ' ').trim() || norm(p.n);
    let sc = 0;
    if (norm(p.n) === norm(sizeNorm(name.toLowerCase()))) sc = 130;   // genau gleicher Name gewinnt immer
    else if (pn === nn) sc = 100 - (norm(p.n).split(' ').length - pn.split(' ').length) * 8;
    else if (nn.startsWith(pn + ' ') || nn === pn) sc = 70 + pn.length;           // „kebab scharf extra“ → „Kebab scharf“
    else if (pn.startsWith(nn)) sc = 60 + nn.length;
    else {
      const a = new Set(nn.split(' ')), b = pn.split(' ');
      const hit = b.filter(w => a.has(w) || [...a].some(x => x.length > 3 && lev(x, w) <= 1)).length;
      // wie viele Wörter des Produkts sind auf dem Zettel? (Zusatzwörter kosten wenig)
      sc = hit / b.length * 70 - Math.max(0, a.size - hit) * 4;
      const d = lev(nn, pn); if (d <= Math.max(1, Math.floor(pn.length / 5))) sc = Math.max(sc, 85 - d * 5);
    }
    if (sc > bs) { bs = sc; best = p; }
  }
  return bs >= 45 ? best : null;
}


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
  S.ai = S.ai && S.ai.m === m ? S.ai : { m, n: 0, usd: 0 };
  const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.05;
  S.ai.n++;
  S.ai.usd += inTok * 4 / 1e6 + (u.output_tokens || 0) * 20 / 1e6;   // Opus 5.5: $4 / $20 pro Mio. Tokens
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


async function testAiKey() {
  if (!keys.claude) return 'Kein Schlüssel eingetragen';
  try {
    const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': keys.claude, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' } });
    if (r.ok) { saveKeys({ claudeOk: true }); return '✓ Schlüssel funktioniert'; }
    return r.status === 401 ? '✗ Schlüssel ist falsch' : `✗ Fehler ${r.status}`;
  } catch (e) { return '✗ Keine Verbindung'; }
}

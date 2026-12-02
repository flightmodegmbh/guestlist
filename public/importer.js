// Erkennt Spalten und Namen in beliebigen Gästelisten (Excel, CSV, eingefügter Text).
// Reine Funktionen ohne Abhängigkeiten: wird im Browser und in Tests verwendet.
import { hasFullName } from './ops.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s_\-.:/]+/g, '').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

const HEAD = {
  first: ['vorname', 'firstname', 'givenname', 'prenom', 'first'],
  last: ['nachname', 'lastname', 'familyname', 'surname', 'familienname', 'last'],
  full: ['name', 'gast', 'gaeste', 'guest', 'fullname', 'vollstaendigername', 'person', 'namen', 'gastname', 'guestname'],
  plus: ['plus', 'plus1', '+1', '+', 'begleitung', 'begleitungen', 'begleitperson', 'begleitpersonen', 'plusone', 'anzahlbegleitung', 'pax', 'mitbegleitung', 'partner'],
  cat: ['kategorie', 'category', 'guesttype', 'gasttyp', 'typ', 'type', 'art', 'gruppe', 'group', 'status'],
  table: ['tisch', 'table', 'tischnr', 'tischnummer'],
  note: ['notiz', 'notizen', 'note', 'notes', 'bemerkung', 'bemerkungen', 'kommentar', 'comment', 'comments', 'info'],
};
const LABEL = { first: 'Vorname', last: 'Nachname', full: 'Name', plus: 'Begleitung', cat: 'Kategorie', table: 'Tisch', note: 'Notiz' };

function fieldOf(h) {
  const n = norm(h);
  if (!n) return null;
  for (const [f, list] of Object.entries(HEAD)) if (list.includes(n)) return f;
  return null;
}

const CATS = [
  ['VIP', /^(vip|v\.?i\.?p\.?|very ?important)/i],
  ['Presse', /^(presse|press|media|medien|journalist)/i],
  ['Artist', /^(artist|artists|kuenstler|künstler|dj|talent|performer|act|musik)/i],
  ['Crew', /^(crew|staff|team|personal|mitarbeiter|helfer|produktion)/i],
  ['Gast', /^(gast|gaeste|gäste|guest|guests|standard|general|normal|friend|freund)/i],
];
export function mapCat(v) {
  const s = clean(v);
  if (!s) return { cat: 'Gast' };
  for (const [c, re] of CATS) if (re.test(s)) return { cat: c };
  return { cat: 'Gast', unknown: s };
}

// "+1", "+2", "ja", "x", "mit Begleitung" → Anzahl Begleitpersonen
export function parsePlus(v) {
  const s = clean(v).toLowerCase();
  if (!s || /^(0|nein|no|n|-|–)$/.test(s)) return 0;
  const m = s.match(/(\d+)/);
  if (m) return Math.min(50, parseInt(m[1]));
  if (/^(ja|yes|y|x|\+|true|1|mit|plus|partner|begleitung)/.test(s)) return 1;
  return 0;
}

// Aus einem Namensfeld "Anna Muster +1", "Muster, Anna (VIP)", "Anna Muster & Partner" Zusätze lösen.
export function parseNameCell(raw) {
  let name = clean(raw), plus = 0, cat = null;
  // Kategorie in Klammern oder am Ende
  const cm = name.match(/[\(\[]?\s*\b(vip|presse|press|artist|crew)\b\s*[\)\]]?\s*$/i);
  if (cm && name.replace(cm[0], '').trim().includes(' ')) { cat = mapCat(cm[1]).cat; name = name.replace(cm[0], '').trim(); }
  // Begleitung am Ende: +1, + 2, (+1), plus 1, +Partner, & Partner, mit Begleitung
  const re = /\s*[\(\[]?\s*(?:[+&]\s*(\d+)|plus\s*(\d+)|(?:[+&]|\bmit\b|\bplus\b|\bund\b)\s*(?:partner(?:in)?|begleitung|freund(?:in)?|guest|gast|1))\s*[\)\]]?\s*$/i;
  const pm = name.match(re);
  if (pm && name.replace(pm[0], '').trim().includes(' ')) { plus = parseInt(pm[1] || pm[2] || '1'); name = name.replace(pm[0], '').trim(); }
  // "Muster, Anna" → "Anna Muster"
  const cmm = name.match(/^([^,]+),\s*([^,]+)$/);
  if (cmm) name = `${cmm[2].trim()} ${cmm[1].trim()}`;
  return { name: clean(name), plus, cat };
}

export function tableFromText(text) {
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = lines.some((l) => l.includes('\t')) ? '\t' : lines.some((l) => l.includes(';')) ? ';' : null;
  if (delim) return lines.map((l) => l.split(delim).map((x) => x.trim()));
  // Komma-getrennte Tabelle nur, wenn die erste Zeile wie eine Kopfzeile aussieht.
  const first = lines[0].split(',').map((x) => x.trim());
  if (first.length > 1 && first.filter((c) => fieldOf(c)).length >= 2) return lines.map((l) => l.split(',').map((x) => x.trim()));
  return lines.map((l) => [l.trim()]);
}

/**
 * table: Array von Zeilen (Array von Zellen). Gibt zurück:
 * { rows:[{name,plus,cat,table,note}], skipped:[{text,reason}], mapping:[{col,label}], ignored:[Spaltenname] }
 */
export function analyze(table, existingNames = []) {
  table = (table || []).filter((r) => r && r.some((c) => clean(c)));
  if (!table.length) return { rows: [], skipped: [], mapping: [], ignored: [], dupes: 0 };

  // Kopfzeile erkennen
  const hdrFields = table[0].map(fieldOf);
  const hasHeader = hdrFields.filter(Boolean).length >= 1 && table[0].every((c) => clean(c).length < 40 && !/\d{3,}/.test(clean(c)));
  let cols = {}, mapping = [], ignored = [], data = table;
  if (hasHeader) {
    data = table.slice(1);
    const taken = {};
    hdrFields.forEach((f, i) => { if (f && !taken[f]) { taken[f] = i; } else if (f && taken[f] != null) { /* erste Spalte gewinnt */ } });
    // "Name" bedeutet Nachname, wenn es zusätzlich eine Vorname-Spalte gibt
    if (taken.first != null && taken.full != null && taken.last == null) { taken.last = taken.full; delete taken.full; }
    cols = taken;
    for (const [f, i] of Object.entries(cols)) mapping.push({ col: clean(table[0][i]), label: LABEL[f] });
    table[0].forEach((c, i) => { if (!Object.values(cols).includes(i) && clean(c)) ignored.push(clean(c)); });
  } else {
    // Ohne Kopfzeile: Spalte 1 = Name; weitere Spalten werden erkannt (Begleitung, Kategorie, sonst Tisch/Notiz).
    const w = Math.max(...table.map((r) => r.length));
    cols.full = 0;
    if (w >= 2) {
      const sample = table.slice(0, 20).map((r) => clean(r[1]));
      const looksLast = sample.every((s) => s && !/\d/.test(s) && s.split(' ').length <= 3 && !CATS.some(([, re]) => re.test(s)));
      if (looksLast && sample.filter(Boolean).length) { cols.first = 0; cols.last = 1; delete cols.full; }
    }
    const start = cols.last != null ? 2 : 1;
    for (let i = start; i < w; i++) {
      const vals = table.slice(0, 30).map((r) => clean(r[i])).filter(Boolean);
      if (!vals.length) continue;
      if (vals.every((v) => /^(\+?\d{1,2}|ja|nein|yes|no|x)$/i.test(v)) && cols.plus == null) cols.plus = i;
      else if (vals.every((v) => CATS.some(([, re]) => re.test(v))) && cols.cat == null) cols.cat = i;
      else if (cols.table == null && vals.every((v) => /^\w{1,6}$/.test(v))) cols.table = i;
      else if (cols.note == null) cols.note = i;
    }
    for (const [f, i] of Object.entries(cols)) mapping.push({ col: `Spalte ${i + 1}`, label: LABEL[f] });
  }

  const seen = new Set(existingNames.map((n) => clean(n).toLowerCase()));
  const rows = [], skipped = [];
  let dupes = 0;
  const get = (r, k) => (cols[k] != null ? clean(r[cols[k]]) : '');
  for (const r of data) {
    let name, plus = 0, cat = null;
    if (cols.first != null || cols.last != null) {
      const f = get(r, 'first'), l = get(r, 'last');
      const x = parseNameCell(`${f} ${l}`.trim());
      name = clean(`${f} ${l}`);
      if (!f || !l) { skipped.push({ text: name || clean(r.join(' ')), reason: 'Vor- oder Nachname fehlt' }); continue; }
      plus = x.plus; if (plus) name = x.name; cat = x.cat;
    } else {
      const x = parseNameCell(get(r, 'full'));
      name = x.name; plus = x.plus; cat = x.cat;
    }
    if (cols.plus != null) plus = Math.max(plus, parsePlus(r[cols.plus]));
    if (!hasFullName(name)) { skipped.push({ text: name || clean(r.join(' ')), reason: 'Nachname fehlt' }); continue; }
    let note = get(r, 'note');
    let c = cat;
    if (cols.cat != null) { const m = mapCat(r[cols.cat]); c = m.cat; if (m.unknown) note = clean(`${m.unknown} ${note}`); }
    const key = name.toLowerCase();
    if (seen.has(key)) { dupes++; skipped.push({ text: name, reason: 'bereits vorhanden / doppelt' }); continue; }
    seen.add(key);
    rows.push({ name, plus: Math.min(50, plus), cat: c || 'Gast', table: get(r, 'table'), note });
  }
  return { rows, skipped, mapping, ignored, dupes };
}

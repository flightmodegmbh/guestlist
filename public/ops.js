// Gemeinsame Logik: läuft im Browser (optimistische Anzeige) und auf dem Server (verbindlich).
export const CATS = ['Gast', 'VIP', 'Presse', 'Artist', 'Crew'];
const clip = (s, n) => String(s ?? '').slice(0, n);
const okId = (s) => typeof s === 'string' && /^[\w-]{1,40}$/.test(s);
const okTok = (s) => typeof s === 'string' && /^[A-Za-z0-9]{20,64}$/.test(s);
const okDate = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '');
// Vor- und Nachname sind Pflicht: mindestens zwei Wörter, jedes mit einem Buchstaben.
export const hasFullName = (n) => { const p = String(n ?? '').trim().split(/\s+/); return p.length >= 2 && p.every((x) => /\p{L}/u.test(x)); };
const int = (v, min, max, d = 0) => Math.min(max, Math.max(min, parseInt(v) || d));

function clean(g) {
  return {
    name: clip(g.name, 120).trim(),
    plus: int(g.plus, 0, 50),
    cat: CATS.includes(g.cat) ? g.cat : 'Gast',
    table: clip(g.table, 30).trim(),
    note: clip(g.note, 200).trim(),
  };
}
const cleanEv = (o) => ({ name: clip(o.name, 80).trim(), date: okDate(o.date), venue: clip(o.venue, 80).trim(), cap: int(o.cap, 0, 100000) });
const cleanList = (o) => ({ name: clip(o.name, 80).trim(), quota: int(o.quota, 1, 500, 10), until: okDate(o.until), open: o.open !== false });

// Tür-Zugang darf ausschliesslich ein- und auschecken. Alles andere ist Admin-only.
export const isDoorOp = (op) => op && op.t === 'checkin';

export function applyOp(S, op) {
  if (!op || typeof op !== 'object') return;
  const ev = S.events[op.eid];
  if (ev && !ev.lists) ev.lists = [];
  switch (op.t) {
    case 'addEvent':
      if (okId(op.eid) && !ev) { const e = cleanEv(op); S.events[op.eid] = { ...e, name: e.name || 'Event', guests: [], lists: [] }; }
      break;
    case 'editEvent':
      if (ev) { const e = cleanEv(op); Object.assign(ev, { ...e, name: e.name || ev.name }); }
      break;
    case 'deleteEvent':
      if (ev && Object.keys(S.events).length > 1) { delete S.events[op.eid]; if (S.doorEid === op.eid) delete S.doorEid; }
      break;
    case 'setDoorEvent':
      if (ev) S.doorEid = op.eid;
      break;
    case 'upsert': {
      if (!ev || !op.g || !okId(op.g.id)) break;
      const f = clean(op.g);
      if (!hasFullName(f.name)) break;
      const g = ev.guests.find((x) => x.id === op.g.id);
      if (g) Object.assign(g, f);
      else {
        // Optional: direkt in eine Einladungsliste eintragen (nur beim Neuanlegen)
        const lid = op.g.list && ev.lists.some((l) => l.id === op.g.list) ? { list: op.g.list } : {};
        ev.guests.push({ id: op.g.id, in: false, ...f, ...lid });
      }
      break;
    }
    case 'import':
      if (!ev || !Array.isArray(op.gs)) break;
      for (const x of op.gs.slice(0, 500)) {
        if (!okId(x.id) || ev.guests.some((g) => g.id === x.id)) continue;
        const f = clean(x);
        if (hasFullName(f.name)) ev.guests.push({ id: x.id, in: false, ...f });
      }
      break;
    case 'delete':
      if (ev) ev.guests = ev.guests.filter((g) => g.id !== op.gid);
      break;
    case 'checkin': {
      const g = ev && ev.guests.find((x) => x.id === op.gid);
      if (!g) break;
      if (op.in) { g.in = true; g.inAt = +op.at || Date.now(); g.inCount = int(op.count, 1, 51, 1); }
      else { g.in = false; delete g.inAt; delete g.inCount; }
      break;
    }
    case 'reset':
      if (ev) ev.guests.forEach((g) => { g.in = false; delete g.inAt; delete g.inCount; });
      break;
    // ----- Einladungslisten -----
    case 'addList':
      if (ev && op.l && okId(op.l.id) && okTok(op.l.token) && !ev.lists.some((l) => l.id === op.l.id)) {
        const c = cleanList(op.l);
        ev.lists.push({ id: op.l.id, token: op.l.token, ...c, name: c.name || 'Liste' });
      }
      break;
    case 'editList': {
      const l = ev && ev.lists.find((x) => x.id === op.lid);
      if (l) { const c = cleanList(op.l || {}); Object.assign(l, { ...c, name: c.name || l.name }); }
      break;
    }
    case 'regenList': {
      const l = ev && ev.lists.find((x) => x.id === op.lid);
      if (l && okTok(op.token)) l.token = op.token;
      break;
    }
    case 'delList':
      if (ev) {
        ev.lists = ev.lists.filter((l) => l.id !== op.lid);
        if (op.rmGuests) ev.guests = ev.guests.filter((g) => g.list !== op.lid);
        else ev.guests.forEach((g) => { if (g.list === op.lid) delete g.list; });
      }
      break;
  }
}

/* ---------- Öffentliche Einladungslinks (nur Server) ---------- */
export function findList(S, token) {
  if (!okTok(token)) return null;
  for (const [eid, ev] of Object.entries(S.events))
    for (const l of ev.lists || []) if (l.token === token) return { eid, ev, l };
  return null;
}
export function isLocked(l) {
  if (!l.open) return true;
  if (l.until && Date.now() > Date.parse(l.until + 'T23:59:59+01:00')) return true;
  return false;
}
export const MAX_PLUS = 5; // max. Begleitpersonen pro Eintrag über Einladungslinks
const persons = (g) => 1 + (+g.plus || 0);
// Belegte Plätze = Personen inkl. Begleitung
export const listUsed = (ev, l) => ev.guests.filter((g) => g.list === l.id).reduce((a, g) => a + persons(g), 0);

// Gibt null bei Erfolg zurück, sonst einen Fehlertext.
export function applyPublic(S, token, p) {
  const f = findList(S, token);
  if (!f) return 'Link ungültig';
  const { ev, l } = f;
  if (isLocked(l)) return 'Diese Liste ist geschlossen.';
  const mine = ev.guests.filter((g) => g.list === l.id);
  const free = l.quota - listUsed(ev, l);
  const plural = (n) => (n === 1 ? 'Person' : 'Personen');
  if (p.t === 'add') {
    // entries: [{name, plus}] (oder names: [string] ohne Begleitung)
    const raw = Array.isArray(p.entries) ? p.entries : (Array.isArray(p.names) ? p.names.map((n) => ({ name: n, plus: 0 })) : []);
    const entries = raw.slice(0, 100).map((e) => ({ name: clip(e && e.name, 120).replace(/\s+/g, ' ').trim(), plus: int(e && e.plus, 0, MAX_PLUS) })).filter((e) => e.name);
    const bad = entries.find((e) => !hasFullName(e.name));
    if (bad) return `Bitte Vor- und Nachname angeben: «${bad.name}»`;
    const have = new Set(mine.map((g) => g.name.toLowerCase()));
    const fresh = [];
    for (const e of entries) { if (!have.has(e.name.toLowerCase())) { have.add(e.name.toLowerCase()); fresh.push(e); } }
    const need = fresh.reduce((a, e) => a + 1 + e.plus, 0);
    if (need > free) return free > 0 ? `Es ist nur noch Platz für ${free} ${plural(free)} (inkl. Begleitung).` : 'Alle Plätze sind belegt.';
    for (const e of fresh)
      ev.guests.push({ id: 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36), in: false, name: e.name, plus: e.plus, cat: 'Gast', table: '', note: '', list: l.id });
    return null;
  }
  const g = mine.find((x) => x.id === p.gid);
  if (!g) return 'Eintrag nicht gefunden';
  if (g.in) return 'Diese Person ist bereits eingecheckt.';
  if (p.t === 'del') { ev.guests = ev.guests.filter((x) => x !== g); return null; }
  if (p.t === 'edit') {
    if (p.name !== undefined) { const n = clip(p.name, 120).replace(/\s+/g, ' ').trim(); if (!hasFullName(n)) return 'Bitte Vor- und Nachname angeben.'; g.name = n; }
    if (p.plus !== undefined) {
      const np = int(p.plus, 0, MAX_PLUS);
      if (np - (+g.plus || 0) > free) return 'Keine weiteren Plätze frei.';
      g.plus = np;
    }
    return null;
  }
  return 'Unbekannte Aktion';
}

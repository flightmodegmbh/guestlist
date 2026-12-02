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

// Ops, die nur Admins ausführen dürfen (Tür-Zugang darf nur einchecken und Gäste anlegen/ändern).
export const isDoorOp = (op) => op && (op.t === 'checkin' || op.t === 'upsert');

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
      else ev.guests.push({ id: op.g.id, in: false, ...f });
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
export const listUsed = (ev, l) => ev.guests.filter((g) => g.list === l.id).length;

// Gibt null bei Erfolg zurück, sonst einen Fehlertext.
export function applyPublic(S, token, p) {
  const f = findList(S, token);
  if (!f) return 'Link ungültig';
  const { ev, l } = f;
  if (isLocked(l)) return 'Diese Liste ist geschlossen.';
  if (p.t === 'add') {
    const names = (Array.isArray(p.names) ? p.names : []).slice(0, 100).map((n) => clip(n, 120).replace(/\s+/g, ' ').trim()).filter(Boolean);
    const mine = ev.guests.filter((g) => g.list === l.id);
    const bad = names.find((n) => !hasFullName(n));
    if (bad) return `Bitte Vor- und Nachname angeben: «${bad}»`;
    const have = new Set(mine.map((g) => g.name.toLowerCase()));
    const fresh = [];
    for (const n of names) { if (!have.has(n.toLowerCase())) { have.add(n.toLowerCase()); fresh.push(n); } }
    const free = l.quota - mine.length;
    if (fresh.length > free) return free > 0 ? `Es sind nur noch ${free} Plätze frei.` : 'Alle Plätze sind belegt.';
    for (const n of fresh)
      ev.guests.push({ id: 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36), in: false, name: n, plus: 0, cat: 'Gast', table: '', note: '', list: l.id });
    return null;
  }
  const g = ev.guests.find((x) => x.id === p.gid && x.list === l.id);
  if (!g) return 'Eintrag nicht gefunden';
  if (g.in) return 'Diese Person ist bereits eingecheckt.';
  if (p.t === 'del') { ev.guests = ev.guests.filter((x) => x !== g); return null; }
  if (p.t === 'edit') { const n = clip(p.name, 120).trim(); if (!hasFullName(n)) return 'Bitte Vor- und Nachname angeben.'; g.name = n; return null; }
  return 'Unbekannte Aktion';
}

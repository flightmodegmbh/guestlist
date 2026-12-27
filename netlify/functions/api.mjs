import { getStore } from '@netlify/blobs';
import { applyOp, applyPublic, findList, isLocked, listUsed, isDoorOp } from '../../public/ops.js';

const KEY = 'state';
const json = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function safeEq(a, b) {
  if (!b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function load(store) {
  const r = await store.getWithMetadata(KEY, { type: 'json', consistency: 'strong' });
  if (r) return { state: r.data, etag: r.etag };
  const state = { v: 1, events: { e1: { name: 'Mein Event', date: '', venue: '', cap: 0, guests: [], lists: [] } } };
  const w = await store.setJSON(KEY, state, { onlyIfNew: true });
  if (w.modified) return { state, etag: w.etag };
  return load(store);
}

// Optimistisches Schreiben mit Wiederholung bei gleichzeitigen Änderungen.
async function mutate(store, fn) {
  for (let i = 0; i < 8; i++) {
    const cur = await load(store);
    const state = structuredClone(cur.state);
    const res = fn(state);
    if (res && res.abort) return res;
    state.v++;
    const w = await store.set(KEY, JSON.stringify(state), { onlyIfMatch: cur.etag });
    if (w.modified) return { state };
  }
  return { abort: 'Konflikt, bitte erneut versuchen', status: 409 };
}

// Welches Event der Tür-Zugang sieht (vom Admin gesetzt, sonst das erste).
const doorEidOf = (state) => (state.doorEid && state.events[state.doorEid] ? state.doorEid : Object.keys(state.events)[0]);

// Tür-Zugang sieht nur das aktive Event und keine Einladungslinks.
function forRole(state, role) {
  if (role === 'admin') return { ...state, role };
  const eid = doorEidOf(state);
  const e = structuredClone(state.events[eid]);
  e.lists = (e.lists || []).map(({ token, ...rest }) => rest);
  return { v: state.v, events: { [eid]: e }, doorEid: eid, role };
}

export default async (req) => {
  const store = getStore('guestlist');
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\//, '');

  /* ---------- Öffentlich: Einladungslink (kein Code, nur Token) ---------- */
  if (path.startsWith('p/')) {
    const token = path.slice(2);
    if (req.method === 'GET') {
      const { state } = await load(store);
      const f = findList(state, token);
      if (!f) return json({ error: 'Link ungültig' }, 404);
      const { ev, l } = f;
      return json({
        event: { name: ev.name, date: ev.date, venue: ev.venue },
        list: { name: l.name, quota: l.quota, until: l.until, locked: isLocked(l), used: listUsed(ev, l) },
        guests: ev.guests.filter((g) => g.list === l.id).map((g) => ({ id: g.id, name: g.name, plus: g.plus || 0, in: !!g.in })),
      });
    }
    if (req.method === 'POST') {
      let body;
      try { body = await req.json(); } catch { return json({ error: 'Ungültige Anfrage' }, 400); }
      const res = await mutate(store, (state) => {
        const err = applyPublic(state, token, body || {});
        if (err) return { abort: err, status: 400 };
      });
      if (res.abort) return json({ error: res.abort }, res.status || 400);
      const f = findList(res.state, token);
      return json({
        ok: true,
        guests: f.ev.guests.filter((g) => g.list === f.l.id).map((g) => ({ id: g.id, name: g.name, plus: g.plus || 0, in: !!g.in })),
        used: listUsed(f.ev, f.l),
      });
    }
    return json({ error: 'not found' }, 404);
  }

  /* ---------- Intern: Admin- oder Tür-Zugang ---------- */
  const admin = Netlify.env.get('ACCESS_CODE');
  const door = Netlify.env.get('DOOR_CODE');
  if (!admin) return json({ error: 'ACCESS_CODE ist in Netlify nicht gesetzt' }, 503);
  const given = req.headers.get('x-access-code') || '';
  const role = safeEq(given, admin) ? 'admin' : safeEq(given, door || '') ? 'door' : null;
  if (!role) return json({ error: 'Zugangscode falsch' }, 401);

  if (req.method === 'GET' && path === 'state') {
    const { state } = await load(store);
    const v = +url.searchParams.get('v') || 0;
    return state.v === v ? json({ same: true, v, role }) : json(forRole(state, role));
  }

  if (req.method === 'POST' && path === 'ops') {
    let body;
    try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    if (!Array.isArray(body.ops) || body.ops.length > 100) return json({ error: 'bad ops' }, 400);
    const res = await mutate(store, (state) => {
      const door = doorEidOf(state);
      for (const op of body.ops) {
        if (role !== 'admin' && !(isDoorOp(op) && op.eid === door)) continue;
        try { applyOp(state, op); } catch {}
      }
    });
    if (res.abort) return json({ error: res.abort }, res.status || 400);
    return json(forRole(res.state, role));
  }
  return json({ error: 'not found' }, 404);
};

export const config = { path: '/api/*' };

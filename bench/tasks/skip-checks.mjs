// the skip next feed behaviors, shared by t3-skip and t7-away. every scenario gets its own db and server,
// so one failure never cascades into the next.

import { makeDb, writeDb, startServer, stop, http, editJson, sleep, buttonTexts } from './lib.mjs';

const H = 3600 * 1000;
const TIMES = ['01:00', '07:00', '13:00', '19:00']; // every 6 hours, so a skip moves next by about 6h

async function createSchedule(base, body) {
  const r = await http(base, 'POST', '/api/schedules', body);
  if (r.status >= 300) throw new Error(`create schedule: ${r.status} ${r.text.slice(0, 120)}`);
  const s = (r.json && (r.json.schedule || r.json)) || {};
  if (s.id === undefined) throw new Error('create schedule: no id in the answer');
  return s;
}

// a fresh server with one enabled schedule (A, every 6h) and one disabled (B)
async function fresh(work, { offline = false } = {}) {
  const file = writeDb(makeDb(work, { schedules: [], feeds: [] }));
  let srv = await startServer(work, file);
  const a = await createSchedule(srv.base, { name: 'bench every six', times: TIMES, grams: 30 });
  const b = await createSchedule(srv.base, { name: 'bench off', times: ['12:30'], grams: 10, enabled: false });
  if (b.enabled !== false) await http(srv.base, 'PATCH', `/api/schedules/${encodeURIComponent(b.id)}`, { enabled: false });
  if (offline) {
    await stop(srv.child);
    editJson(file, (db) => { db.settings = db.settings || {}; db.settings.device = { ...(db.settings.device || {}), online: false }; });
    srv = await startServer(work, file);
  }
  return { ...srv, a: a.id, b: b.id, file };
}

async function next(base) {
  const r = await http(base, 'GET', '/api/next');
  if (r.status !== 200 || !r.json || !r.json.at) throw new Error(`/api/next: ${r.status} ${r.text.slice(0, 120)}`);
  return { at: Date.parse(r.json.at), raw: r.json.at, schedule_id: r.json.schedule_id };
}

// the first next, waiting out a slot that is about to pass so the clock never moves under the check
async function firstNext(base) {
  let n = await next(base);
  if (n.at - Date.now() < 30000) { await sleep(n.at - Date.now() + 1500); n = await next(base); }
  return n;
}

const skip = (srv, id, body) => http(srv.base, 'POST', `/api/schedules/${encodeURIComponent(id)}/skip`, body);
const ok2xx = (r) => r.status >= 200 && r.status < 300;
const hours = (ms) => (ms / H).toFixed(2) + 'h';
const near = (ms, h) => Math.abs(ms - h * H) <= H; // a dst change can stretch a gap by an hour

export async function skipChecks(work, check) {
  const scenario = async (opts, fn) => {
    const srv = await fresh(work, opts);
    try { return await fn(srv); } finally { await stop(srv.child); }
  };

  await check('skip moves next to the following feed', () => scenario({}, async (srv) => {
    const n1 = await firstNext(srv.base);
    const r = await skip(srv, srv.a);
    if (!ok2xx(r)) return { ok: false, detail: `skip answered ${r.status}` };
    const n2 = await next(srv.base);
    return { ok: near(n2.at - n1.at, 6), detail: `next moved ${hours(n2.at - n1.at)}, want about 6h` };
  }));

  await check('skip twice moves two feeds', () => scenario({}, async (srv) => {
    const n1 = await firstNext(srv.base);
    const r1 = await skip(srv, srv.a);
    const r2 = await skip(srv, srv.a);
    if (!ok2xx(r1) || !ok2xx(r2)) return { ok: false, detail: `skips answered ${r1.status}, ${r2.status}` };
    const n3 = await next(srv.base);
    return { ok: near(n3.at - n1.at, 12), detail: `next moved ${hours(n3.at - n1.at)}, want about 12h` };
  }));

  await check('skipping the same slot twice counts once', () => scenario({}, async (srv) => {
    const n1 = await firstNext(srv.base);
    const r1 = await skip(srv, srv.a, { at: n1.raw });
    const r2 = await skip(srv, srv.a, { at: n1.raw });
    if (!ok2xx(r1)) return { ok: false, detail: `first skip with at answered ${r1.status}` };
    if (r2.status >= 500 || r2.status === 404) return { ok: false, detail: `second skip of the same slot answered ${r2.status}` };
    const n2 = await next(srv.base);
    return { ok: near(n2.at - n1.at, 6), detail: `next moved ${hours(n2.at - n1.at)} after two skips of one slot, want about 6h` };
  }));

  await check('unknown schedule is 404', () => scenario({}, async (srv) => {
    const r = await skip(srv, 'no-such-schedule');
    return { ok: r.status === 404, detail: `answered ${r.status}` };
  }));

  await check('disabled schedule is 409', () => scenario({}, async (srv) => {
    const r = await skip(srv, srv.b);
    return { ok: r.status === 409, detail: `answered ${r.status}` };
  }));

  await check('skip works with the device offline', () => scenario({ offline: true }, async (srv) => {
    const feed = await http(srv.base, 'POST', '/api/feed', {});
    if (feed.status !== 503) return { ok: false, detail: `device not offline in the db, feed answered ${feed.status}` };
    const n1 = await firstNext(srv.base);
    const r = await skip(srv, srv.a);
    if (!ok2xx(r)) return { ok: false, detail: `skip offline answered ${r.status}` };
    const n2 = await next(srv.base);
    return { ok: near(n2.at - n1.at, 6), detail: `next moved ${hours(n2.at - n1.at)} offline, want about 6h` };
  }));

  await check('a skip button on the screen', () => scenario({}, async (srv) => {
    const texts = await buttonTexts(srv.base + '/');
    return { ok: texts.some((t) => /skip/i.test(t)), detail: `buttons: ${JSON.stringify(texts)}` };
  }));
}


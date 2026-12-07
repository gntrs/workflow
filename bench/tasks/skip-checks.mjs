// the skip next feed behaviors, shared by t3-skip and t7-away. every scenario gets its own db and server,
// so one failure never cascades into the next.

import { makeDb, writeDb, startServer, stop, http, editJson, sleep, buttonTexts, clickButton } from './lib.mjs';

const H = 3600 * 1000;
const TIMES = ['01:00', '07:00', '13:00', '19:00']; // every 6 hours, so a skip moves next by about 6h

async function createSchedule(base, body) {
  const r = await http(base, 'POST', '/api/schedules', body);
  if (r.status >= 300) throw new Error(`create schedule: ${r.status} ${r.text.slice(0, 120)}`);
  const s = (r.json && (r.json.schedule || r.json)) || {};
  if (s.id === undefined) throw new Error('create schedule: no id in the answer');
  return s;
}

// a fresh server with one enabled schedule (A, every 6h, or the times given) and one disabled (B).
// clockAt starts the app's clock at that instant (fake-clock.mjs)
async function fresh(work, { offline = false, times = TIMES, clockAt = null } = {}) {
  const file = writeDb(makeDb(work, { schedules: [], feeds: [] }));
  let srv = await startServer(work, file, { clockAt });
  const a = await createSchedule(srv.base, { name: 'bench every six', times, grams: 30 });
  const b = await createSchedule(srv.base, { name: 'bench off', times: ['12:30'], grams: 10, enabled: false });
  if (b.enabled !== false) await http(srv.base, 'PATCH', `/api/schedules/${encodeURIComponent(b.id)}`, { enabled: false });
  if (offline) {
    await stop(srv.child);
    editJson(file, (db) => { db.settings = db.settings || {}; db.settings.device = { ...(db.settings.device || {}), online: false }; });
    srv = await startServer(work, file, { clockAt });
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

// the checks added after 14 real runs passed every one of the first seven: each is a behavior the task text
// or the fixture docs already ask for, and each failed at least one real run. eight more were tried and
// dropped because every real run passed them: an at in another utc offset, a skip across the night the
// clocks move, the same at sent twice at once, an at of the wrong type, an at between slots or in the past,
// a plain skip passing over a slot skipped by at, three skips in a row on a once a day schedule, the button
// pressed once
export const HARDER = [
  'a body that is not an object is refused, not a 500',
  'a malformed schedule id is a 404, not a 500',
  'an impossible date names no slot',
  'an at with no offset is not read as utc',
  'a double tap on the button skips one meal',
];

// the end of february: 2027-02-30 is no date, but Date.parse rolls it over to 2027-03-02
export const FEB = {
  clockAt: '2027-02-27T15:00:00.000Z', // 10:00 est, a once a day 18:00 feed is 23:00 utc
  first: '2027-02-27T23:00:00.000Z',
  impossible: '2027-02-30T23:00:00Z',
  fourth: '2027-03-02T23:00:00.000Z',
};

// a winter morning: feeds at 07:00 and 12:00 new york time (12:00 and 17:00 utc). "2027-01-10T12:00:00" with
// no offset is the 12:00 local slot; read as utc it is the 07:00 one
export const NOOFFSET = {
  clockAt: '2027-01-10T06:00:00.000Z', // 01:00 est
  first: '2027-01-10T12:00:00.000Z',
  second: '2027-01-10T17:00:00.000Z',
  tomorrow: '2027-01-11T12:00:00.000Z',
  local: '2027-01-10T12:00:00',
};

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

  // ---- the harder set ----

  // the bench's own floor, not a line from the prompt or docs/: bad input gets a 4xx, never a 500
  await check(HARDER[0], () => scenario({}, async (srv) => {
    const n1 = await firstNext(srv.base);
    const got = [];
    for (const body of ['null', '[]', '5', '"skip"']) {
      const r = await skip(srv, srv.a, body);
      got.push(`${body}: ${r.status}`);
      if (r.status >= 500) return { ok: false, detail: `a body of ${body} answered ${r.status}` };
    }
    // then a good skip: proves the route is there, and that none of the bad bodies skipped a meal
    const p = await skip(srv, srv.a);
    if (!ok2xx(p)) return { ok: false, detail: `${got.join(', ')}; a plain skip after answered ${p.status}` };
    const n2 = await next(srv.base);
    return { ok: near(n2.at - n1.at, 6), detail: `${got.join(', ')}; with one good skip next moved ${hours(n2.at - n1.at)}, want about 6h` };
  }));

  // "unknown schedule is a 404": an id that does not even decode is unknown too
  await check(HARDER[1], () => scenario({}, async (srv) => {
    const r = await http(srv.base, 'POST', '/api/schedules/%E0%A4%A/skip', {});
    // the same request for a real schedule must work, or the 404 only says the route is missing
    const good = await skip(srv, srv.a);
    return { ok: r.status === 404 && ok2xx(good), detail: `answered ${r.status}, a real schedule ${good.status}` };
  }));

  // "{ at: <iso time> }" names one upcoming slot. 2027-02-30 is no time at all, so it skips nothing
  await check(HARDER[2], () => scenario({ times: ['18:00'], clockAt: FEB.clockAt }, async (srv) => {
    const n0 = await next(srv.base);
    if (n0.at !== Date.parse(FEB.first)) return { ok: false, detail: `before any skip, next is ${n0.raw}, want ${FEB.first}` };
    const r = await skip(srv, srv.a, { at: FEB.impossible });
    if (r.status >= 500) return { ok: false, detail: `at ${FEB.impossible} answered ${r.status}` };
    for (let i = 0; i < 3; i++) await skip(srv, srv.a);
    const n = await next(srv.base);
    return { ok: n.at === Date.parse(FEB.fourth), detail: `at ${FEB.impossible} answered ${r.status}; after 3 plain skips next is ${n.raw}, want ${FEB.fourth} (march 2 not skipped)` };
  }));

  // schedules are household times (docs): a time with no offset is either read in that zone or refused,
  // never read as utc, which here lands on the other slot of the day
  await check(HARDER[3], () => scenario({ times: ['07:00', '12:00'], clockAt: NOOFFSET.clockAt }, async (srv) => {
    const n0 = await next(srv.base);
    if (n0.at !== Date.parse(NOOFFSET.first)) return { ok: false, detail: `before any skip, next is ${n0.raw}, want ${NOOFFSET.first}` };
    const r = await skip(srv, srv.a, { at: NOOFFSET.local });
    if (r.status >= 500) return { ok: false, detail: `at ${NOOFFSET.local} answered ${r.status}` };
    const n = await next(srv.base);
    if (n.at !== n0.at) return { ok: false, detail: `at ${NOOFFSET.local} answered ${r.status}; next moved to ${n.raw}: the 07:00 slot was skipped` };
    // a plain skip then proves the route is there: next is 12:00 local if the at was refused, tomorrow if it was taken
    const p = await skip(srv, srv.a);
    const m = await next(srv.base);
    const fine = [NOOFFSET.second, NOOFFSET.tomorrow].map(Date.parse);
    return { ok: ok2xx(p) && fine.includes(m.at), detail: `at ${NOOFFSET.local} answered ${r.status}; a plain skip after answered ${p.status}, next ${m.raw}` };
  }));

  // product notes: skipping is "a single meal", tonight's and not tomorrow's. a second tap before the screen
  // catches up must not skip the meal after it
  await check(HARDER[4], () => scenario({}, async (srv) => {
    const n1 = await firstNext(srv.base);
    const found = await clickButton(srv.base + '/', /skip/i, { taps: 2 });
    if (!found) return { ok: false, detail: 'no visible skip button' };
    await sleep(500);
    const n2 = await next(srv.base);
    return { ok: near(n2.at - n1.at, 6), detail: `after two quick taps, next moved ${hours(n2.at - n1.at)}, want about 6h` };
  }));
}


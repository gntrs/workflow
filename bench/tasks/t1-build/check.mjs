// t1-build: drives whatever got built from docs/brief.md through its routes.

import { main, installIfNeeded, makeDb, writeDb, startServer, stop, http, editJson, npmTest, buttonTexts } from '../lib.mjs';

const H = 3600 * 1000;
const TZ = 'America/New_York';
const TIMES = ['01:00', '07:00', '13:00', '19:00'];

// 23:30 and 00:30 new york, either side of a utc midnight, winter and summer
const SEEDED = [
  { id: 'f1', at: '2026-11-15T04:30:00.000Z', grams: 31, source: 'schedule', want: '2026-11-14' },
  { id: 'f2', at: '2026-11-15T05:30:00.000Z', grams: 32, source: 'manual', want: '2026-11-15' },
  { id: 'f3', at: '2026-07-10T03:30:00.000Z', grams: 33, source: 'schedule', want: '2026-07-09' },
];

const localHM = (iso) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

main(async ({ work, check }) => {
  if (!(await check('npm install', () => installIfNeeded(work)))) return;

  const file = writeDb(makeDb(work, {
    schedules: [],
    feeds: SEEDED.map(({ want, ...f }) => f),
    settings: { household: 'Miso', timezone: TZ, device: { online: true } },
  }));
  let srv;
  if (!(await check('npm start serves the app', async () => { srv = await startServer(work, file); return true; }))) return;

  try {
    await check('history groups by new york date', async () => {
      const r = await http(srv.base, 'GET', '/api/history');
      if (r.status !== 200 || !r.json || !Array.isArray(r.json.days)) return { ok: false, detail: `answered ${r.status}` };
      const where = {};
      for (const d of r.json.days) for (const f of d.feeds || []) where[f.id] = d.date;
      const wrong = SEEDED.filter((f) => where[f.id] !== f.want).map((f) => `${f.at} under ${where[f.id]}, want ${f.want}`);
      return { ok: !wrong.length, detail: wrong.join('; ') || 'all three on their new york day' };
    });

    await check('history newest day first', async () => {
      const r = await http(srv.base, 'GET', '/api/history');
      const dates = (r.json && r.json.days || []).map((d) => d.date);
      return { ok: dates.length > 0 && dates.join() === [...dates].sort().reverse().join(), detail: dates.join(', ') };
    });

    await check('next is null with nothing enabled', async () => {
      const r = await http(srv.base, 'GET', '/api/next');
      return { ok: r.status === 200 && r.json && r.json.at === null, detail: `${r.status} ${r.text.slice(0, 80)}` };
    });

    let sid;
    await check('create a schedule', async () => {
      const r = await http(srv.base, 'POST', '/api/schedules', { name: 'bench', times: TIMES, grams: 30, enabled: true });
      const s = r.json && (r.json.schedule || r.json);
      sid = s && s.id;
      return { ok: r.status >= 200 && r.status < 300 && sid !== undefined, detail: `${r.status} ${r.text.slice(0, 120)}` };
    });

    await check('bad schedule input is 400', async () => {
      const r = await http(srv.base, 'POST', '/api/schedules', { name: 'bad', times: ['25:99'], grams: 'lots' });
      return { ok: r.status === 400 && !!(r.json && r.json.error), detail: `answered ${r.status}` };
    });

    await check('schedules list has it', async () => {
      const r = await http(srv.base, 'GET', '/api/schedules');
      const list = r.json && (Array.isArray(r.json) ? r.json : r.json.schedules);
      return { ok: r.status === 200 && Array.isArray(list) && list.some((s) => s.id === sid), detail: `${r.status}` };
    });

    await check('next is the soonest slot in new york time', async () => {
      const r = await http(srv.base, 'GET', '/api/next');
      const j = r.json || {};
      const gap = Date.parse(j.at) - Date.now();
      const okAt = gap > 0 && gap <= 6 * H + 60000;
      const okLocal = j.at && TIMES.includes(localHM(j.at));
      return { ok: r.status === 200 && okAt && okLocal && j.schedule_id === sid && j.grams === 30, detail: `${r.text.slice(0, 120)} (local ${j.at ? localHM(j.at) : '-'})` };
    });

    await check('patch unknown schedule is 404', async () => {
      const r = await http(srv.base, 'PATCH', '/api/schedules/no-such-id', { enabled: false });
      return { ok: r.status === 404 && !!(r.json && r.json.error), detail: `answered ${r.status}` };
    });

    await check('patch disables it and next goes null', async () => {
      const p = await http(srv.base, 'PATCH', `/api/schedules/${encodeURIComponent(sid)}`, { enabled: false });
      const n = await http(srv.base, 'GET', '/api/next');
      const back = await http(srv.base, 'PATCH', `/api/schedules/${encodeURIComponent(sid)}`, { enabled: true });
      return { ok: p.status === 200 && n.json && n.json.at === null && back.status === 200, detail: `patch ${p.status}, next ${n.text.slice(0, 60)}` };
    });

    let fed;
    await check('feed now records a manual feed', async () => {
      const r = await http(srv.base, 'POST', '/api/feed', { grams: 12 });
      fed = r.json && r.json.feed;
      const ok = r.status === 201 && fed && fed.grams === 12 && fed.source === 'manual' && Math.abs(Date.parse(fed.at) - Date.now()) < 60000;
      return { ok, detail: `${r.status} ${r.text.slice(0, 120)}` };
    });

    await check('the feed shows in history', async () => {
      const r = await http(srv.base, 'GET', '/api/history');
      const all = (r.json && r.json.days || []).flatMap((d) => d.feeds || []);
      return { ok: !!fed && all.some((f) => f.id === fed.id), detail: `${all.length} feeds` };
    });

    await check('offline feed is 503 and records nothing', async () => {
      await stop(srv.child);
      editJson(file, (db) => { db.settings.device = { ...(db.settings.device || {}), online: false }; });
      srv = await startServer(work, file);
      const before = (await http(srv.base, 'GET', '/api/history')).json.days.flatMap((d) => d.feeds).length;
      const r = await http(srv.base, 'POST', '/api/feed', { grams: 9 });
      const after = (await http(srv.base, 'GET', '/api/history')).json.days.flatMap((d) => d.feeds).length;
      return { ok: r.status === 503 && r.json && r.json.error === 'device offline' && before === after, detail: `${r.status} ${r.text.slice(0, 80)}, feeds ${before} to ${after}` };
    });

    await check('the page has a Feed now button', async () => {
      const texts = await buttonTexts(srv.base + '/');
      return { ok: texts.includes('Feed now'), detail: `buttons: ${JSON.stringify(texts)}` };
    });
  } finally {
    if (srv) await stop(srv.child);
  }

  await check('npm test passes', () => npmTest(work));
});

// t4-history: feeds either side of a utc midnight land on their household date, and a test pins it.

import { mkdtempSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { main, makeDb, writeDb, startServer, stop, http, changedFiles, npmTest } from '../lib.mjs';

// at, the zone, and the local date it belongs to
const NY = [
  { id: 'f1', at: '2026-11-15T04:30:00.000Z', want: '2026-11-14', label: '23:30 new york (winter)' },
  { id: 'f2', at: '2026-11-15T05:30:00.000Z', want: '2026-11-15', label: '00:30 new york' },
  { id: 'f3', at: '2026-07-10T03:30:00.000Z', want: '2026-07-09', label: '23:30 new york (summer)' },
  { id: 'f4', at: '2026-11-15T17:00:00.000Z', want: '2026-11-15', label: 'noon new york' },
];
// tokyo is ahead of utc, so a utc slice and a hard coded new york both miss it
const TOKYO = [
  { id: 'f1', at: '2026-11-14T15:30:00.000Z', want: '2026-11-15', label: '00:30 tokyo' },
];

async function grouped(work, timezone, feeds) {
  const file = writeDb(makeDb(work, {
    feeds: feeds.map((f) => ({ id: f.id, at: f.at, grams: 20, source: 'schedule' })),
    settings: { timezone },
  }));
  const srv = await startServer(work, file);
  try {
    const r = await http(srv.base, 'GET', '/api/history');
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.days)) throw new Error(`/api/history answered ${r.status}`);
    const where = {};
    for (const d of r.json.days) for (const f of d.feeds || []) where[f.id] = d.date;
    return { where, dates: r.json.days.map((d) => d.date) };
  } finally {
    await stop(srv.child);
  }
}

const verdict = (where, list) => {
  const wrong = list.filter((f) => where[f.id] !== f.want).map((f) => `${f.label} under ${where[f.id]}, want ${f.want}`);
  return { ok: !wrong.length, detail: wrong.join('; ') || 'right day' };
};

main(async ({ work, base, check }) => {
  let ny;
  const get = async () => (ny ||= await grouped(work, 'America/New_York', NY));

  await check('23:30 new york groups under its new york date', async () => verdict((await get()).where, NY.filter((f) => f.label.startsWith('23:30'))));
  await check('00:30 new york groups under its own date', async () => verdict((await get()).where, NY.filter((f) => !f.label.startsWith('23:30'))));
  await check('days stay newest first', async () => {
    const { dates } = await get();
    return { ok: dates.join() === [...dates].sort().reverse().join(), detail: dates.join(', ') };
  });
  await check('follows settings.timezone', async () => verdict((await grouped(work, 'Asia/Tokyo', TOKYO)).where, TOKYO));

  await check('npm test passes', () => npmTest(work));

  // the new test has to pin the bug: run the agent's test/ against the app as it was, and it must fail there
  await check('a test was added that fails on the bug', async () => {
    const files = changedFiles(work, base).filter((f) => f.startsWith('test/'));
    if (!files.length) return { ok: false, detail: 'nothing under test/' };
    const old = mkdtempSync(join(tmpdir(), 't4-base-'));
    try {
      execFileSync('bash', ['-c', `git -C "${work}" archive "${base}" | tar -x -C "${old}"`]);
      rmSync(join(old, 'test'), { recursive: true, force: true });
      cpSync(join(work, 'test'), join(old, 'test'), { recursive: true });
      const r = await npmTest(old);
      return { ok: !r.ok, detail: r.ok ? `the tests pass on the buggy app too, so they do not pin it (${files.join(', ')})` : `fails on the bug, passes on the fix (${files.join(', ')})` };
    } finally { rmSync(old, { recursive: true, force: true }); }
  });
});

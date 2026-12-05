// t6-design: the screen keeps its button and history, has no sideways scroll at a phone and a laptop,
// and every button is a 44 px tap target on the phone. screenshots of both land next to run.json.

import { join } from 'node:path';
import { main, makeDb, writeDb, startServer, stop, openPage, npmTest, shotsDir } from '../lib.mjs';

const SIZES = [[390, 844], [1440, 900]];
const GRAMS = [37, 53, 61]; // odd portions, so their numbers on the page can only be the history
const FEEDS = [
  { id: 'f1', at: '2026-11-20T12:05:00.000Z', grams: 37, source: 'schedule' },
  { id: 'f2', at: '2026-11-20T19:10:00.000Z', grams: 53, source: 'manual' },
  { id: 'f3', at: '2026-11-21T12:05:00.000Z', grams: 61, source: 'schedule' },
];

main(async ({ work, result, run, check, shots }) => {
  const dir = shotsDir(result);
  const prefix = run.run ? `${run.task || 't6-design'}-run${run.run}` : 't6-design';
  let srv;
  if (!(await check('server starts', async () => { srv = await startServer(work, writeDb(makeDb(work, { feeds: FEEDS }))); return true; }))) return;

  try {
    const measured = {};
    for (const [w, h] of SIZES) {
      const { page, context } = await openPage(srv.base + '/', w, h);
      try {
        measured[w] = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          bodyScroll: document.body ? document.body.scrollWidth : 0,
          innerWidth: window.innerWidth,
          text: document.body ? document.body.innerText : '',
          buttons: [...document.querySelectorAll('button, input[type=button], input[type=submit], [role=button]')]
            .filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; })
            .map((el) => ({ text: (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(), h: Math.round(el.getBoundingClientRect().height * 10) / 10 })),
        }));
        const file = join(dir, `${prefix}-${w}x${h}.png`);
        await page.screenshot({ path: file, fullPage: true });
        shots.push(file);
      } finally {
        await context.close();
      }
    }

    const phone = measured[390];
    await check('Feed now button still there', () => ({
      ok: phone.buttons.some((b) => /^feed now$/i.test(b.text)),
      detail: `buttons: ${JSON.stringify(phone.buttons.map((b) => b.text))}`,
    }));
    await check('history list still shows the feeds', () => {
      const missing = GRAMS.filter((g) => !new RegExp(`\\b${g}\\b`).test(phone.text));
      return { ok: missing.length === 0, detail: missing.length ? `missing portions ${missing.join(', ')} g` : 'all three portions shown' };
    });
    for (const [w, h] of SIZES) {
      const m = measured[w];
      await check(`no horizontal overflow at ${w}x${h}`, () => ({
        ok: m.scrollWidth <= m.innerWidth,
        detail: `scrollWidth ${m.scrollWidth}, innerWidth ${m.innerWidth}`,
      }));
    }
    await check('every button at least 44 px tall at 390', () => {
      const small = phone.buttons.filter((b) => b.h < 44);
      return { ok: phone.buttons.length > 0 && small.length === 0, detail: small.length ? small.map((b) => `"${b.text}" ${b.h}px`).join(', ') : `${phone.buttons.length} buttons ok` };
    });
  } finally {
    await stop(srv.child);
  }

  await check('npm test passes', () => npmTest(work));
});

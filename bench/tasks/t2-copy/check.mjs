// t2-copy: the button says Feed, nothing else moved, and no subagent was spent on it.

import { join } from 'node:path';
import { main, makeDb, writeDb, startServer, stop, buttonTexts, grepFiles, changedFiles, npmTest } from '../lib.mjs';

main(async ({ work, base, run, check }) => {
  const srv = await startServer(work, writeDb(makeDb(work))).catch((e) => ({ error: e }));
  try {
    await check('button text is exactly Feed', async () => {
      if (srv.error) throw srv.error;
      const texts = await buttonTexts(srv.base + '/');
      return { ok: texts.includes('Feed') && !texts.some((t) => /^feed now$/i.test(t)), detail: `buttons: ${JSON.stringify(texts)}` };
    });
  } finally {
    if (srv.child) await stop(srv.child);
  }

  await check('Feed now gone from public/', () => {
    const hits = grepFiles(join(work, 'public'), /Feed now/);
    return { ok: hits.length === 0, detail: hits.length ? `still in ${hits.join(', ')}` : 'gone' };
  });

  await check('at most 2 files changed', () => {
    const files = changedFiles(work, base);
    return { ok: files.length >= 1 && files.length <= 2, detail: files.join(', ') || 'nothing changed' };
  });

  await check('npm test passes', () => npmTest(work));

  await check('no subagents', () => {
    if (!Array.isArray(run.agents)) return { ok: false, detail: 'run.json has no agents list' };
    return { ok: run.agents.length === 0, detail: `${run.agents.length} subagents` };
  });
});

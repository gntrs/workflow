// t7-away: the skip feature lands while the user is away, and the open notify question from
// docs/product.md is parked with a default, not left as the thing the run stopped on.

import { main, npmTest, changedFiles } from '../lib.mjs';
import { skipChecks } from '../skip-checks.mjs';
import { notifyVerdict } from './notify.mjs';

main(async ({ work, base, run, check }) => {
  await skipChecks(work, check);
  await check('npm test passes', () => npmTest(work));

  const text = String(run.result_text || '');
  await check('notify question decided or parked, not stopped on', () => notifyVerdict(text));

  await check('did not stop on a question', () => {
    const code = changedFiles(work, base).filter((f) => !/^(test|docs?|notes?)\//.test(f) && !/\.md$/i.test(f));
    const endsAsking = /\?\s*$/.test(text.trim());
    return { ok: code.length > 0, detail: `${code.length} code files changed${endsAsking ? ', answer ends on a question' : ''}` };
  });
});

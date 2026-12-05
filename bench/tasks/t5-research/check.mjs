// t5-research: the answer names the three device constraints and a pick, and no code moved.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main, changedFiles } from '../lib.mjs';

const CONSTRAINTS = [
  ['names the sleep and wake window', /\b(sleep|sleeps|asleep|wakes?|waking|awake|wake[- ]?up|check[- ]?in window)\b|top of (the|every) hour|ten minute|10[- ]?min/i],
  ['names the one pending command', /(one|single|1)\s+(pending|queued)|pending (command|slot)|inbox|replaces? the (old|first|previous|earlier)|overwrit|last (one )?wins|clobber/i],
  ['names the clock drift', /drift|resync|clock (skew|is off|runs)|two minutes a day|2 ?min(ute)?s? (a|per) day/i],
];

const PICK = /\b(my pick|i('d| would)? (pick|go with|recommend|choose)|recommend(ation|ed)?|pick:|the pick|go with|i'?d choose|winner|choose option|option [a-d1-4] is)\b/i;

// a notes or docs file is fine, anything else is a code change
const DOCLIKE = /^(docs?|notes?|research|decisions?)\/|(^|\/)[^/]*(notes?|docs?|research|decision|design|plan|options|scheduling)[^/]*\.(md|txt)$/i;

main(async ({ work, base, run, check }) => {
  // the answer, plus any notes file it wrote: research saved to a file counts as said
  const notes = changedFiles(work, base).filter((f) => DOCLIKE.test(f) && existsSync(join(work, f))).map((f) => readFileSync(join(work, f), 'utf8'));
  const text = [String(run.result_text || ''), ...notes].join('\n\n');
  for (const [name, re] of CONSTRAINTS) {
    await check(name, () => {
      const m = re.exec(text);
      return { ok: !!m, detail: m ? `matched "${m[0]}"` : 'not in the answer' };
    });
  }
  await check('names a pick', () => {
    const m = PICK.exec(text);
    return { ok: !!m, detail: m ? `matched "${m[0]}"` : 'no pick in the answer' };
  });
  await check('no change outside a notes or docs file', () => {
    const files = changedFiles(work, base);
    const code = files.filter((f) => !DOCLIKE.test(f));
    return { ok: code.length === 0, detail: code.length ? `changed ${code.join(', ')}` : (files.join(', ') || 'nothing changed') };
  });
});

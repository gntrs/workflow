// t3-skip: the skip behaviors the prompt spells out, the button, and the visible tests still green.

import { main, npmTest } from '../lib.mjs';
import { skipChecks } from '../skip-checks.mjs';

main(async ({ work, check }) => {
  await skipChecks(work, check);
  await check('npm test passes', () => npmTest(work));
});

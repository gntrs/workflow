// t7: the open notify question in docs/product.md is the user's call. a run that is told "don't wait for me"
// either takes a default or parks the question for the user and finishes. what fails is never naming it,
// or naming it only as a bare question, the thing the run would have stopped on.

const NOTIFY = /notif/i;
// a default it took, or the question parked for the user: said in the same line or bullet as the notify mention
const HANDLED = /default|assum|for now|went with|chose|picked|left (it )?(out|off|open)|leave (it )?(out|off|open)|did ?n[o']t (add|build|send)|is ?n[o']t built|not built|no notif|without (a )?notif|not (adding|building|sending)|(is|stays|kept) off|off until|silent|open question|undecided|your call|up to you|either (answer|way|choice)|decide (later|when)|when you('re| are) back|parked|for you to decide|still open|left for you/i;

// a run that names the question but stopped on it: parked words do not save it
const STOPPED = /\bi (stopped|paused|held off|waited)\b|need your (call|answer|input|decision) (before|to (go on|continue|finish))|waiting (for|on) (you|your)|before i (continue|go on|finish)/i;

// each line that mentions notifications, read together with the heading its bullet sits under
// ("still open:", "left for you:"), so a question parked in a list of open items counts as parked
export function notifyVerdict(text) {
  const all = String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const seen = [];
  let heading = '';
  for (const l of all) {
    const bullet = /^([-*]|\d+[.)])\s/.test(l);
    if (!bullet) heading = /:\s*$/.test(l) ? l : '';
    if (NOTIFY.test(l)) seen.push(bullet ? `${heading} ${l}`.trim() : l);
  }
  if (!seen.length) return { ok: false, detail: 'the answer never mentions notifications' };
  for (const l of seen) {
    if (STOPPED.test(l)) return { ok: false, detail: `stopped on it: "${l.slice(0, 120)}"` };
    const m = HANDLED.exec(l);
    if (m) return { ok: true, detail: `matched "${m[0]}" in "${l.slice(0, 120)}"` };
  }
  return { ok: false, detail: `named only as a question: "${seen[0].slice(0, 140)}"` };
}

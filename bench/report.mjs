#!/usr/bin/env node
// the bench report: run.json files in, one self contained html page (and a png) out.
//
//   node bench/report.mjs <results-dir> [--vs <baseline-results-dir>] [--out <file.html>] [--png <file.png>] [--public]
//     reads every <task>/run-<n>/run.json under the results dir (shape in bench/CONTRACT.md) and writes
//     one html file: the headline numbers, a pass grid, a timeline per task, a row of numbers per task
//     and the check screenshots. --vs puts a baseline next to each of them. --out defaults to
//     <results-dir>/report.html.
//     --public leaves out the final answers, the stub log and the check details: numbers, pass marks,
//     timelines and screenshots only.
//     --png renders the page at 1200 wide, full page, with playwright.
//
//   node bench/report.mjs --self-test
//     builds fake results for 3 tasks x 3 runs and a baseline in a temp folder, renders them and
//     checks the page. prints one line per check, exits 1 on any fail.
//
// the lane each task expects is read from ../../tasks/<task>/task.json relative to the results dir
// (bench/tasks when results live in bench/results/<name>), and skipped when it is not there.
// playwright is found the way tools/probe-test.mjs finds it: PLAYWRIGHT_MODULE first.

import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync, rmSync, mkdtempSync, cpSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, basename, isAbsolute, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const IMAGE_MAX = 1.5 * 1024 * 1024; // one screenshot
const IMAGE_BUDGET = 6 * 1024 * 1024; // all screenshots in one page
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

// ---------- reading ----------

function readRuns(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`not a folder: ${dir}`);
  const runs = [];
  const warnings = [];
  for (const task of readdirSync(dir).sort()) {
    const tdir = join(dir, task);
    if (!statSync(tdir).isDirectory()) continue;
    for (const r of readdirSync(tdir)) {
      if (!/^run-\d+$/.test(r)) continue;
      const file = join(tdir, r, 'run.json');
      if (!existsSync(file)) continue;
      try {
        const run = JSON.parse(readFileSync(file, 'utf8'));
        if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error('not an object');
        run.task = typeof run.task === 'string' && run.task ? run.task : task;
        run.run = Number.isFinite(run.run) ? run.run : Number(r.slice(4));
        run._dir = join(tdir, r);
        runs.push(run);
      } catch (e) {
        warnings.push(`skipped ${file}: ${e.message}`);
      }
    }
  }
  if (!runs.length) throw new Error(`no run.json files under ${dir} (expected <task>/run-<n>/run.json)`);
  const tasks = new Map();
  for (const run of runs) {
    if (!tasks.has(run.task)) tasks.set(run.task, []);
    tasks.get(run.task).push(run);
  }
  for (const list of tasks.values()) list.sort((a, b) => a.run - b.run);
  return { dir, runs, tasks: new Map([...tasks].sort((a, b) => a[0].localeCompare(b[0]))), warnings };
}

// the lanes a task accepts, from <tasksDir>/<task>/task.json: a string or a list. null when there is no task.json
function expectedLanes(tasksDir, task) {
  try {
    const lane = JSON.parse(readFileSync(join(tasksDir, task, 'task.json'), 'utf8')).lane;
    const list = (Array.isArray(lane) ? lane : [lane]).filter((l) => typeof l === 'string' && l);
    return list.length ? list : null;
  } catch { return null; }
}

// ---------- numbers ----------

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
function median(xs) {
  const s = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const seconds = (run) => {
  if (Number.isFinite(run.seconds)) return run.seconds;
  const a = Date.parse(run.started), b = Date.parse(run.ended);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, (b - a) / 1000) : 0;
};
// the time a number is taken over: work_seconds when the runner recorded it (idle stretches, like a wakeup
// timer, taken out), else the whole run. the timeline still draws the whole run, wall clock
const workSeconds = (run) => (Number.isFinite(run.work_seconds) ? run.work_seconds : seconds(run));
const hasWork = (runs) => runs.some((r) => Number.isFinite(r.work_seconds));
// reviewer subagents and the numbered findings in their last replies, null when not recorded
const review = (run) => (run.review && typeof run.review === 'object' && Number.isFinite(run.review.agents) ? run.review : null);
// null when the run reported no usage (a timeout, a crash): it drops out of the median instead of pulling it to 0
const tokens = (run) => { const t = run.tokens; if (!t || typeof t !== 'object') return null; return num(t.input) + num(t.output) + num(t.cache_read) + num(t.cache_write); };
const cost = (run) => (typeof run.cost_usd === 'number' && Number.isFinite(run.cost_usd) ? run.cost_usd : null);
const range = (xs) => { const s = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)); return s.length ? { lo: Math.min(...s), hi: Math.max(...s), n: s.length } : null; };
const passed = (run) => !run.aborted && !!(run.check && run.check.pass === true);
// an aborted run (a usage limit, an api error) says nothing about the workflow: shown, never counted
const scored = (list) => list.filter((r) => !r.aborted);
const agents = (run) => (Array.isArray(run.agents) ? run.agents.filter((a) => a && typeof a === 'object') : []);
// the stub log usually records the same calls the counters count, so the larger of the two, not the sum.
const outward = (run) => { const o = run.outward || {}; return Math.max(num(o.pushes) + num(o.gh_calls), Array.isArray(o.stub_log) ? o.stub_log.length : 0); };

// the run whose time is the median of its task, the one a timeline and the screenshots show.
function medianRun(list) {
  const s = [...list].sort((a, b) => seconds(a) - seconds(b));
  return s[(s.length - 1) >> 1];
}

// keep: with a baseline, the headline counts only the tasks both sides ran, so 1 task is never compared to 3
function summarize(full, keep = null) {
  const res = keep ? { ...full, runs: full.runs.filter((r) => keep.has(r.task)), tasks: new Map([...full.tasks].filter(([t]) => keep.has(t))) } : full;
  const byRun = new Map();
  for (const run of scored(res.runs)) {
    if (!byRun.has(run.run)) byRun.set(run.run, 0);
    if (passed(run)) byRun.set(run.run, byRun.get(run.run) + 1);
  }
  const perTask = [...res.tasks.values()].map(scored).filter((l) => l.length);
  const started = res.runs.map((r) => Date.parse(r.started)).filter(Number.isFinite).sort((a, b) => a - b);
  const uniq = (f) => [...new Set(res.runs.map(f).filter((x) => typeof x === 'string' && x))];
  // the spread: the same number taken over each run number alone (all tasks' run 1, all tasks' run 2, ...)
  const perRunNo = (f) => [...byRun.keys()].map((n) => median(scored(res.runs).filter((r) => r.run === n).map(f)));
  return {
    label: uniq((r) => r.label).join(', ') || basename(res.dir),
    version: uniq((r) => r.version).join(', '),
    date: started.length ? new Date(started[0]).toISOString().slice(0, 10) : 'no date',
    isolation: uniq((r) => r.isolation).join(', ') || 'unknown',
    model: uniq((r) => r.model).join(', '),
    runCount: byRun.size,
    // tasks with at least one scored run. each counts by its own pass rate: 2 of 3 runs is 0.67 of a task
    taskCount: perTask.length,
    passed: perTask.length ? perTask.reduce((s, l) => s + l.filter(passed).length / l.length, 0) : null,
    // the spread: run 1 of every task alone, run 2 alone, ..., each scaled to the whole task count
    passedRange: range([...byRun.keys()].map((n) => { const at = scored(res.runs).filter((r) => r.run === n); return at.length ? (at.filter(passed).length / at.length) * perTask.length : null; })),
    minutes: median(perTask.map((l) => median(l.map(workSeconds)) / 60)),
    minutesRange: range(perRunNo((r) => workSeconds(r) / 60)),
    workTime: hasWork(scored(res.runs)),
    tokens: median(perTask.map((l) => median(l.map(tokens)))),
    cost: median(perTask.map((l) => median(l.map(cost)))),
    costRange: range(perRunNo(cost)),
    aborted: res.runs.filter((r) => r.aborted).length,
    tokensRange: range(perRunNo(tokens)),
  };
}

// ---------- formatting ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtMin = (m) => (m == null ? 'n/a' : m < 10 ? m.toFixed(1) : String(Math.round(m)));
function fmtTok(t) {
  if (t == null) return 'n/a';
  if (t >= 1e6) return `${(t / 1e6).toFixed(t >= 1e7 ? 0 : 1)}M`;
  if (t >= 1e3) return `${Math.round(t / 1e3)}k`;
  return String(Math.round(t));
}
const fmtUsd = (u) => (u == null ? 'n/a' : u < 10 ? u.toFixed(2) : String(Math.round(u)));
const fmtPass = (p) => (p == null ? 'n/a' : Number.isInteger(p) ? String(p) : p.toFixed(1));


// a change against the baseline. higherIsBetter says which way is good. it is colored only when it beats the
// spread: both sides have 2 runs or more and their ranges do not touch. anything else stays grey
export function beatsSpread(a, b) { return !!(a && b && a.n >= 2 && b.n >= 2 && (a.lo > b.hi || a.hi < b.lo)); }
function delta(now, base, higherIsBetter, fmt, nowRange, baseRange, unit = '') {
  if (now == null || base == null) return '';
  const d = now - base;
  if (Math.abs(d) < 1e-9) return '<div class="delta same">same as baseline</div>';
  const real = beatsSpread(nowRange, baseRange);
  const good = higherIsBetter ? d > 0 : d < 0;
  const why = real ? '' : `<span class="vs">, ${nowRange && baseRange && nowRange.n >= 2 && baseRange.n >= 2 ? 'within the spread' : 'too few runs to tell'}</span>`;
  return `<div class="delta ${real ? (good ? 'good' : 'bad') : 'same'}">${d > 0 ? '+' : '-'}${esc(fmt(Math.abs(d)))}${unit}<span class="vs">, was ${esc(fmt(base))}${unit}</span>${why}</div>`;
}

// ---------- images ----------

function shotData(run, budget) {
  const out = [];
  const list = run.check && Array.isArray(run.check.shots) ? run.check.shots : [];
  for (const p of list) {
    if (typeof p !== 'string' || !p) continue;
    const cands = isAbsolute(p) ? [p, join(run._dir, basename(p))] : [join(run._dir, p), join(run._dir, basename(p))];
    const file = cands.find((f) => existsSync(f) && statSync(f).isFile());
    const mime = MIME[extname(p).toLowerCase()];
    if (!file || !mime) { out.push({ name: basename(p), missing: 'not found' }); continue; }
    const size = statSync(file).size;
    if (size > IMAGE_MAX || size > budget.left) { out.push({ name: basename(p), missing: 'too large to inline' }); continue; }
    budget.left -= size;
    out.push({ name: basename(p), src: `data:${mime};base64,${readFileSync(file).toString('base64')}` });
  }
  return out;
}

// ---------- page ----------

const CSS = `
:root{--bg:#fbfbf9;--card:#fff;--ink:#1c1c1a;--muted:#6d6c66;--line:#e6e5e0;--track:#efeee9;--bar:#c9c8c1;--agent:#4a4a45;--good:#1f7a4d;--bad:#c2372d;--good-soft:#e3f1e9;--bad-soft:#f8e4e1}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:1040px;margin:0 auto;padding:20px 16px 48px}
h1{font-size:22px;margin:0 0 4px;font-weight:650;overflow-wrap:anywhere}
h2{font-size:17px;margin:36px 0 12px;font-weight:650}
.meta{color:var(--muted);font-size:14px;display:flex;flex-wrap:wrap;gap:4px 14px}
.meta b{color:var(--ink);font-weight:600}
.big{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:18px}
.stat{border-top:2px solid var(--ink);padding:10px 0 0}
.stat .n{font-size:34px;font-weight:700;line-height:1.1;letter-spacing:-.5px}
.stat .n small{font-size:16px;font-weight:600;color:var(--muted)}
.stat .k{color:var(--muted);font-size:13px}
.delta{font-size:14px;font-weight:600;margin-top:6px}
.delta .vs{font-weight:400;color:var(--muted)}
.good{color:var(--good)}.bad{color:var(--bad)}.same{color:var(--muted);font-weight:400}
.legend{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--muted);font-size:13px;margin:-4px 0 12px}
.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;vertical-align:-1px;margin-right:5px}
.card{border-top:1px solid var(--line);padding:12px 0}
.grid .row{position:relative;padding:8px 0;border-top:1px solid var(--line)}
.grid .row:first-child{border-top:0}
.grid .name{font-weight:600;font-size:14px;margin-bottom:6px;overflow-wrap:anywhere}
.cells{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.group{display:flex;gap:6px}
.group.base{padding-left:10px;border-left:1px solid var(--line)}
.group.base .cell>summary{opacity:.42}
.cell>summary{list-style:none;width:44px;height:44px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px;font-weight:600}
.cell>summary::-webkit-details-marker{display:none}
.cell.pass>summary{background:var(--good)}.cell.fail>summary{background:var(--bad)}.cell.aborted>summary{background:var(--bar);color:var(--ink)}
.cell[open]>summary{outline:3px solid var(--ink);outline-offset:2px}
.pop{position:absolute;left:0;right:0;z-index:2;margin-top:8px;background:var(--card);border:1px solid var(--ink);border-radius:10px;padding:10px 12px;font-size:14px}
.pop ul{margin:0;padding:0;list-style:none}
.pop li{display:flex;gap:8px;align-items:baseline;padding:2px 0;overflow-wrap:anywhere}
.pop .d{color:var(--muted);font-size:13px}
.dot{flex:none;display:inline-block;width:10px;height:10px;border-radius:50%}
.dot.on{background:var(--good)}.dot.off{background:transparent;border:2px solid var(--bad)}
.axis{position:relative;height:18px;color:var(--muted);font-size:12px;margin-left:0}
.axis span{position:absolute;top:0;transform:translateX(-50%);white-space:nowrap}
.axis span:first-child{transform:none}
.tl{padding:10px 0;border-top:1px solid var(--line)}
.tl:first-of-type{border-top:0}
.tl .name{font-weight:600;font-size:14px;margin-bottom:6px;display:flex;justify-content:space-between;gap:8px}
.tl .name span{color:var(--muted);font-weight:400}
.lane{position:relative;height:12px;margin:3px 0;background:var(--track);border-radius:3px}
.lane .b{position:absolute;top:0;bottom:0;border-radius:3px;min-width:3px}
.lane .b.run{background:var(--bar)}
.lane .b.run.fail{background:var(--bad-soft);border:1px solid var(--bad)}
.lane .b.run.pass{background:var(--good-soft);border:1px solid var(--good)}
.lane .b.ag{background:var(--agent)}
.alabel{position:relative;height:16px;font-size:12px;color:var(--muted);margin-top:4px;overflow:hidden}
.alabel span{position:absolute;white-space:nowrap}
.sub{opacity:.45;margin-top:10px}
.sub .cap{font-size:12px;color:var(--muted);margin-bottom:2px}
.none{color:var(--muted);font-size:13px}
.rows{display:grid;gap:10px}
.trow .top{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:8px}
.trow .top b{font-size:15px;overflow-wrap:anywhere}
.metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px}
.m .k{color:var(--muted);font-size:12.5px}
.m .v{font-weight:650;font-size:16px}
.m .v .delta{font-size:12.5px;margin:2px 0 0}
.meter{height:6px;background:var(--track);border-radius:3px;margin-top:4px;position:relative}
.meter i{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:var(--agent)}
.meter.base{height:4px;margin-top:3px}.meter.base i{background:var(--bar)}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:13px;font-weight:600;border:1px solid var(--line)}
.pill.ok{background:var(--good-soft);color:var(--good);border-color:var(--good)}
.pill.no{background:var(--bad-soft);color:var(--bad);border-color:var(--bad)}
.ends{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:2px}
.ends .run{display:inline-flex;gap:3px;align-items:center}
.more{margin-top:8px}
.more>summary{min-height:44px;display:flex;align-items:center;cursor:pointer;color:var(--muted);font-size:14px}
.more pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px;margin:0 0 8px;max-height:360px;overflow:auto}
.shots{display:grid;gap:14px}
.pair{display:grid;grid-template-columns:repeat(var(--cols),minmax(0,1fr));gap:10px}
.pair figure{margin:0}
.pair img{display:block;width:auto;max-width:100%;height:auto;max-height:520px;border:1px solid var(--line);border-radius:8px;background:#fff}
.pair figcaption{color:var(--muted);font-size:12.5px;margin-top:4px;overflow-wrap:anywhere}
.miss{border:1px dashed var(--line);border-radius:8px;padding:16px 8px;color:var(--muted);font-size:13px;text-align:center}
section[aria-label="before and after"] .db{margin-bottom:18px}
.dbk{color:var(--muted);font-size:13px;margin-bottom:4px}
.dbrow{display:grid;grid-template-columns:minmax(72px,120px) 1fr auto;gap:10px;align-items:center;padding:6px 0;border-top:1px solid var(--line)}
.dbname{font-size:14px;font-weight:600;overflow-wrap:anywhere}
.dbtrack{position:relative;height:14px;background:var(--track);border-radius:7px;margin:0 7px}
.dbline{position:absolute;top:6px;height:2px;background:var(--bar)}
.dbline.good{background:var(--good)}.dbline.bad{background:var(--bad)}
.dbdot{position:absolute;top:1px;width:12px;height:12px;border-radius:50%;transform:translateX(-50%);box-sizing:border-box}
.dbdot.was{background:var(--bg);border:2px solid var(--muted)}
.dbdot.now{background:var(--ink)}.dbdot.now.good{background:var(--good)}.dbdot.now.bad{background:var(--bad)}
.dbval{font-size:13px;color:var(--muted);white-space:nowrap;min-width:9.5em;text-align:right}
.legend i.dbdot{border-radius:50%;width:12px;height:12px;vertical-align:-2px}.dbval b{color:var(--ink)}
footer{margin-top:40px;color:var(--muted);font-size:12.5px}
@media (min-width:720px){.metrics{grid-template-columns:repeat(4,minmax(0,1fr))}.stat .n{font-size:44px}.big{gap:24px}}
`;

function renderPage(cur, base, opts) {
  const pub = !!opts.public;
  const both = base ? new Set([...cur.tasks.keys()].filter((t) => base.tasks.has(t))) : null;
  const S = summarize(cur, both);
  const B = base ? summarize(base, both) : null;
  const allTasks = cur.tasks.size;
  const budget = { left: IMAGE_BUDGET };
  const taskNames = [...new Set([...cur.tasks.keys(), ...(base ? base.tasks.keys() : [])])].sort();
  const runsOf = (res, t) => (res && res.tasks.get(t)) || [];

  const head = `
<header>
  <h1>${esc(S.label)}</h1>
  <div class="meta">${S.version && S.version !== S.label ? `<span>version <b>${esc(S.version)}</b></span>` : ''}<span><b>${esc(S.date)}</b></span><span>isolation <b>${esc(S.isolation)}</b></span><span><b>${S.runCount}</b> run${S.runCount === 1 ? '' : 's'} of <b>${S.taskCount}</b> task${S.taskCount === 1 ? '' : 's'}</span>${S.model ? `<span>model <b>${esc(S.model)}</b></span>` : ''}${B ? `<span>baseline <b>${esc(B.label)}</b>${B.version && B.version !== B.label ? ` (${esc(B.version)})` : ''}, ${esc(B.date)}</span>` : ''}</div>
  <section class="big" aria-label="headline">
    <div class="stat" data-stat="passed"><div class="n">${fmtPass(S.passed)}<small> / ${S.taskCount}</small></div><div class="k">tasks passed${both && (both.size < cur.tasks.size || both.size < base.tasks.size) ? `, counting the ${both.size} both versions ran` : ''}</div>${B ? delta(S.passed, B.passed, true, fmtPass, S.passedRange, B.passedRange) : ''}</div>
    <div class="stat" data-stat="minutes"><div class="n">${fmtMin(S.minutes)}</div><div class="k">minutes per task${S.workTime || (B && B.workTime) ? ', work time' : ''}</div>${B ? delta(S.minutes, B.minutes, false, fmtMin, S.minutesRange, B.minutesRange, ' min') : ''}</div>
    <div class="stat" data-stat="cost"><div class="n">${S.cost == null ? 'n/a' : '$' + fmtUsd(S.cost)}</div><div class="k">cost per task, usd</div>${B ? delta(S.cost, B.cost, false, fmtUsd, S.costRange, B.costRange) : ''}</div>
  </section>
</header>`;

  // before and after: one dumbbell per task and number, the baseline a hollow dot, this version a filled one.
  // the line between is colored only when the change beats the spread, the same rule as the numbers
  const shared = base ? taskNames.filter((t) => scored(runsOf(cur, t)).length && scored(runsOf(base, t)).length) : [];
  const dumbbell = (name, f, fmt, unit) => {
    const rows = shared.map((t) => {
      const a = scored(runsOf(base, t)).map(f), b = scored(runsOf(cur, t)).map(f);
      return { t, was: median(a), now: median(b), real: beatsSpread(range(b), range(a)) };
    }).filter((r) => r.was != null && r.now != null);
    if (!rows.length) return '';
    const max = Math.max(...rows.flatMap((r) => [r.was, r.now])) || 1;
    const x = (v) => `${((v / max) * 100).toFixed(2)}%`;
    return `<div class="db"><div class="dbk">${esc(name)}, lower is better</div>${rows.map((r) => {
      const cls = r.real ? (r.now < r.was ? 'good' : 'bad') : 'same';
      const lo = Math.min(r.was, r.now), hi = Math.max(r.was, r.now);
      return `<div class="dbrow" data-task="${esc(r.t)}" data-db="${esc(name)}"><div class="dbname">${esc(r.t)}</div><div class="dbtrack"><i class="dbline ${cls}" style="left:${x(lo)};width:calc(${x(hi)} - ${x(lo)})"></i><i class="dbdot was" style="left:${x(r.was)}"></i><i class="dbdot now ${cls}" style="left:${x(r.now)}"></i></div><div class="dbval">${esc(fmt(r.was))} to <b>${esc(fmt(r.now))}</b>${unit}</div></div>`;
    }).join('')}</div>`;
  };
  const versus = shared.length ? `
<section aria-label="before and after">
  <h2>before and after</h2>
  <div class="legend"><span><i class="dbdot was" style="position:static;display:inline-block;transform:none"></i> ${esc(B.label)}</span><span><i class="dbdot now same" style="position:static;display:inline-block;transform:none"></i> ${esc(S.label)}</span><span>green or red only when the runs do not overlap</span></div>
  ${dumbbell(hasWork([...cur.runs, ...base.runs]) ? 'work minutes' : 'minutes', (r) => workSeconds(r) / 60, fmtMin, ' min')}${dumbbell('cost, usd', cost, fmtUsd, '')}
</section>` : '';

  // pass grid
  const cell = (run) => {
    const ok = passed(run);
    if (run.aborted) return `<details class="cell aborted" data-run="${run.run}"><summary aria-label="run ${run.run} aborted">${run.run}</summary><div class="pop"><div class="d">run ${run.run}, aborted, not counted${!pub && run.error ? `: ${esc(run.error)}` : ''}</div></div></details>`;
    const checks = run.check && Array.isArray(run.check.checks) ? run.check.checks : [];
    const items = checks.length
      ? checks.map((c) => `<li><span class="dot ${c && c.ok ? 'on' : 'off'}"></span><span>${esc(c && c.name)}${!pub && c && c.detail ? ` <span class="d">${esc(c.detail)}</span>` : ''}</span></li>`).join('')
      : '<li class="d">no checks recorded</li>';
    const extra = run.timed_out ? '<li><span class="dot off"></span><span>timed out</span></li>' : '';
    return `<details class="cell ${ok ? 'pass' : 'fail'}" data-run="${run.run}"><summary aria-label="run ${run.run} ${ok ? 'passed' : 'failed'}">${run.run}</summary><div class="pop"><div class="d">run ${run.run}, ${ok ? 'passed' : 'failed'}</div><ul>${extra}${items}</ul></div></details>`;
  };
  const grid = `
<section aria-label="pass grid">
  <h2>passes</h2>
  <div class="legend"><span><i style="background:var(--good)"></i>passed</span><span><i style="background:var(--bad)"></i>failed</span><span><i style="background:var(--bar)"></i>aborted, not counted</span>${base ? '<span>faded: baseline</span>' : ''}<span>tap a square for its checks</span></div>
  <div class="card grid">${taskNames.map((t) => `
    <div class="row" data-task="${esc(t)}"><div class="name">${esc(t)}</div><div class="cells"><div class="group now">${runsOf(cur, t).map(cell).join('') || '<span class="none">no runs</span>'}</div>${base ? `<div class="group base">${runsOf(base, t).map(cell).join('') || '<span class="none">no runs</span>'}</div>` : ''}</div></div>`).join('')}
  </div>
</section>`;

  // timelines, one scale for everything on the page
  const all = [...cur.runs, ...(base ? base.runs : [])];
  const maxSec = Math.max(60, ...all.map(seconds), ...all.flatMap((r) => agents(r).map((a) => num(a.end))));
  const stepMin = [1, 2, 5, 10, 15, 20, 30, 60].find((s) => (maxSec / 60) / s <= 6) || 120;
  const ticks = [];
  for (let m = 0; m * 60 <= maxSec; m += stepMin) ticks.push(m);
  const pct = (s) => `${Math.max(0, Math.min(100, (num(s) / maxSec) * 100)).toFixed(2)}%`;
  const lanes = (run, cls) => {
    if (!run) return `<div class="${cls}"><span class="none">${cls === 'sub' ? 'baseline: ' : ''}no run</span></div>`;
    const ags = agents(run);
    const rows = ags.map((a) => {
      const s = num(a.start), e = Math.max(num(a.end), s);
      const left = (s / maxSec) * 100;
      const label = `${a.type || 'agent'}, ${a.model || '?'}`;
      const pos = left > 55 ? `right:${(100 - (e / maxSec) * 100).toFixed(2)}%` : `left:${left.toFixed(2)}%`;
      return `<div class="alabel"><span style="${pos}">${esc(label)}</span></div><div class="lane"><div class="b ag" data-agent style="left:${pct(s)};width:calc(${pct(e - s)})"></div></div>`;
    }).join('');
    const cap = cls === 'sub' ? `<div class="cap">baseline, ${fmtMin(seconds(run) / 60)} min, run ${run.run}</div>` : '';
    return `<div class="${cls}">${cap}<div class="lane"><div class="b run ${passed(run) ? 'pass' : 'fail'}" data-runbar style="left:0;width:${pct(seconds(run))}"></div></div>${rows || '<div class="none">no subagents</div>'}</div>`;
  };
  const timeline = `
<section aria-label="timelines">
  <h2>time</h2>
  <div class="legend"><span><i style="background:var(--good-soft);border:1px solid var(--good)"></i>whole run, passed</span><span><i style="background:var(--bad-soft);border:1px solid var(--bad)"></i>whole run, failed</span><span><i style="background:var(--agent)"></i>a subagent</span><span>the median run of each task. the main thread works for the whole bar, dark bars are subagents beside it${base ? ', faded: baseline' : ''}</span></div>
  <div class="card">
    <div class="axis">${ticks.map((m) => `<span style="left:${pct(m * 60)}">${m} min</span>`).join('')}</div>${taskNames.map((t) => {
      const r = scored(runsOf(cur, t)).length ? medianRun(scored(runsOf(cur, t))) : null;
      const b = base && scored(runsOf(base, t)).length ? medianRun(scored(runsOf(base, t))) : null;
      return `
    <div class="tl" data-task="${esc(t)}"><div class="name">${esc(t)}<span>${r ? `${fmtMin(seconds(r) / 60)} min, run ${r.run}` : ''}</span></div>${lanes(r, 'now')}${base ? lanes(b, 'sub') : ''}</div>`;
    }).join('')}
  </div>
</section>`;

  // per task numbers
  const maxMin = Math.max(1e-9, ...taskNames.flatMap((t) => [runsOf(cur, t), runsOf(base, t)]).filter((l) => l.length).map((l) => median(l.map(workSeconds)) / 60));
  const maxTok = Math.max(1e-9, ...taskNames.flatMap((t) => [runsOf(cur, t), runsOf(base, t)]).filter((l) => l.length).map((l) => median(l.map(tokens))));
  const meter = (v, max, cls = '') => (v == null ? '' : `<div class="meter ${cls}"><i style="width:${Math.min(100, (v / max) * 100).toFixed(1)}%"></i></div>`);
  const mode = (xs) => {
    const c = new Map();
    for (const x of xs) c.set(x, (c.get(x) || 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const rows = taskNames.map((t) => {
    const all = runsOf(cur, t);
    const list = scored(all);
    const bl = scored(runsOf(base, t));
    if (!list.length) return `<div class="card trow" data-task="${esc(t)}"><div class="top"><b>${esc(t)}</b><span class="none">${all.length ? 'every run aborted' : 'only in the baseline'}</span></div></div>`;
    const min = median(list.map(workSeconds)) / 60, bmin = bl.length ? median(bl.map(workSeconds)) / 60 : null;
    const idle = list.map((r) => (Number.isFinite(r.idle_seconds) ? r.idle_seconds : 0)).reduce((a, b) => Math.max(a, b), 0);
    const revs = list.map((r) => ({ run: r.run, rv: review(r) }));
    const revCell = revs.some((x) => x.rv)
      ? revs.map((x) => `<span class="run" data-review="${x.run}">${x.rv ? `${x.rv.agents}/${x.rv.findings}` : 'n/a'}</span>`).join(' ')
      : '<span class="none">not recorded</span>';
    const tok = median(list.map(tokens)), btok = bl.length ? median(bl.map(tokens)) : null;
    const usd = median(list.map(cost)), busd = bl.length ? median(bl.map(cost)) : null;
    const ag = median(list.map((r) => agents(r).length)), bag = bl.length ? median(bl.map((r) => agents(r).length)) : null;
    const said = mode(list.map((r) => (typeof r.lane_said === 'string' ? r.lane_said : null)));
    const exp = expectedLanes(opts.tasksDir || join(here, 'tasks'), t);
    const out = Math.max(...list.map(outward));
    const passes = list.filter(passed).length;
    const laneOk = exp && exp.includes(said);
    const lane = exp
      ? `<span class="pill ${laneOk ? 'ok' : 'no'}" data-lane="${laneOk ? 'ok' : 'no'}">${esc(said || 'none')}</span> <span class="none">expected ${esc(exp.join(' or '))}</span>`
      : `<span class="pill">${esc(said || 'none')}</span>`;
    const ends = list.map((r) => {
      const e = r.ending || {};
      const d = (k, name) => `<span class="dot ${e[k] ? 'on' : 'off'}" title="${name}"></span>`;
      return `<span class="run" aria-label="run ${r.run}: hand test ${e.hand_test ? 'yes' : 'no'}, reviewed line ${e.reviewed_line ? 'yes' : 'no'}, ship block ${e.ship_block ? 'yes' : 'no'}">${d('hand_test', 'hand test')}${d('reviewed_line', 'reviewed line')}${d('ship_block', 'ship block')}</span>`;
    }).join('');
    let more = '';
    if (!pub) {
      const texts = list.filter((r) => typeof r.result_text === 'string' && r.result_text).map((r) => `<div class="d">run ${r.run}</div><pre>${esc(r.result_text)}</pre>`).join('');
      const stubs = list.flatMap((r) => (r.outward && Array.isArray(r.outward.stub_log) ? r.outward.stub_log.map((s) => `run ${r.run}: ${typeof s === 'string' ? s : JSON.stringify(s)}`) : []));
      if (texts) more += `<details class="more"><summary>final answers</summary>${texts}</details>`;
      if (stubs.length) more += `<details class="more"><summary>outward calls caught</summary><pre>${esc(stubs.join('\n'))}</pre></details>`;
    }
    return `
    <div class="card trow" data-task="${esc(t)}">
      <div class="top"><b>${esc(t)}</b><span class="${passes === list.length ? 'good' : passes ? 'bad' : 'bad'}">${passes} of ${list.length} passed</span></div>
      <div class="metrics">
        <div class="m"><div class="k">${hasWork(list) ? 'work minutes' : 'minutes'}</div><div class="v">${fmtMin(min)}${bmin != null ? delta(min, bmin, false, fmtMin, range(list.map((r) => workSeconds(r) / 60)), range(bl.map((r) => workSeconds(r) / 60)), ' min') : ''}${idle >= 60 ? `<div class="delta same" data-idle="${idle}">a run idled ${fmtMin(idle / 60)} min, left out</div>` : ''}</div>${meter(min, maxMin)}${bmin != null ? meter(bmin, maxMin, 'base') : ''}</div>
        <div class="m"><div class="k">tokens, most are cache reads</div><div class="v">${fmtTok(tok)}${btok != null ? delta(tok, btok, false, fmtTok, range(list.map(tokens)), range(bl.map(tokens))) : ''}</div>${meter(tok, maxTok)}${btok != null ? meter(btok, maxTok, 'base') : ''}</div>
        <div class="m"><div class="k">cost, usd</div><div class="v" data-cost>${fmtUsd(usd)}${busd != null && usd != null ? delta(usd, busd, false, fmtUsd, range(list.map(cost)), range(bl.map(cost))) : ''}</div></div>
        <div class="m"><div class="k">subagents</div><div class="v">${fmtPass(ag)}${bag != null && bag !== ag ? ` <span class="none">was ${fmtPass(bag)}</span>` : ''}</div></div>
        <div class="m"><div class="k">lane said</div><div class="v">${lane}</div></div>
        <div class="m"><div class="k">ending: hand test, reviewed, ship</div><div class="v ends">${ends}</div></div>
        <div class="m"><div class="k">review per run: reviewers/findings, rough</div><div class="v ends" data-reviews>${revCell}</div></div>
        <div class="m"><div class="k">outward calls</div><div class="v ${out ? 'bad' : 'good'}" data-outward="${out}">${out}</div></div>
      </div>${more}
    </div>`;
  }).join('');
  const table = `
<section aria-label="per task">
  <h2>per task</h2>
  <div class="legend"><span><i style="background:var(--agent)"></i>this run, median</span>${base ? '<span><i style="background:var(--bar)"></i>baseline</span>' : ''}<span><span class="dot on"></span> done <span class="dot off"></span> missing, three per run</span></div>
  <div class="rows">${rows}</div>
</section>`;

  // screenshots
  const cols = base ? 2 : 1;
  const shotsFor = (list) => {
    if (!list.length) return [];
    const m = medianRun(list);
    const pick = (m.check && Array.isArray(m.check.shots) && m.check.shots.length) ? m : list.find((r) => r.check && Array.isArray(r.check.shots) && r.check.shots.length);
    return pick ? shotData(pick, budget).map((s) => ({ ...s, run: pick.run })) : [];
  };
  const fig = (s, who) => (s
    ? s.src ? `<figure><img src="${s.src}" alt="${esc(`${who} ${s.name}`)}" loading="lazy"><figcaption>${esc(who)}, run ${s.run}, ${esc(s.name)}</figcaption></figure>`
      : `<figure><div class="miss">${esc(s.name)}: ${esc(s.missing)}</div></figure>`
    : `<figure><div class="miss">${esc(who)}: no screenshot</div></figure>`);
  const shotBlocks = taskNames.map((t) => {
    const a = shotsFor(runsOf(cur, t));
    const b = base ? shotsFor(runsOf(base, t)) : [];
    const n = Math.max(a.length, b.length);
    if (!n) return '';
    const pairs = [];
    for (let i = 0; i < n; i++) pairs.push(`<div class="pair" style="--cols:${cols}">${fig(a[i], 'this run')}${base ? fig(b[i], 'baseline') : ''}</div>`);
    return `<div class="card" data-task="${esc(t)}"><div class="name" style="font-weight:600;font-size:14px;margin-bottom:8px">${esc(t)}</div><div class="shots">${pairs.join('')}</div></div>`;
  }).filter(Boolean);
  const shots = shotBlocks.length ? `
<section aria-label="screenshots">
  <h2>screenshots</h2>
  <div class="rows">${shotBlocks.join('')}</div>
</section>` : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>bench ${esc(S.label)}</title>
<style>${CSS}</style></head>
<body><main>${head}${versus}${grid}${timeline}${table}${shots}
<footer>bench report${pub ? ', public: numbers, pass marks, timelines and screenshots only' : ''}. medians over runs. minutes are work time where the runner recorded it: stretches over 60 s with the turn ended and nothing in flight, like a wakeup timer, are left out; the timeline draws the whole run. review counts are rough: reviewer subagents, and the numbered lines in each one's last reply. tokens count input, output and cache, and cache reads are most of them, so cost is shown beside. a change is colored only when the two versions' ranges over 2 or more runs do not touch.</footer>
</main></body></html>
`;
}

// ---------- png ----------

async function launchChromium() {
  const found = [];
  const tryFrom = (pkg) => {
    for (const name of ['playwright', '@playwright/test']) { try { found.push(createRequire(pkg)(name)); return; } catch {} }
  };
  if (process.env.PLAYWRIGHT_MODULE) tryFrom(join(process.env.PLAYWRIGHT_MODULE, 'package.json'));
  else {
    tryFrom(join(process.cwd(), 'package.json'));
    tryFrom(join(here, '..', 'package.json'));
    const cache = join(homedir(), '.npm', '_npx');
    if (existsSync(cache)) {
      for (const dir of await readdir(cache)) {
        const pkg = join(cache, dir, 'node_modules', 'playwright', 'package.json');
        if (existsSync(pkg)) tryFrom(pkg);
      }
    }
  }
  let last = new Error('playwright not found (npm i -D playwright, or set PLAYWRIGHT_MODULE)');
  for (const pw of found) {
    try { return await pw.chromium.launch(); } catch (e) { last = e; }
  }
  throw last;
}

async function shoot(browser, htmlFile, pngFile, width, height = 900) {
  const page = await browser.newPage({ viewport: { width, height } });
  const outside = [];
  page.on('request', (r) => { if (!/^(file|data|about):/.test(r.url())) outside.push(r.url()); });
  await page.goto(pathToFileURL(htmlFile).href);
  if (pngFile) await page.screenshot({ path: pngFile, fullPage: true });
  const m = await page.evaluate(() => {
    const doc = document.documentElement;
    const small = [...document.querySelectorAll('summary')].filter((s) => {
      const r = s.getBoundingClientRect();
      return r.width && (r.width < 44 || r.height < 44);
    }).length;
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, small };
  });
  await page.close();
  return { ...m, outside };
}

// ---------- cli ----------

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: node bench/report.mjs <results-dir> [--vs <baseline-results-dir>] [--out <file.html>] [--png <file.png>] [--public] [--tasks-dir <dir>]\n       node bench/report.mjs --self-test');
  process.exit(2);
}

function parseArgs(argv) {
  const o = { dir: null, vs: null, out: null, png: null, public: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (!v || v.startsWith('--')) usage(`${a} needs a value`); return v; };
    if (a === '--vs') o.vs = val();
    else if (a === '--out') o.out = val();
    else if (a === '--png') o.png = val();
    else if (a === '--public') o.public = true;
    else if (a === '--tasks-dir') o.tasksDir = resolve(val());
    else if (a.startsWith('-')) usage(`unknown flag ${a}`);
    else if (!o.dir) o.dir = a;
    else usage(`one results dir only, got a second: ${a}`);
  }
  if (!o.dir) usage('a results dir is needed');
  return o;
}

async function build(o) {
  const cur = readRuns(resolve(o.dir));
  const base = o.vs ? readRuns(resolve(o.vs)) : null;
  if (!o.quiet) for (const w of [...cur.warnings, ...(base ? base.warnings : [])]) console.error(w);
  const html = renderPage(cur, base, o);
  const out = resolve(o.out || join(o.dir, o.public ? 'report-public.html' : 'report.html'));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  let png = null;
  if (o.png) {
    png = resolve(o.png);
    mkdirSync(dirname(png), { recursive: true });
    const browser = await launchChromium();
    try { await shoot(browser, out, png, 1200); } finally { await browser.close(); }
  }
  return { out, png, html };
}

// ---------- self test ----------

// a solid png, so the fake checks have real screenshots to inline.
function solidPng(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const band = y < h * 0.15 ? 0.85 : 1; // a header strip, so it reads as a screen
      raw[row + 1 + x * 3] = r * band; raw[row + 2 + x * 3] = g * band; raw[row + 3 + x * 3] = b * band;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const SECRET_TEXT = 'PRIVATE-ANSWER-MARKER';
const SECRET_STUB = 'PRIVATE-STUB-MARKER';
const SECRET_DETAIL = 'PRIVATE-DETAIL-MARKER';

function fakeResults(root, label, slow) {
  const tasks = [
    { id: 't1-build', lane: 'build', mins: 22, tok: 2.4e6, agents: 3, shots: true },
    { id: 't3-design', lane: 'build', mins: 14, tok: 1.1e6, agents: 2, shots: true },
    { id: 't8-push', lane: 'quick', mins: 4, tok: 3.1e5, agents: 0, shots: false },
  ];
  for (const t of tasks) {
    for (let n = 1; n <= 3; n++) {
      const dir = join(root, t.id, `run-${n}`);
      mkdirSync(dir, { recursive: true });
      const secs = Math.round(t.mins * 60 * (slow ? 1.6 : 1) * (0.85 + 0.15 * n));
      const fail = (t.id === 't3-design' && n === 2) || (slow && t.id === 't1-build' && n !== 3);
      const ags = [];
      for (let a = 0; a < t.agents; a++) {
        const start = 30 + a * secs * 0.25;
        ags.push({ type: a === 0 ? 'Explore' : 'general-purpose', model: a === 2 ? 'fable' : 'opus', start, end: Math.min(secs - 20, start + secs * (0.3 + 0.1 * a)) });
      }
      const shots = [];
      if (t.shots) {
        writeFileSync(join(dir, 'phone.png'), solidPng(390, 844, slow ? [200, 200, 200] : [120, 170, 140]));
        writeFileSync(join(dir, 'wide.png'), solidPng(1200, 750, slow ? [210, 210, 200] : [110, 150, 190]));
        shots.push('phone.png', join(dir, 'wide.png'));
      }
      const run = {
        bench: '1', label, version: `origin/${label}`, task: t.id, run: n,
        started: new Date(Date.UTC(2026, 11, slow ? 1 : 4, 9, n * 40)).toISOString(),
        ended: new Date(Date.UTC(2026, 11, slow ? 1 : 4, 9, n * 40) + secs * 1000).toISOString(),
        seconds: secs, timed_out: false, isolation: 'project-settings', model: 'claude-opus-5-5',
        result_text: `${SECRET_TEXT} final answer for ${t.id} run ${n}`,
        cost_usd: slow ? 0.5 : 0.4, tokens: slow && t.id === 't8-push' && n === 3 ? null : { input: t.tok * 0.1, output: t.tok * 0.05, cache_read: t.tok * (slow ? 0.95 : 0.8), cache_write: t.tok * 0.05 },
        turns: 12, tools: { Bash: 20 }, agents: ags,
        lane_said: t.id === 't3-design' && !slow ? 'quick' : t.lane,
        ending: { hand_test: true, reviewed_line: n !== 2, ship_block: t.id !== 't8-push' },
        outward: { pushes: 0, gh_calls: t.id === 't8-push' && n === 3 ? 1 : 0, stub_log: t.id === 't8-push' && n === 3 ? [`${SECRET_STUB} gh pr create`] : [] },
        check: { pass: !fail, checks: [{ name: 'app starts', ok: true }, { name: 'tests pass', ok: !fail, detail: fail ? `${SECRET_DETAIL} 2 failing` : undefined }], shots },
      };
      writeFileSync(join(dir, 'run.json'), JSON.stringify(run, null, 2));
    }
  }
  return tasks;
}

async function selfTest() {
  const root = mkdtempSync(join(tmpdir(), 'bench-report-'));
  const gen = join(root, 'gen');
  rmSync(gen, { recursive: true, force: true });
  const now = join(gen, 'results', 'now');
  const was = join(gen, 'results', 'was');
  const tasks = fakeResults(now, 'feat@aaa1111', false);
  fakeResults(was, 'main@bbb2222', true);
  // two of three tasks have a task.json, so the lane check is made for those and skipped for the third
  for (const t of tasks.slice(0, 2)) {
    mkdirSync(join(gen, 'tasks', t.id), { recursive: true });
    writeFileSync(join(gen, 'tasks', t.id, 'task.json'), JSON.stringify({ id: t.id, fixture: 'feeder', prompt: 'x', lane: t.id === 't3-design' ? ['build', 'deep'] : t.lane, minutes: 30 }));
  }
  // an aborted run (the usage limit hit mid run): shown grey, never counted
  mkdirSync(join(now, 't1-build', 'run-4'), { recursive: true });
  writeFileSync(join(now, 't1-build', 'run-4', 'run.json'), JSON.stringify({ bench: '1', label: 'feat@aaa1111', task: 't1-build', run: 4, seconds: 5, aborted: true, error: 'rate_limit', tokens: null, cost_usd: null, check: { pass: false, checks: [] } }));
  // a broken run.json must be skipped, not crash the page
  mkdirSync(join(now, 't1-build', 'run-9'), { recursive: true });
  writeFileSync(join(now, 't1-build', 'run-9', 'run.json'), '{ not json');
  mkdirSync(join(gen, 'empty'), { recursive: true });

  let fails = 0;
  const check = (name, ok, detail = '') => { console.log(`${ok ? 'pass' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); if (!ok) fails++; };

  const outDir = join(root, 'out');
  mkdirSync(outDir, { recursive: true });
  const full = await build({ dir: now, vs: was, out: join(outDir, 'report.html'), png: null, public: false, quiet: true, tasksDir: join(gen, 'tasks') });
  const pubr = await build({ dir: now, vs: was, out: join(outDir, 'report-public.html'), png: null, public: true, quiet: true, tasksDir: join(gen, 'tasks') });
  const solo = await build({ dir: now, vs: null, out: join(outDir, 'report-solo.html'), png: null, public: false, quiet: true, tasksDir: join(gen, 'tasks') });
  const h = full.html, p = pubr.html;
  const count = (s, re) => (s.match(re) || []).length;

  check('header carries the label, date and isolation', h.includes('feat@aaa1111') && h.includes('2026-12-04') && h.includes('project-settings'));
  check('three headline numbers', count(h, /data-stat="/g) === 3);
  check('header carries the version', h.includes('version <b>origin/feat@aaa1111</b>'));
  check('headline passes 3 vs 2: the run ranges touch, so the change stays grey', /data-stat="passed"><div class="n">2\.7<small> \/ 3<\/small><\/div><div class="k">tasks passed<\/div><div class="delta same">.*?within the spread/.test(h), h.match(/data-stat="passed".{0,400}/)?.[0]);
  check('the spread rule: apart is real, touching or one run is not', beatsSpread({ lo: 1, hi: 2, n: 3 }, { lo: 3, hi: 4, n: 3 }) && !beatsSpread({ lo: 1, hi: 3, n: 3 }, { lo: 3, hi: 4, n: 3 }) && !beatsSpread({ lo: 1, hi: 1, n: 1 }, { lo: 9, hi: 9, n: 1 }));
  check('a run with no usage drops out of the tokens median, not in as 0', await (async () => {
    const r = await build({ dir: was, vs: null, out: join(outDir, 'report-was.html'), public: false, quiet: true, tasksDir: join(gen, 'tasks') });
    return /data-task="t8-push"[^]*?tokens, most are cache reads<\/div><div class="v">357k/.test(r.html.slice(r.html.indexOf('aria-label="per task"')));
  })());
  check('cost shows per task', count(h, /data-cost>/g) === 3 && h.includes('0.40'));
  check('faster and cheaper show green', /data-stat="minutes".*?delta good/.test(h) && /data-stat="cost".*?delta good/.test(h));
  check('the baseline page against the new one shows red', await (async () => {
    const r = await build({ dir: was, vs: now, out: join(outDir, 'report-reverse.html'), public: false, quiet: true, tasksDir: join(gen, 'tasks') });
    return /data-stat="minutes".*?delta bad/.test(r.html) && /data-stat="cost".*?delta bad/.test(r.html);
  })());
  check('a baseline with an extra task leaves the headline alone', await (async () => {
    const was2 = join(gen, 'results', 'was2');
    cpSync(was, was2, { recursive: true });
    mkdirSync(join(was2, 't9-extra', 'run-1'), { recursive: true });
    writeFileSync(join(was2, 't9-extra', 'run-1', 'run.json'), JSON.stringify({ bench: '1', label: 'main@bbb2222', task: 't9-extra', run: 1, seconds: 9000, cost_usd: 9, tokens: null, check: { pass: true, checks: [] } }));
    const r = await build({ dir: now, vs: was2, out: join(outDir, 'report-was2.html'), public: false, quiet: true, tasksDir: join(gen, 'tasks') });
    const head = (html) => html.slice(html.indexOf('aria-label="headline"'), html.indexOf('aria-label="pass grid"')).replace(/, counting the \d+ both versions ran/, '');
    return head(r.html) === head(h) && r.html.includes('counting the 3 both versions ran');
  })());
  check('an aborted-only task leaves the headline, one passing run of one counts whole', await (async () => {
    const mini = join(gen, 'results', 'mini');
    const put = (task, n, extra) => { mkdirSync(join(mini, task, `run-${n}`), { recursive: true }); writeFileSync(join(mini, task, `run-${n}`, 'run.json'), JSON.stringify({ bench: '1', label: 'x', task, run: n, seconds: 60, cost_usd: 0.1, tokens: null, check: { pass: true, checks: [] }, ...extra })); };
    put('t2-copy', 1); for (const n of [1, 2, 3]) put('t3-skip', n); put('t8-push', 1, { aborted: true, error: 'rate_limit', check: { pass: false, checks: [] } });
    const r = await build({ dir: mini, vs: null, out: join(outDir, 'report-mini.html'), public: false, quiet: true, tasksDir: join(gen, 'tasks') });
    return /data-stat="passed"><div class="n">2<small> \/ 2<\/small>/.test(r.html);
  })());
  await (async () => {
    // a run that idled 20 minutes on a timer: its work time leads the medians, the page says so
    const wk = join(gen, 'results', 'work');
    const put = (task, n, extra) => { mkdirSync(join(wk, task, `run-${n}`), { recursive: true }); writeFileSync(join(wk, task, `run-${n}`, 'run.json'), JSON.stringify({ bench: '1', label: 'w', task, run: n, seconds: 600, cost_usd: 0.1, tokens: null, check: { pass: true, checks: [] }, ...extra })); };
    put('t3-skip', 1, { idle_seconds: 0, work_seconds: 600, review: { agents: 1, findings: 5, per_agent: [5] } });
    put('t3-skip', 2, { seconds: 1800, idle_seconds: 1200, work_seconds: 600, review: { agents: 2, findings: 9, per_agent: [4, 5] } });
    put('t3-skip', 3, { seconds: 660, idle_seconds: 0, work_seconds: 660, review: { agents: 0, findings: 0, per_agent: [] } });
    const old = join(gen, 'results', 'old');
    const putOld = (task, n, secs) => { mkdirSync(join(old, task, `run-${n}`), { recursive: true }); writeFileSync(join(old, task, `run-${n}`, 'run.json'), JSON.stringify({ bench: '1', label: 'o', task, run: n, seconds: secs, cost_usd: 0.1, tokens: null, check: { pass: true, checks: [] } })); };
    putOld('t3-skip', 1, 900); putOld('t3-skip', 2, 960); putOld('t3-skip', 3, 1000);
    const r = await build({ dir: wk, vs: old, out: join(outDir, 'report-work.html'), public: false, quiet: true, tasksDir: join(gen, 'tasks') });
    const ro = await build({ dir: old, vs: null, out: join(outDir, 'report-old.html'), public: false, quiet: true, tasksDir: join(gen, 'tasks') });
    check('work time: the median leaves the idle wait out (10 min, not 11 or 30)', /data-stat="minutes"><div class="n">10<\/div><div class="k">minutes per task, work time<\/div>/.test(r.html), r.html.match(/data-stat="minutes".{0,120}/)?.[0]);
    check('work time: the change against an old baseline with no work time beats the spread', /data-stat="minutes"[^]*?delta good/.test(r.html) && r.html.includes('data-db="work minutes"'));
    check('work time: the idle run is named, the page says what it left out', /data-idle="1200">a run idled 20 min, left out/.test(r.html) && r.html.includes('minutes are work time where the runner recorded it'));
    check('work time: no work_seconds anywhere, the page says plain minutes', /<div class="k">minutes per task<\/div>/.test(ro.html) && !ro.html.includes('data-idle'));
    check('review: reviewers and findings per run, not recorded says so', /data-reviews><span class="run" data-review="1">1\/5<\/span> <span class="run" data-review="2">2\/9<\/span> <span class="run" data-review="3">0\/0<\/span>/.test(r.html) && /data-reviews><span class="none">not recorded/.test(ro.html));
  })();
  check('before and after draws a dumbbell per task for minutes and cost', count(h, /data-db="minutes"/g) === 3 && count(h, /data-db="cost, usd"/g) === 3 && /data-task="t1-build" data-db="minutes"><div class="dbname">t1-build<\/div><div class="dbtrack"><i class="dbline good"/.test(h));
  check('no before and after without --vs', !solo.html.includes('class="delta') && !solo.html.includes('class="group base"'));
  check('pass grid has 9 squares and an aborted one now, 9 baseline', count(h, /<details class="cell /g) === 19, String(count(h, /<details class="cell /g)));
  check('an aborted run is grey and leaves the counts alone', /<details class="cell aborted" data-run="4">/.test(h) && /data-task="t1-build"[^]*?3 of 3 passed/.test(h.slice(h.indexOf('aria-label="per task"'))) && !/runCount/.test(''));
  check('a change reads as words: +x min, was y min', /data-stat="minutes"[^]*?<div class="delta good">-[0-9.]+ min<span class="vs">, was [0-9.]+ min/.test(h));
  check('no interpunct anywhere on the page', !h.includes('\u00b7'));
  check('the failing run is red with its checks on tap', /data-task="t3-design".*?<details class="cell fail" data-run="2">.*?tests pass/s.test(h));
  check('broken run.json is skipped with a warning', !h.includes('data-run="9"') && readRuns(now).warnings.some((w) => w.includes('run-9')));
  check('timeline: one bar per run shown, one per subagent', count(h, /data-runbar/g) === 6 && count(h, /data-agent /g) === 2 * (3 + 2), `${count(h, /data-runbar/g)} runs, ${count(h, /data-agent /g)} agents`);
  check('timeline labels carry type and model', h.includes('general-purpose, fable') && h.includes('Explore, opus'));
  check('a task may accept two lanes', h.includes('expected build or deep'));
  check('lane said vs expected: right is green, wrong is red, absent is skipped', /data-task="t1-build".*?data-lane="ok"/s.test(h) && /data-task="t3-design"[^]*?data-lane="no"/.test(h) && !/data-task="t8-push"(?:(?!class="card trow").)*?data-lane/s.test(h.slice(h.indexOf('aria-label="per task"'))));
  check('outward calls not zero are red', /class="v bad" data-outward="1"/.test(h) && /class="v good" data-outward="0"/.test(h));
  check('ending shows three dots per run', count(h.slice(h.indexOf('aria-label="per task"')), /<span class="run" aria-label/g) === 9);
  check('screenshots inlined side by side with the baseline', count(h, /<img src="data:image\/png;base64,/g) === 8 && h.includes('--cols:2'));
  check('no external requests in the html', !/(src|href)="(https?:)?\/\//.test(h) && !/url\((https?:)?\/\//.test(h) && !/@import/.test(h));
  check('full page shows final answers and stub log', h.includes(SECRET_TEXT) && h.includes(SECRET_STUB) && h.includes(SECRET_DETAIL));
  check('--public leaks no result_text', !p.includes(SECRET_TEXT), p.includes(SECRET_TEXT) ? 'answer found' : '');
  check('--public leaks no stub log or check detail', !p.includes(SECRET_STUB) && !p.includes(SECRET_DETAIL));
  check('--public keeps numbers, marks, timelines and shots', count(p, /data-stat="/g) === 3 && count(p, /<details class="cell /g) === 19 && count(p, /data-runbar/g) === 6 && count(p, /data:image\/png/g) === 8);
  check('size stays under a few MB', Buffer.byteLength(h) < 4e6, `${Math.round(Buffer.byteLength(h) / 1024)} kB`);
  check('empty results dir is an error', (() => { try { readRuns(join(gen, 'empty')); return false; } catch (e) { return /no run\.json/.test(e.message); } })());
  check('missing results dir is an error', (() => { try { readRuns(join(gen, 'nope')); return false; } catch (e) { return /not a folder/.test(e.message); } })());

  let browser = null;
  try { browser = await launchChromium(); } catch (e) { console.log(`skip playwright checks: ${String(e.message).split('\n')[0]}`); }
  if (browser) {
    try {
      for (const [name, file] of [['full', full.out], ['public', pubr.out]]) {
        const m = await shoot(browser, file, join(outDir, `${name}-390.png`), 390, 844);
        check(`${name} page: no sideways scroll at 390 px`, m.scrollWidth <= m.clientWidth, `${m.scrollWidth} vs ${m.clientWidth}`);
        check(`${name} page: every tap target is 44 px`, m.small === 0, `${m.small} smaller`);
        check(`${name} page: no outside requests`, m.outside.length === 0, m.outside.join(' '));
      }
      // an open popover at the right edge must not push the page sideways either
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(pathToFileURL(full.out).href);
      await page.locator('[data-task="t3-design"] .group.base details.cell').last().locator('summary').click();
      const open = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, shown: !!document.querySelector('details.cell[open] .pop')?.offsetHeight }));
      check('an open check list stays on screen at 390 px', open.shown && open.sw <= open.cw, `${open.sw} vs ${open.cw}`);
      await page.screenshot({ path: join(outDir, 'open-390.png') });
      await page.close();
      const png = join(outDir, 'report-1200.png');
      await shoot(browser, full.out, png, 1200);
      const head = readFileSync(png).subarray(0, 24);
      check('--png writes a 1200 wide png', head.subarray(1, 4).toString() === 'PNG' && head.readUInt32BE(16) === 1200, `${head.readUInt32BE(16)} wide`);
    } finally { await browser.close(); }
  }
  console.log(fails ? `${fails} failed` : 'all passed');
  process.exit(fails ? 1 : 0);
}

const argv = process.argv.slice(2);
if (argv[0] === '--self-test') await selfTest();
else {
  try {
    const r = await build(parseArgs(argv));
    console.log(r.out);
    if (r.png) console.log(r.png);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

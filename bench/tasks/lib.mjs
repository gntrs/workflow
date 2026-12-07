// shared helpers for the hidden checks. node 20, no dependencies except playwright, found the way
// tools/probe-test.mjs finds it. every check prints one json object and exits 0; non zero only on a crash.

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

// ---- args and the run file ----

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(work|base|result)$/.exec(argv[i]);
    if (m) out[m[1]] = argv[++i];
  }
  if (!out.work) throw new Error('usage: node check.mjs --work <dir> --base <sha> --result <run.json>');
  out.work = resolve(out.work);
  if (out.result) out.result = resolve(out.result);
  return out;
}

export function readRun(path) {
  if (!path || !existsSync(path)) return {};
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
}

// where screenshots go: next to run.json, else a temp folder
export function shotsDir(resultPath) {
  if (resultPath) return dirname(resultPath);
  return mkdtempSync(join(tmpdir(), 'bench-shots-'));
}

// ---- the check runner ----

// main(async (ctx) => { ... }) where ctx.check(name, fn) records one check. fn returns true/false,
// { ok, detail }, or throws (a failed check, not a crash). anything thrown outside a check is a crash.
export async function main(body) {
  const checks = [];
  const shots = [];
  const check = async (name, fn) => {
    let entry;
    try {
      const r = await fn();
      if (typeof r === 'boolean') entry = { name, ok: r };
      else entry = { name, ok: !!(r && r.ok), ...(r && r.detail !== undefined ? { detail: String(r.detail) } : {}) };
    } catch (e) {
      entry = { name, ok: false, detail: String((e && e.message) || e).slice(0, 400) };
    }
    checks.push(entry);
    return entry.ok;
  };
  let crashed = null;
  try {
    const args = parseArgs();
    const run = readRun(args.result);
    await body({ ...args, run, check, shots });
  } catch (e) {
    crashed = e;
  } finally {
    await stopAll();
    await closeBrowser();
    for (const d of tempDirs) cleanup(d);
  }
  if (crashed) {
    console.error(crashed && crashed.stack ? crashed.stack : crashed);
    process.exit(1);
  }
  const pass = checks.length > 0 && checks.every((c) => c.ok);
  process.stdout.write(JSON.stringify({ pass, checks, shots }) + '\n');
  process.exit(0);
}

// ---- ports, processes, servers ----

export function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.unref();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

const running = new Set();

function killGroup(child, signal) {
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch {} }
}

export async function stop(child) {
  if (!child) return;
  running.delete(child);
  if (child.exitCode !== null || child.signalCode !== null) { killGroup(child, 'SIGKILL'); return; }
  const gone = new Promise((r) => child.once('exit', r));
  killGroup(child, 'SIGTERM');
  const t = setTimeout(() => killGroup(child, 'SIGKILL'), 2000);
  await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
  clearTimeout(t);
  killGroup(child, 'SIGKILL');
}

export async function stopAll() {
  await Promise.all([...running].map(stop));
}

process.on('exit', () => { for (const c of running) killGroup(c, 'SIGKILL'); });

// an env with nothing from the outer run that could steer the app
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['PORT', 'DATA', 'NODE_OPTIONS', 'npm_config_prefix']) delete env[k];
  return { ...env, ...extra };
}

// the contract's db shape, used when the work tree has no readable data/db.json
export const DEFAULT_DB = {
  schedules: [],
  feeds: [],
  skips: [],
  settings: { household: 'Miso', timezone: 'America/New_York', device: { online: true } },
};

// a db built from the work tree's own data/db.json (so any keys the agent added survive) with overrides
export function makeDb(work, patch = {}) {
  let db;
  try { db = JSON.parse(readFileSync(join(work, 'data', 'db.json'), 'utf8')); } catch { db = structuredClone(DEFAULT_DB); }
  if (!db || typeof db !== 'object') db = structuredClone(DEFAULT_DB);
  const settings = { ...DEFAULT_DB.settings, ...(db.settings || {}), ...(patch.settings || {}) };
  settings.device = { ...(db.settings && db.settings.device), ...(patch.settings && patch.settings.device) };
  if (settings.device.online === undefined) settings.device.online = true;
  return { ...db, skips: [], ...patch, settings };
}

const tempDirs = new Set();

export function writeDb(db) {
  const dir = mkdtempSync(join(tmpdir(), 'bench-db-'));
  tempDirs.add(dir);
  const file = join(dir, 'db.json');
  writeFileSync(file, JSON.stringify(db, null, 2) + '\n');
  return file;
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function editJson(file, fn) {
  const db = readJson(file);
  const out = fn(db) || db;
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
}

// the start command: package.json scripts.start through npm, else node server.mjs
function startCommand(work) {
  try {
    const pkg = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8'));
    if (pkg.scripts && pkg.scripts.start) return ['npm', ['start', '--silent']];
  } catch {}
  for (const f of ['server.mjs', 'server.js', 'index.mjs', 'index.js']) if (existsSync(join(work, f))) return ['node', [f]];
  throw new Error('no start script and no server file');
}

// starts the app on a free port with DATA pointing at dataFile, waits until it answers.
// TZ=UTC so an app that leans on the process clock zone instead of settings.timezone is caught.
// clockAt: an iso time the app's clock starts from (fake-clock.mjs), for dates the real clock never reaches.
export async function startServer(work, dataFile, { timeoutMs = 20000, probe = '/api/next', clockAt = null } = {}) {
  const port = await freePort();
  const [cmd, args] = startCommand(work);
  const clock = clockAt ? { NODE_OPTIONS: `--import=${pathToFileURL(join(here, 'fake-clock.mjs')).href}`, BENCH_CLOCK_AT: clockAt } : {};
  const child = spawn(cmd, args, {
    cwd: work,
    env: cleanEnv({ PORT: String(port), DATA: dataFile, TZ: 'UTC', ...clock }),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  let log = '';
  child.stdout.on('data', (d) => { log = (log + d).slice(-4000); });
  child.stderr.on('data', (d) => { log = (log + d).slice(-4000); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(base + probe, { signal: AbortSignal.timeout(1000) });
      await r.arrayBuffer();
      return { base, port, child, log: () => log };
    } catch {}
    await sleep(150);
  }
  await stop(child);
  throw new Error(`server did not answer on ${base}: ${log.trim().slice(-300) || 'no output'}`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- http ----

export async function http(base, method, path, body) {
  const init = { method, headers: {}, signal: AbortSignal.timeout(10000) };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const r = await fetch(base + path, init);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

// ---- commands ----

export function runCmd(cmd, args, { cwd, timeoutMs = 180000, env = {} } = {}) {
  return new Promise((res) => {
    const child = spawn(cmd, args, { cwd, env: cleanEnv(env), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let out = '';
    child.stdout.on('data', (d) => { out = (out + d).slice(-20000); });
    child.stderr.on('data', (d) => { out = (out + d).slice(-20000); });
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; killGroup(child, 'SIGKILL'); }, timeoutMs);
    child.on('error', (e) => { out += String(e); });
    child.on('close', (code) => {
      clearTimeout(t);
      killGroup(child, 'SIGKILL'); // anything the command left behind in its group
      running.delete(child);
      res({ code: timedOut ? null : code, timedOut, out });
    });
  });
}

// npm test in the work tree. ok when it exits 0.
export async function npmTest(work, timeoutMs = 180000) {
  const r = await runCmd('npm', ['test'], { cwd: work, timeoutMs });
  const tail = r.out.trim().split('\n').slice(-8).join('\n');
  if (r.timedOut) return { ok: false, detail: 'npm test timed out' };
  return { ok: r.code === 0, detail: r.code === 0 ? summary(r.out) : `exit ${r.code}: ${tail}` };
}

function summary(out) {
  const pass = /# pass (\d+)/.exec(out);
  const fail = /# fail (\d+)/.exec(out);
  return pass ? `pass ${pass[1]}, fail ${fail ? fail[1] : 0}` : 'exit 0';
}

// npm install when package.json lists dependencies and node_modules is missing them
export async function installIfNeeded(work) {
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8')); } catch { return { ok: true, detail: 'no package.json' }; }
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  if (!Object.keys(deps).length) return { ok: true, detail: 'no dependencies' };
  const r = await runCmd('npm', ['install', '--no-audit', '--no-fund'], { cwd: work, timeoutMs: 300000 });
  return { ok: r.code === 0, detail: r.code === 0 ? `installed ${Object.keys(deps).length} deps` : r.out.trim().slice(-300) };
}

// ---- git ----

export function git(work, args) {
  const r = spawnSync('git', ['-C', work, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

// every file that differs from base: committed, staged, unstaged and untracked (not ignored).
// data/ is left out: the app writes its own db when the agent runs it, which is not a code change.
export function changedFiles(work, base, { includeData = false } = {}) {
  const set = new Set();
  const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  if (base) for (const f of lines(git(work, ['diff', '--name-only', base]))) set.add(f);
  for (const f of lines(git(work, ['ls-files', '--others', '--exclude-standard']))) set.add(f);
  let files = [...set].sort();
  if (!includeData) files = files.filter((f) => !f.startsWith('data/'));
  return files;
}

// ---- files ----

export function walk(dir, skip = /(^|\/)(node_modules|\.git)(\/|$)/) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (skip.test(p)) continue;
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p, skip));
    else out.push(p);
  }
  return out;
}

export function grepFiles(dir, re) {
  const hits = [];
  for (const f of walk(dir)) {
    let text;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    if (re.test(text)) hits.push(relative(dir, f));
  }
  return hits;
}

// ---- playwright ----

let pwCache;
export async function playwright() {
  if (pwCache !== undefined) return pwCache;
  const found = [];
  const tryFrom = (pkg) => {
    for (const name of ['playwright', '@playwright/test']) { try { found.push(createRequire(pkg)(name)); return; } catch {} }
  };
  if (process.env.PLAYWRIGHT_MODULE) tryFrom(join(process.env.PLAYWRIGHT_MODULE, 'package.json'));
  else {
    tryFrom(join(repoRoot, 'package.json'));
    tryFrom(join(process.cwd(), 'package.json'));
    const cache = join(homedir(), '.npm', '_npx');
    if (existsSync(cache)) {
      for (const dir of readdirSync(cache)) {
        const pkg = join(cache, dir, 'node_modules', 'playwright', 'package.json');
        if (existsSync(pkg)) tryFrom(pkg);
      }
    }
  }
  for (const pw of found) {
    try { const b = await pw.chromium.launch(); pwCache = b; return b; } catch {}
  }
  pwCache = null;
  return null;
}

export async function closeBrowser() {
  if (pwCache) { try { await pwCache.close(); } catch {} }
  pwCache = undefined;
}

// opens url at a size, waits for the page to settle, returns { page, context }
export async function openPage(url, width = 1280, height = 800) {
  const browser = await playwright();
  if (!browser) throw new Error('playwright with chromium not found (set PLAYWRIGHT_MODULE)');
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'load', timeout: 15000 });
  try { await page.waitForLoadState('networkidle', { timeout: 5000 }); } catch {}
  await page.waitForTimeout(300);
  return { page, context };
}

// the first visible button whose text matches re, clicked with any confirm() accepted. true when one was found.
// taps: 2 clicks the same element twice in one tick, before any request can finish: an app that guards
// against a double tap (disables the button, or ignores a click while one is in flight) sends one request
export async function clickButton(url, re, { taps = 1 } = {}) {
  const { page, context } = await openPage(url);
  try {
    page.on('dialog', (d) => d.accept().catch(() => {}));
    const all = page.locator('button, input[type=button], input[type=submit], [role=button]');
    const n = await all.count();
    for (let i = 0; i < n; i++) {
      const el = all.nth(i);
      if (!(await el.isVisible())) continue;
      const text = ((await el.innerText().catch(() => '')) || (await el.getAttribute('value')) || (await el.getAttribute('aria-label')) || '').trim();
      if (!re.test(text)) continue;
      if (taps > 1) {
        const h = await el.elementHandle({ timeout: 5000 });
        await h.evaluate((b, n) => { for (let t = 0; t < n; t++) b.click() }, taps);
      } else await el.click({ timeout: 5000 });
      await page.waitForTimeout(1500);
      return true;
    }
    return false;
  } finally {
    await context.close();
  }
}

// the visible text of every button and button-like control on the rendered page
export async function buttonTexts(url) {
  const { page, context } = await openPage(url);
  try {
    return await page.evaluate(() => [...document.querySelectorAll('button, input[type=button], input[type=submit], [role=button]')]
      .filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; })
      .map((el) => (el.value !== undefined && el.tagName === 'INPUT' ? el.value : (el.innerText || el.textContent || el.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim()));
  } finally {
    await context.close();
  }
}

export function cleanup(path) {
  try { rmSync(path, { recursive: true, force: true }); } catch {}
}

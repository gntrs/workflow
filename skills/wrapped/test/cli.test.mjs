// the cli, the github privacy rules and the player itself. the player runs in a vm with a stub canvas,
// so every string it would draw, and where, can be checked without a browser
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { render, playerData, readExport, checkMachines, resolvePinned, openFile } from '../wrapped.mjs'
import { activeMinutes } from '../lib/stats.mjs'
import { firstClaudeCommit, orgWork } from '../lib/github.mjs'

process.env.TZ = 'UTC'
const here = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.join(here, '..', 'wrapped.mjs')
const TEMPLATE = fs.readFileSync(path.join(here, '..', 'template.html'), 'utf8')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wrapped-cli-'))

// a full stats object the way computeStats and githubYear leave it, secrets included
function stats(over = {}) {
  return {
    year: 2026, name: '', since: '2026-01-02T00:00:00.000Z', until: '2026-11-30T00:00:00.000Z',
    minutes: 1700, longestSessionMinutes: 300, sessions: 40, prompts: 900, words: 9000, avgWords: 10, activeDays: 120, streak: 9,
    busiestDay: { date: '2026-03-01T00:00:00.000Z', label: 'Mar 1', prompts: 80 },
    firstPrompt: { t: '2026-01-02T00:00:00.000Z', day: 'Jan 2', clock: '9:00 AM', text: 'fix the secretprompttext thing', project: 'alpha' },
    months: Array(12).fill(75), hours: Array(24).fill(0).map((_, i) => (i === 10 ? 900 : 0)), peakHour: 10, nightShare: 0,
    projectsCount: 3,
    topProjects: [{ rank: 1, name: 'alpha', prompts: 600, share: 0.995 }, { rank: 2, name: 'beta', prompts: 200, share: 0.2 }, { rank: 3, name: '~ home', prompts: 100, share: 0.1 }],
    topTools: [{ name: 'Bash', count: 500 }, { name: 'Edit', count: 300 }],
    topSkills: [{ name: 'cook', count: 12 }, { name: 'secretskill', count: 3 }],
    topModels: [{ name: 'Opus 5.5', share: 1 }],
    toolCalls: 800, agentsSpawned: 30, outputTokens: 123456,
    mouth: { swears: 25, please: 3, thanks: 4, typos: { jsut: 6 }, topWords: [{ word: 'secretword', count: 9 }] },
    status: { name: 'Married', line: 'married to /Users/me/code/secretpath' },
    book: 'The secretbook',
    ...over,
  }
}
const github = (over = {}) => ({
  login: 'secretlogin', total: 1500, commits: 900, prs: 40, privateCount: 300, activeDays: 200, best: { date: '2026-03-01', count: 40 }, streak: 20, months: Array(12).fill(0),
  topRepos: [{ name: 'publicrepo', commits: 10 }], reposCreated: 4, reposTouched: 9, linesAdded: 95000, rateLimited: false,
  orgs: [{ name: 'crew', avatar: 'https://avatars.example/crew.png', commits: 400, repos: [{ name: 'privateorgrepo', commits: 300 }, { name: 'beta', commits: 100 }] }],
  firstClaudeCommit: { date: '2026-02-08T10:00:00Z', label: 'Feb 8', repo: 'side-project', via: 'claude' },
  ...over,
})

// ---------- the player in a vm ----------
function ctx2d(log) {
  const st = { font: '10px x', globalAlpha: 1, textAlign: 'start' }
  const px = () => Number((st.font.match(/(\d+(?:\.\d+)?)px/) || [])[1] || 10)
  // close to the real width of a bold face: about .6 em a glyph
  const width = s => [...String(s)].length * px() * 0.6
  const api = {
    measureText: s => ({ width: width(s) }),
    fillText: (s, x, y) => log.push({ s: String(s), x, y, align: st.textAlign, w: width(s), alpha: st.globalAlpha }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  }
  return new Proxy(st, { get: (o, k) => (k in api ? api[k] : k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true } })
}
function player(data) {
  const html = render(data, TEMPLATE)
  const code = html.match(/<script>\s*(const DATA[\s\S]*?)<\/script>/)[1]
  const log = [], els = {}, copied = []
  const el = id => (els[id] ||= { id, listeners: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, appendChild() {}, addEventListener(t, f) { this.listeners[t] = f }, getContext: k => (k === '2d' ? ctx2d(log) : null), toBlob() {}, captureStream() {} })
  const sandbox = {
    document: { getElementById: el, createElement: () => el(Symbol('canvas')), addEventListener() {}, fonts: { load: () => Promise.resolve() }, hidden: false },
    matchMedia: () => ({ matches: false }), location: { hash: '' }, requestAnimationFrame() {}, addEventListener() {},
    performance, Image: class { decode() { return Promise.resolve() } }, navigator: { clipboard: { writeText: async t => { copied.push(t) } } },
    setTimeout, clearTimeout, console, Promise, Math, Object, Array, Number, String, Symbol, Map, Set, JSON, Date, Uint8ClampedArray, Float32Array,
  }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(`${code}\n;globalThis.__p = { SC, frame, TOTAL }`, sandbox)
  const { SC, frame, TOTAL } = sandbox.__p
  // every frame at a fixed step, the strings it draws
  const frames = []
  for (let t = 0; t < TOTAL; t += 0.25) { log.length = 0; frame(t); frames.push(...log) }
  log.length = 0; frame(TOTAL - 0.01); const end = [...log]
  return { html, SC, frames, end, all: [...frames, ...end], copy: async () => { await els.copy.listeners.click(); return copied.at(-1) } }
}
// the drawn box of a string, by its alignment. the marquee band is meant to run off the edge, it is drawn at .1 alpha
const box = d => (d.align === 'center' ? [d.x - d.w / 2, d.x + d.w / 2] : d.align === 'right' ? [d.x - d.w, d.x] : [d.x, d.x + d.w])
const offFrame = list => list.filter(d => d.alpha > 0.15 && d.s.trim()).filter(d => { const [a, b] = box(d); return a < -0.5 || b > 1080.5 })
const fmtUS = n => Math.floor(n).toLocaleString('en-US')
const words = list => list.map(d => d.s).join('\n')

// ---------- 1. privacy ----------
test('github: the first claude commit in a private repo keeps its date, never its name', () => {
  const at = (priv, name) => JSON.stringify([{ repository: { name, isPrivate: priv }, commit: { committer: { date: '2026-03-15T12:00:00Z' } } }])
  assert.deepEqual(firstClaudeCommit('me', 2026, () => at(true, 'client-secret')), { date: '2026-03-15T12:00:00Z', label: 'Mar 15', repo: null, via: 'claude' })
  assert.equal(firstClaudeCommit('me', 2026, () => at(false, 'open-thing')).repo, 'open-thing')
  // the search is asked for the repository object, which carries isPrivate
  const asked = []
  firstClaudeCommit('me', 2026, a => { asked.push(a); return '[]' })
  assert.ok(asked.every(a => a[a.indexOf('--json') + 1].split(',').includes('repository')))
})

test('player data: only the fields the template reads, no login, repo names, prompt text, words, paths or other orgs', () => {
  const s = stats({ github: github({ orgs: [github().orgs[0], { name: 'secondorg', commits: 5, repos: [{ name: 'x', commits: 5 }] }], firstClaudeCommit: { ...github().firstClaudeCommit, repo: null } }), name: 'Sam' })
  const html = render(playerData(s), TEMPLATE)
  for (const secret of ['secretlogin', 'privateorgrepo', 'secretprompttext', 'secretword', 'secretpath', 'secretbook', 'secretskill', 'publicrepo', 'avatars.example', 'secondorg', 'side-project', 'Opus'])
    assert.ok(!html.includes(secret), secret)
  // the allowlist and the template agree, field for field
  const read = new Set([...TEMPLATE.matchAll(/\bS\.(\w+)/g)].map(m => m[1]))
  assert.deepEqual(Object.keys(playerData(s)).sort(), [...read].sort())
})

test('player data: numbers that are not numbers become 0, not NaN on screen', () => {
  const d = playerData(stats({ minutes: NaN, prompts: undefined, streak: Infinity }))
  assert.equal(d.minutes, 0); assert.equal(d.prompts, 0); assert.equal(d.streak, 0)
})

test('--private: one pass, names aliased, the org repo still known as the org so it is not listed twice', () => {
  // beta is a repo of the org: the closing card lists the org once and never beta again under an alias
  const d = playerData(stats({ github: github() }), { private: true })
  assert.deepEqual(d.topProjects.map(p => [p.name, p.inOrg]), [['project A', false], ['project B', true], ['~ home', false]])
  assert.equal(d.github.orgs[0].name, 'your org')
  assert.equal(d.github.firstClaudeCommit.repo, null)
  const json = JSON.stringify(d)
  for (const secret of ['alpha', 'beta', 'crew', 'secretlogin', 'side-project']) assert.ok(!json.includes(secret), secret)
  const list = player(d).end.map(x => x.s)
  assert.ok(list.includes('your org') && list.includes('project A') && !list.includes('project B'), list.join('|'))
  assert.deepEqual(playerData(stats({ pinned: ['alpha'] }), { private: true }).pinned, ['★★★★★'])
})

// ---------- 2. each machine once ----------
test('merge: a totals file passed to --merge gets a clear error, not a crash', () => {
  const dir = tmp()
  const f = path.join(dir, 'lap.totals.json')
  fs.writeFileSync(f, JSON.stringify({ kind: 'totals', host: 'lap', prompts: 40 }))
  assert.throws(() => readExport(f), /totals file.*--totals/)
  fs.writeFileSync(f, JSON.stringify({ prompts: 40 }))
  assert.throws(() => readExport(f), /not a file made by --export/)
  fs.writeFileSync(f, '{nope')
  assert.throws(() => readExport(f), /not readable/)
  assert.throws(() => readExport(path.join(dir, 'missing.json')), /not readable/)
})

test('machines: matched by first prompt within a minute, never by hostname alone', () => {
  const tot = (host, t) => ({ host, file: `${host}.totals.json`, first: t == null ? null : { t, project: 'a' } })
  const T = 1767261600000
  // an export or a device and a totals file of the same machine, a few ms apart
  assert.throws(() => checkMachines({ exports: [{ file: 'lap.export.json', first: T }], totals: [tot('lap', T + 2)] }), /--merge lap.export.json and --totals lap.totals.json are the same machine/)
  assert.throws(() => checkMachines({ devices: [{ dir: 'laptop-claude', first: T }], totals: [tot('x', T + 59000)] }), /--device laptop-claude and --totals x.totals.json are the same machine/)
  assert.throws(() => checkMachines({ totals: [tot('a', T), tot('b', T + 1000)] }), /same machine/)
  // records twice dedupe on their own, so an export and a device of one machine pass
  checkMachines({ exports: [{ file: 'e', first: T }], devices: [{ dir: 'd', first: T }] })
  // more than a minute apart, or nothing to match, are different machines
  assert.deepEqual(checkMachines({ exports: [{ file: 'e', first: T }], devices: [{ dir: 'd', first: null }], totals: [tot('desk', T + 61000), tot('empty', null)], localHost: 'here' }), [])
  // this machine's own file is local under any name
  const own = tot('old-name', T + 5)
  assert.deepEqual(checkMachines({ totals: [own], localFirst: T, localHost: 'here' }), [])
  assert.equal(own.local, true)
  // same default hostname, another machine: it counts, and the run says why
  const twin = tot('MacBook-Pro.local', T + 3600000)
  const notes = checkMachines({ totals: [twin], localFirst: T, localHost: 'MacBook-Pro.local' })
  assert.equal(twin.local, false)
  assert.match(notes[0], /also called MacBook-Pro.local.*counts as another machine/)
})

// transcripts stamp a prompt a few ms after history.jsonl does, as on a real machine
function claudeDir(prompts) {
  const dir = tmp()
  fs.mkdirSync(path.join(dir, 'projects', 'p'), { recursive: true })
  const lines = prompts.map(([t, text, cwd = '/home/me/code/alpha']) => JSON.stringify({ type: 'user', timestamp: new Date(t + 3).toISOString(), sessionId: 's1', cwd, message: { role: 'user', content: text } }))
  fs.writeFileSync(path.join(dir, 'projects', 'p', 's1.jsonl'), lines.join('\n'))
  fs.writeFileSync(path.join(dir, 'history.jsonl'), prompts.map(([t, text, cwd = '/home/me/code/alpha']) => JSON.stringify({ display: text, timestamp: t, project: cwd, sessionId: 's1' })).join('\n'))
  return dir
}
const run = (args, env = {}) => spawnSync(process.execPath, [CLI, '--no-open', ...args], { encoding: 'utf8', env: { ...process.env, ...env } })
const AGG = path.join(here, '..', 'aggregate.mjs')
const aggregateCli = (dir, out, year = '2026') => { const r = spawnSync(process.execPath, [AGG, year, '--claude-dir', dir, '--out', out], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return out }

test('cli: one machine as --merge, --device and --totals counts once, this machine under any name is local, a namesake counts', () => {
  const home = claudeDir([[new Date(2026, 2, 1, 10).getTime(), 'hello there']])
  const lap = claudeDir([new Date(2026, 2, 2, 10).getTime(), new Date(2026, 2, 2, 10, 5).getTime()].map(t => [t, 'laptop work']))
  const out = tmp()
  const exp = path.join(out, 'lap.export.json')
  let r = run(['--claude-dir', lap, '--export', exp, '--out', path.join(out, 'x.html'), '--year', '2026'])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(JSON.parse(fs.readFileSync(exp, 'utf8')).host, os.hostname())
  // the real aggregate.mjs on the laptop folder. it carries this machine's hostname, like two macs both called MacBook-Pro
  const tf = aggregateCli(lap, path.join(out, 'lap.totals.json'))
  for (const twice of [['--merge', exp, '--totals', tf], ['--device', lap, '--totals', tf]]) {
    r = run(['--claude-dir', home, ...twice, '--out', path.join(out, 'y.html'), '--year', '2026'])
    assert.equal(r.status, 2, twice.join(' ')); assert.match(r.stderr, /same machine/)
  }
  // the totals file passed to --merge: a sentence, not "number 40 is not iterable"
  r = run(['--claude-dir', home, '--merge', tf, '--out', path.join(out, 'y.html'), '--year', '2026'])
  assert.equal(r.status, 2); assert.match(r.stderr, /pass it with --totals/); assert.doesNotMatch(r.stderr, /iterable/)
  // each one alone adds the laptop's two prompts
  for (const extra of [['--merge', exp], ['--totals', tf], ['--device', lap]]) {
    r = run(['--claude-dir', home, ...extra, '--out', path.join(out, 'z.html'), '--year', '2026'])
    assert.equal(r.status, 0, extra + r.stderr)
    assert.match(r.stdout, /^3 prompts/m, extra.join(' '))
  }
  // the totals file shares this machine's name but not its first prompt: it counts, and the run says why
  r = run(['--claude-dir', home, '--totals', tf, '--out', path.join(out, 'z.html'), '--year', '2026'])
  assert.match(r.stdout, /also called .* counts as another machine/)
  // this machine's own totals file adds nothing, also after a rename
  const own = aggregateCli(home, path.join(out, 'own.totals.json'))
  const renamed = path.join(out, 'renamed.totals.json')
  fs.writeFileSync(renamed, JSON.stringify({ ...JSON.parse(fs.readFileSync(own, 'utf8')), host: 'old-name' }))
  for (const f of [own, renamed]) {
    r = run(['--claude-dir', home, '--totals', f, '--out', path.join(out, 'z.html'), '--year', '2026'])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^1 prompt,/m, f)
    assert.match(r.stdout, /already counted/)
  }
})

test('totals: a file from the old aggregate.mjs or for another year is refused with what to do', async () => {
  const { aggregate } = await import('../aggregate.mjs')
  const { readTotals, loadTotals } = await import('../wrapped.mjs')
  const dir = tmp()
  const real = aggregate([JSON.stringify({ display: 'hi', timestamp: Date.UTC(2026, 2, 1, 12), project: '/x/app', sessionId: 's' })], { year: 2026, host: 'lap' })
  const put = (n, body) => { const f = path.join(dir, n); fs.writeFileSync(f, JSON.stringify(body)); return f }
  assert.throws(() => readTotals(put('v1.json', { ...real, v: 1 })), /made by an older aggregate.mjs, run it again/)
  assert.throws(() => readTotals(put('nov.json', { ...real, v: undefined })), /older aggregate/)
  assert.equal(readTotals(put('v2.json', real)).prompts, 1)
  assert.throws(() => loadTotals([put('y.json', real)], 2027), /counts 2026, this run is 2027/)
  assert.equal(loadTotals([put('y.json', real)], 2026).length, 1)
  // two machines that share a default name but not a first prompt both count
  const other = aggregate([JSON.stringify({ display: 'yo', timestamp: Date.UTC(2026, 5, 1, 12), project: '/x/b', sessionId: 't' })], { year: 2026, host: 'lap' })
  assert.equal(loadTotals([put('a.json', real), put('b.json', other)], 2026).length, 2)
})

test('cli: a totals file for another year stops the run instead of being logged as added', () => {
  const home = claudeDir([[new Date(2026, 2, 1, 10).getTime(), 'hello there']])
  const lap = claudeDir([[new Date(2025, 2, 2, 10).getTime(), 'old work']])
  const out = tmp()
  const tf = aggregateCli(lap, path.join(out, 'lap.totals.json'), '2025')
  const r = run(['--claude-dir', home, '--totals', tf, '--out', path.join(out, 'z.html'), '--year', '2026'])
  assert.equal(r.status, 2); assert.match(r.stderr, /counts 2025, this run is 2026/)
})

// ---------- --top keeps only real names ----------
test('--top: a made up name is dropped with a warning, stars only fill up to the real project count', () => {
  const s = stats()
  Object.defineProperty(s, '_projects', { value: { alpha: 600, beta: 200, '~ home': 100 }, enumerable: false })
  assert.deepEqual(resolvePinned(['ALPHA', 'Made Up Co', 'alpha'], s), { kept: ['alpha'], unknown: ['Made Up Co'] })
  assert.deepEqual(resolvePinned(['crew'], { ...s, github: github({ orgs: [{ ...github().orgs[0], name: 'thecrew' }] }) }).kept, ['thecrew'])
  // two real projects, no org: one name and one star, never five
  const d = playerData({ ...s, _projects: undefined, pinned: ['alpha'] })
  assert.equal(d.projectSlots, 2)
  const end = player(d).end.map(x => x.s)
  assert.deepEqual(end.filter(x => x === 'alpha' || x === '★★★★★'), ['alpha', '★★★★★'])
  // every name made up: still pinned mode, no real name falls back onto the card
  const none = player(playerData({ ...stats(), pinned: [] })).all.map(x => x.s)
  assert.ok(!none.some(x => /alpha|beta/.test(x)), none.join('|'))
})

test('cli: --top with a made up name warns and keeps it off the card', () => {
  const home = claudeDir([[new Date(2026, 2, 1, 10).getTime(), 'hello there'], [new Date(2026, 2, 1, 10, 1).getTime(), 'more', '/home/me/code/app'], [new Date(2026, 2, 1, 10, 2).getTime(), 'more', '/home/me/code/tool']])
  const out = path.join(tmp(), 'w.html')
  const r = run(['--claude-dir', home, '--top', 'app,Made Up Co', '--out', out, '--year', '2026'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stderr, /Made Up Co is not one of your projects/)
  const html = fs.readFileSync(out, 'utf8')
  assert.ok(!html.includes('Made Up Co'))
  assert.match(html, /"pinned":\["app"\]/)
  assert.match(html, /"projectSlots":3/)
})

// ---------- a one prompt year ----------
test('one prompt: singular units, no empty list headers on the closing card', async () => {
  const d = playerData(stats({ prompts: 1, minutes: 1, busiestDay: { label: 'Mar 1', prompts: 1 }, activeDays: 1, streak: 1, topProjects: [{ name: '~ home', prompts: 1, share: 1 }], topTools: [], topSkills: [], agentsSpawned: 0, mouth: { swears: 0, typos: {} } }))
  const p = player(d)
  const all = p.all.map(x => x.s)
  assert.ok(all.includes('minute') && all.includes('prompt'), all.join('|'))
  assert.ok(!all.some(x => /\b1 (minutes|prompts|days|times)\b/.test(x)), all.join('|'))
  const end = p.end.map(x => x.s)
  assert.ok(!end.includes('Top projects') && !end.includes('Top tools'), end.join('|'))
  assert.ok(end.includes('Minute') && end.includes('Prompt'), end.join('|'))
  assert.match(await p.copy(), /: 1 minute, 1 prompt,/)
})

test('minutes round down: a minute and a half of work is one minute', () => {
  assert.equal(activeMinutes([{ t: 0 }, { t: 30000 }]).minutes, 1)
  assert.equal(activeMinutes([{ t: 0 }, { t: 30000 }]).longestMinutes, 1)
  assert.equal(activeMinutes([{ t: 0 }, { t: 119999 }]).minutes, 2)
})

test('cli: the summary line prints the local date, not a utc slice', () => {
  // 00:30 on Jan 1 in Tokyo is still Dec 31 in utc
  const home = claudeDir([[Date.UTC(2025, 11, 31, 15, 30), 'happy new year']])
  const r = run(['--claude-dir', home, '--out', path.join(tmp(), 'w.html'), '--year', '2026'], { TZ: 'Asia/Tokyo' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^1 prompt, 1 minute, 1 project, data from 2026-01-01 \(1 day\)/m)
})

// ---------- 3. forks ----------
test('github orgs: a fork inside an org is not your org work, an archived repo still is', () => {
  const runGh = args => {
    const url = args[1]
    if (url === 'user/orgs') return JSON.stringify([[{ login: 'crew' }]])
    if (url === 'orgs/crew') return ''
    if (url.startsWith('orgs/crew/')) return JSON.stringify([[{ name: 'own', pushed_at: '2026-05-01', fork: false }, { name: 'forked', pushed_at: '2026-05-01', fork: true }, { name: 'shelved', pushed_at: '2026-04-01', fork: false, archived: true }]])
    if (url.startsWith('repos/crew/own/')) return '220\n'
    if (url.startsWith('repos/crew/forked/')) return '100\n'
    if (url.startsWith('repos/crew/shelved/')) return '7\n'
    throw new Error('unexpected ' + url)
  }
  const [org] = orgWork('me', 2026, runGh)
  assert.equal(org.commits, 227)
  assert.deepEqual(org.repos.map(r => r.name), ['own', 'shelved'])
})

// ---------- 4. --top ----------
test('--top: a project or org that was not pinned is not in the file, not on screen, not in the copy text', async () => {
  const s = stats({ github: github(), pinned: ['beta'] })
  const d = playerData(s)
  assert.deepEqual(d.topProjects.map(p => p.name), ['beta'])
  assert.equal(d.github.orgs[0].name, null)
  const p = player(d)
  assert.ok(!/alpha|crew/.test(p.html.slice(p.html.indexOf('const DATA'), p.html.indexOf('const ASSETS'))))
  assert.ok(!/alpha|crew/.test(words(p.all)), words(p.all))
  assert.ok(words(p.all).includes('beta'))
  const copy = await p.copy()
  assert.match(copy, /top project beta/); assert.ok(!/alpha|crew/.test(copy))
  // a pinned project is never called the main build, it may not be
  assert.ok(!p.SC.some(s => s.parts.say === 'Your main build'))
  // pinning the org by name shows it, "the" in front or not
  assert.equal(playerData(stats({ github: github({ orgs: [{ ...github().orgs[0], name: 'thecrew' }] }), pinned: ['crew'] })).github.orgs[0].name, 'thecrew')
})

test('no --top: the build scene, the closing card and the copy name the real projects', async () => {
  const p = player(playerData(stats()))
  assert.ok(words(p.all).includes('alpha'))
  assert.match(await p.copy(), /top project alpha/)
})

// ---------- 5. honest numbers ----------
test('copy: every number on screen rounds down, never up', () => {
  const notes = data => player(playerData(data)).SC.map(s => s.parts.note || '').join('\n')
  // 1,700 minutes is 3.54 workdays
  assert.match(notes(stats({ minutes: 1700 })), /That's 3 full workdays/)
  assert.match(notes(stats({ minutes: 900 })), /a full workday/)
  // 3,590 minutes is 2.49 days, 2.4 and never 2.5
  assert.match(notes(stats({ minutes: 3590 })), /That's 2\.4 days/)
  // active days are an exact union now, so the exact count shows
  assert.match(notes(stats({ activeDays: 123 })), /123 days with me this year/)
  // 99.5% of prompts is 99%, not "100% of us"
  const p = player(playerData(stats()))
  assert.ok(words(p.all).includes('600 prompts · 99% of us'), words(p.all))
  assert.ok(!words(p.all).includes('100%'))
})

test('copy: agents and lines say what the data proves', () => {
  const p = player(playerData(stats({ github: github() })))
  const all = p.SC.map(s => [s.parts.say, s.parts.note].join(' ')).join('\n')
  assert.ok(!/all working in parallel/i.test(all))
  assert.match(all, /Your repos grew by/)
  assert.match(all, /added lines, by GitHub's count/)
  assert.ok(!/of code/i.test(all))
  // 95,000 lines is 10 novels of 9,000, rounded down
  assert.equal(p.SC.find(s => s.parts.unit === 'novels').parts.big, 10)
})

test('first commit: a private repo shows the date and no name, a public one shows its name', () => {
  const note = fc => player(playerData(stats({ github: github({ firstClaudeCommit: fc }) }))).SC.find(s => s.parts.say === 'Our first commit together').parts
  assert.equal(note({ label: 'Feb 8', repo: null, via: 'claude' }).note, 'Then we never stopped.')
  assert.equal(note({ label: 'Feb 8', repo: null, via: 'cursor' }).note, 'Back in Cursor. Then we never stopped.')
  assert.equal(note({ label: 'Feb 8', repo: 'open-thing', via: 'claude' }).note, 'open-thing. Then we never stopped.')
  assert.equal(note({ label: 'Feb 8', repo: null, via: 'claude' }).big, 'Feb 8')
})

// ---------- 6. opening the file ----------
test('open: no shell on any platform, a path with & % and spaces goes through whole', () => {
  const file = 'C:\\Users\\me\\R&D files\\100%PATH% x\\claude-wrapped-2026.html'
  const calls = []
  for (const pf of ['win32', 'darwin', 'linux']) openFile(file, pf, (cmd, args) => calls.push([cmd, args]))
  assert.deepEqual(calls, [['explorer.exe', [file]], ['open', [file]], ['xdg-open', [file]]])
  assert.ok(!fs.readFileSync(CLI, 'utf8').includes("'cmd'"))
})

// ---------- 7. long names fit ----------
test('layout: a 60 character name with no spaces stays inside the 1080 px frame everywhere it is drawn', () => {
  const long = 'my-very-long-client-project-name-without-any-spaces-at-all-x'
  const longOrg = 'averyveryverylongorganisationnamethatneverends'
  for (const [data, shows] of [
    [stats({ topProjects: [{ name: long, prompts: 600, share: 0.6 }, { name: long + '2', prompts: 300, share: 0.3 }] }), 'my-very-long'],
    [stats({ github: github({ orgs: [{ name: longOrg, commits: 400, repos: [{ name: 'r', commits: 400 }] }], firstClaudeCommit: { label: 'Feb 8', repo: long, via: 'cursor' } }), topProjects: [{ name: long, prompts: 900, share: 1 }] }), 'averyvery'],
    [stats({ pinned: [long, longOrg, 'x'.repeat(80)], topProjects: [{ name: long, prompts: 900, share: 1 }] }), 'xxxxxxxx'],
    [stats({ minutes: 123456789, prompts: 9999, topTools: [{ name: 'a_really_long_mcp_tool_name_that_goes_on_and_on', count: 5 }] }), 'a_really_long'],
  ]) {
    const p = player(playerData(data))
    assert.deepEqual(offFrame(p.all).map(d => d.s), [])
    // the long name still shows, cut with an ellipsis where it has to be
    assert.ok(p.all.some(d => d.s.includes(shows)), shows)
    // a number is never cut, only made smaller
    for (const d of p.all) if (/^[\d,]+…$/.test(d.s)) assert.fail(`a number was cut: ${d.s}`)
    assert.ok(p.end.some(d => d.s === fmtUS(data.minutes)), 'the closing card shows the whole minutes')
  }
})

// ---------- 8. it plays through clean ----------
test('player: no NaN, undefined or Infinity in anything drawn, from an empty-ish year to a full one', () => {
  for (const data of [
    stats(),
    stats({ github: github(), name: 'Sam' }),
    stats({ topProjects: [{ name: '~ home', prompts: 900, share: 1 }], topTools: [], topSkills: [], mouth: { swears: 0, typos: {} }, agentsSpawned: 0, streak: 1 }),
    [stats({ github: github(), pinned: ['alpha'] }), { private: true }],
  ].map(x => (Array.isArray(x) ? x : [x]))) {
    const p = player(playerData(...data))
    assert.ok(p.end.length > 5, 'the end card draws')
    for (const d of p.all) assert.ok(!/NaN|undefined|Infinity|null/.test(d.s), d.s)
  }
})

test('cli: html from a fixture holds no prompt text, path or login, and opens nothing with --no-open', () => {
  const dir = claudeDir([[Date.UTC(2026, 2, 1, 10), 'secretprompttext here', '/home/me/code/alpha'], [Date.UTC(2026, 2, 1, 10, 2), 'more secretprompttext', '/home/me/code/alpha']])
  const out = path.join(tmp(), 'R&D x', 'w.html')
  const r = run(['--claude-dir', dir, '--out', out, '--year', '2026'])
  assert.equal(r.status, 0, r.stderr)
  const html = fs.readFileSync(out, 'utf8')
  assert.ok(!html.includes('secretprompttext'))
  assert.ok(!html.includes('/home/me'))
  assert.ok(html.includes('"alpha"'))
})

test('github: a repo without a private flag is treated as private, its name never shows', async () => {
  const { firstClaudeCommit } = await import('../lib/github.mjs')
  const hit = JSON.stringify([{ repository: { name: 'unknown-vis' }, commit: { committer: { date: '2026-03-15T12:00:00Z' } } }])
  assert.equal(firstClaudeCommit('me', 2026, () => hit).repo, null)
  assert.equal(firstClaudeCommit('me', 2026, () => hit).label, 'Mar 15')
})

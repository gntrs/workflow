#!/usr/bin/env node
// claude wrapped. reads your own claude code logs, writes one html story you can play, record and post.
// every number comes from logs on your machines or your own github. nothing is typed in by hand.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { collect, collectClaudeAi, merge } from './lib/collect.mjs'
import { githubYear } from './lib/github.mjs'
import { applyTotals } from './lib/totals.mjs'
import { computeStats, dayKey, TYPOS } from './lib/stats.mjs'
import { aggregate } from './aggregate.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const HELP = `claude wrapped

  node wrapped.mjs                      your story for this year, opens in the browser
  node wrapped.mjs --name yourname      put your name in the group chat line
  node wrapped.mjs --year 2026          pick the year
  node wrapped.mjs --private            folder, repo and org names become "project A", "your org"
  node wrapped.mjs --export other.json  save this machine's records (prompt text included), to merge on your main one
  node wrapped.mjs --merge other.json   add another machine's records (repeatable)
  node wrapped.mjs --totals x.json      add another machine's counts from aggregate.mjs, no prompt text (repeatable)
  node wrapped.mjs --claude-dir <dir>   read logs from somewhere other than ~/.claude
  node wrapped.mjs --device <dir>       add another machine's .claude folder (repeatable)
  node wrapped.mjs --claude-ai <zip>    add your claude.ai export: phone, web, desktop chats (repeatable)
  node wrapped.mjs --github             add your github year (needs the gh cli, logged in)
  node wrapped.mjs --top "a,b,c"        the only project or org names the video shows, the rest show as stars
  node wrapped.mjs --out <file>         where the html goes (default ./claude-wrapped-<year>.html)
  node wrapped.mjs --no-open            do not open the browser
`

export function parseArgs(argv) {
  const a = { year: new Date().getFullYear(), name: '', private: false, merge: [], devices: [], claudeAi: [], github: false, open: true, claudeDir: path.join(os.homedir(), '.claude'), totals: [], out: '' }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = () => { const x = argv[++i]; if (x == null || x.startsWith('--')) throw new Error(`${k} needs a value`); return x }
    if (k === '--help' || k === '-h') a.help = true
    else if (k === '--year') { a.year = Number(v()); if (!Number.isInteger(a.year) || a.year < 2023 || a.year > 2100) throw new Error('--year must be a year like 2026') }
    else if (k === '--name') a.name = v().slice(0, 24)
    else if (k === '--private') a.private = true
    else if (k === '--export') a.export = v()
    else if (k === '--merge') a.merge.push(v())
    else if (k === '--totals') a.totals.push(v())
    else if (k === '--claude-dir') a.claudeDir = v()
    else if (k === '--device') a.devices.push(v())
    else if (k === '--claude-ai') a.claudeAi.push(v())
    else if (k === '--github') a.github = true
    else if (k === '--out') a.out = v()
    else if (k === '--no-open') a.open = false
    else if (k === '--top') { a.top = v().split(',').map(s => s.trim()).filter(Boolean).slice(0, 5); if (!a.top.length) throw new Error('--top needs names, like "a,b,c"') }
    else throw new Error(`unknown option ${k}, try --help`)
  }
  return a
}

export function render(stats, template, audio = '', assets = {}) {
  // </script> inside a prompt must not close the data block
  const json = JSON.stringify(stats).replace(/</g, '\\u003c')
  return template
    .replace('<script src="audio.js"></script>', () => (audio ? `<script>${audio.replace(/<\/script/gi, '<\\/script')}</script>` : ''))
    .replace('/*__WRAPPED_DATA__*/null', () => json)
    .replace('/*__ASSETS__*/{}', () => JSON.stringify(assets))
}

// the chef poses and the memes, inlined so the html works offline
export function loadAssets(dir) {
  const out = {}
  let files = []
  try { files = fs.readdirSync(dir) } catch { return out }
  for (const f of files) {
    const ext = path.extname(f).slice(1).toLowerCase()
    if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) continue
    out[path.basename(f, path.extname(f))] = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${fs.readFileSync(path.join(dir, f)).toString('base64')}`
  }
  return out
}

// the player gets exactly the fields template.html reads and nothing more: no login, no repo names, no prompt text,
// no words, no paths. a field the template starts reading has to be added here, on purpose.
// --private is one pass on top: folder names become "project A", the org "your org", pinned names stars
const num = n => (Number.isFinite(n) ? n : 0)
const bare = n => String(n).replace(/^the(?=[a-z])/i, '').toLowerCase()
export function playerData(s, { private: priv = false } = {}) {
  // --top: a name that was not pinned never reaches the file. an empty pin list still hides every name
  const pinned = Array.isArray(s.pinned) ? s.pinned.map(String) : null
  const shown = n => !pinned || pinned.some(p => p.toLowerCase() === String(n).toLowerCase() || bare(p) === bare(n))
  const gh = s.github, org = gh?.orgs?.[0], fc = gh?.firstClaudeCommit
  const orgRepos = new Set((org?.repos || []).map(r => r.name))
  const projects = (s.topProjects || []).filter(p => shown(p.name)).map((p, i) => ({
    name: priv && p.name !== '~ home' ? `project ${'ABCDE'[i]}` : String(p.name), prompts: num(p.prompts), share: num(p.share), inOrg: orgRepos.has(p.name),
  }))
  return {
    year: s.year, name: s.name || '',
    prompts: num(s.prompts), minutes: num(s.minutes),
    streak: num(s.streak), activeDays: num(s.activeDays), busiestDay: { label: String(s.busiestDay?.label || ''), prompts: num(s.busiestDay?.prompts) },
    hours: (s.hours || []).map(num), months: (s.months || []).map(num),
    // how many names the closing card can hold: real projects (not the home folder) and the org, five at most
    projectSlots: Math.min(5, Object.keys(s._projects || {}).concat((s.topProjects || []).map(p => p.name)).filter((n, i, a) => n !== '~ home' && a.indexOf(n) === i).length + (org && org.commits >= 100 ? 1 : 0)),
    topProjects: projects,
    topTools: (s.topTools || []).map(t => ({ name: String(t.name), count: num(t.count) })),
    // only the cook count is read, so other skill names stay out
    topSkills: (s.topSkills || []).filter(k => k.name === 'cook').map(k => ({ name: 'cook', count: num(k.count) })),
    mouth: { swears: num(s.mouth?.swears), typos: Object.fromEntries(Object.entries(s.mouth?.typos || {}).filter(([w]) => TYPOS.includes(w)).map(([w, n]) => [w, num(n)])) },
    agentsSpawned: num(s.agentsSpawned),
    status: { name: String(s.status?.name || '') },
    // model names, never their ids. a share stays 0..1
    topModels: (s.topModels || []).filter(m => m?.name).slice(0, 3).map(m => ({ name: String(m.name), share: Math.min(1, Math.max(0, num(m.share))) })),
    // whole dollars, rounded down. the list of models without a price stays here
    price: num(s.price?.usd) >= 1 ? { usd: Math.floor(num(s.price.usd)), perDay: Math.floor(num(s.price.perDay)), date: String(s.price.date || '') } : null,
    type: /^[BR][CS][ND][QL]$/.test(s.type?.letters || '') && s.type.name ? { letters: s.type.letters, name: String(s.type.name), line: String(s.type.line || '') } : null,
    receipts: (s.receipts || []).filter(r => r?.label && num(r.count) >= 3).slice(0, 6).map(r => ({ count: num(r.count), label: String(r.label), line: String(r.line || '') })),
    clock: s.clock?.label && Array.isArray(s.clock.peak) && s.clock.peak.length === 2 ? { label: String(s.clock.label), peak: s.clock.peak.slice(0, 2).map(h => Math.min(23, Math.max(0, Math.floor(num(h))))), nightPct: Math.min(100, Math.max(0, Math.floor(num(s.clock.nightPct)))) } : null,
    pinned: pinned && (priv ? pinned.map(() => '★★★★★') : pinned),
    github: gh ? {
      total: num(gh.total), commits: num(gh.commits), privateCount: num(gh.privateCount), reposCreated: num(gh.reposCreated), linesAdded: num(gh.linesAdded),
      firstClaudeCommit: fc ? { label: String(fc.label), via: fc.via === 'cursor' ? 'cursor' : 'claude', repo: fc.repo && !priv ? String(fc.repo) : null } : null,
      orgs: org ? [{ name: shown(org.name) ? (priv ? 'your org' : String(org.name)) : null, commits: num(org.commits), repoCount: (org.repos || []).length }] : [],
    } : null,
  }
}

// --top names that are not a real project or your org would put a made up name on the card, so they are dropped
export function resolvePinned(top, stats) {
  const real = [...new Set([...Object.keys(stats._projects || {}), ...(stats.topProjects || []).map(p => p.name)])]
  const org = stats.github?.orgs?.[0]?.name
  const kept = [], unknown = []
  for (const n of top) {
    const hit = real.find(p => p.toLowerCase() === n.toLowerCase()) || (org && bare(org) === bare(n) ? org : null)
    if (hit && !kept.includes(hit)) kept.push(hit); else if (!hit) unknown.push(n)
  }
  return { kept, unknown }
}

// a totals file read and checked, for this year, each machine once
const near = (a, b) => a != null && b != null && Math.abs(a - b) <= 60000
export function loadTotals(files, year) {
  return files.map(f => readTotals(f)).map((t, i, all) => {
    const f = files[i]
    if (year != null && t.year !== year) throw new Error(`${f}: counts ${t.year}, this run is ${year}. run \`node aggregate.mjs ${year}\` on that machine`)
    const twin = all.findIndex((x, j) => j < i && x.host === t.host && (near(x.first?.t, t.first?.t) || (!x.first && !t.first)))
    if (twin >= 0) throw new Error(`${f}: a second totals file from ${t.host}, each machine counts once`)
    return { ...t, file: f, name: path.basename(f).replace(/(\.totals)?\.json$/, '') }
  })
}

// no shell on any platform: cmd /c start would cut a path at & and expand %VAR%. explorer takes the path as is
export function openFile(file, platform = process.platform, exec = execFile) {
  const [cmd, args] = platform === 'win32' ? ['explorer.exe', [file]] : platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]]
  exec(cmd, args, () => {})
}

// --export writes this, --merge reads it. a totals file is a different thing and gets told so
export function readExport(file) {
  let r
  try {
    const buf = fs.readFileSync(file)
    const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8')
    r = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (e) { throw new Error(`${file}: not readable json (${e.message})`) }
  if (r?.kind === 'totals') throw new Error(`${file}: this is a totals file from aggregate.mjs, pass it with --totals, not --merge`)
  const keys = ['slash', 'events', 'tools', 'models', 'interrupts']
  if (!r || typeof r !== 'object' || !Array.isArray(r.prompts) || !keys.every(k => r[k] == null || Array.isArray(r[k]))) throw new Error(`${file}: not a file made by --export`)
  return { ...r, ...Object.fromEntries(keys.map(k => [k, r[k] || []])), file }
}

// the first prompt of the year in a set of records, with the same code aggregate.mjs uses for a totals file
export function firstOf(records, year) {
  try { return aggregate(records, { year, host: '' }).first?.t ?? null } catch { return null }
}

// each machine counts once across --merge, --device and --totals. records dedupe on their own, counts cannot,
// so every source is fingerprinted by its first prompt of the year: two within a minute are one machine.
// a totals file whose first prompt is this machine's is this machine (under any hostname) and adds nothing.
// a hostname alone proves nothing: many machines are called MacBook-Pro.local or ubuntu
export function checkMachines({ exports = [], devices = [], totals = [], localFirst = null, localHost = os.hostname() }) {
  const notes = []
  for (const t of totals) {
    t.local = near(t.first?.t, localFirst)
    if (!t.local && t.host === localHost) notes.push(`${t.file || t.name}: made on a machine also called ${t.host}, but its first prompt is not this machine's, so it counts as another machine`)
  }
  const sources = [
    ...exports.map(e => ({ what: `--merge ${e.file}`, first: e.first, counts: false })),
    ...devices.map(d => ({ what: `--device ${d.dir}`, first: d.first, counts: false })),
    ...totals.filter(t => !t.local).map(t => ({ what: `--totals ${t.file || t.name}`, first: t.first?.t ?? null, counts: true })),
  ]
  // records from the same machine twice dedupe, so only a pair with a totals file in it is refused
  for (let i = 0; i < sources.length; i++) for (let j = i + 1; j < sources.length; j++) {
    const [x, y] = [sources[i], sources[j]]
    if ((x.counts || y.counts) && near(x.first, y.first)) throw new Error(`${x.what} and ${y.what} are the same machine. each machine counts once, pass only one of them`)
  }
  return notes
}

// a totals file is what aggregate.mjs printed, nothing more. only its fields are kept, each with the right type,
// and the totals must add up (days to prompts, hours to prompts). anything else, a streak or tokens typed in, never reaches the video
const count = n => Number.isInteger(n) && n >= 0
const countMap = (o, key = () => true) => o && typeof o === 'object' && !Array.isArray(o) && Object.entries(o).every(([k, n]) => key(k) && count(n))
const sum = o => Object.values(o).reduce((a, n) => a + n, 0)
export function readTotals(file) {
  let t
  // windows powershell 5.1 writes `>` redirects as utf-16 with a bom, so read whichever it is
  try {
    const buf = fs.readFileSync(file)
    const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8')
    t = JSON.parse(text.replace(/^﻿/, ''))
  } catch (e) { throw new Error(`${file}: not readable json (${e.message})`) }
  const bad = why => new Error(`${file}: not an aggregate.mjs totals file (${why})`)
  if (t?.kind !== 'totals') throw bad('kind')
  // version 1 summed minutes per session, so two sessions side by side counted twice
  // version 2 is still good, it only lacks the v3 counts (tokens, tools, commits, prompt lengths)
  if (t.v !== 2 && t.v !== 3) throw new Error(`${file}: made by an older aggregate.mjs, run it again`)
  for (const k of ['year', 'prompts', 'slash', 'words', 'sessions', 'minutes', 'swears', 'please', 'thanks']) if (!count(t[k])) throw bad(k)
  let v3 = {}
  if (t.v === 3) {
    for (const k of ['edit', 'read', 'agents', 'commits', 'interrupts', 'wrong', 'workSessions']) if (!count(t[k])) throw bad(k)
    if (!countMap(t.workDays, k => /^\d{4}-\d\d-\d\d$/.test(k) && k.startsWith(String(t.year)))) throw bad('workDays')
    if (t.wrong > t.prompts) throw bad('wrong')
    // words per prompt, capped at 200 like WORDS_CAP in lib/stats.mjs, one entry per prompt
    if (!countMap(t.wordsHist, k => /^\d{1,3}$/.test(k) && Number(k) <= 200) || sum(t.wordsHist) !== t.prompts) throw bad('wordsHist')
    // a model id, with |fast and |long when they changed the price, and the five token types as counts. nothing else is kept
    const types = ['input', 'write5m', 'write1h', 'read', 'output']
    if (!t.tokens || typeof t.tokens !== 'object' || Array.isArray(t.tokens)) throw bad('tokens')
    const tokens = {}
    for (const [k, x] of Object.entries(t.tokens)) {
      if (!/^[a-z0-9][\w.:@[\]-]{0,99}(\|fast)?(\|long)?$/i.test(k) || !x || typeof x !== 'object' || !types.every(y => count(x[y]))) throw bad('tokens')
      tokens[k] = Object.fromEntries(types.map(y => [y, x[y]]))
    }
    v3 = { tokens, edit: t.edit, read: t.read, agents: t.agents, commits: t.commits, interrupts: t.interrupts, wrong: t.wrong, wordsHist: t.wordsHist, workDays: t.workDays, workSessions: t.workSessions }
  }
  if (typeof t.host !== 'string' || !t.host) throw bad('host')
  if (!countMap(t.days, k => /^\d{4}-\d\d-\d\d$/.test(k) && k.startsWith(String(t.year)))) throw bad('days')
  if (!Array.isArray(t.hours) || t.hours.length !== 24 || !t.hours.every(count)) throw bad('hours')
  if (!countMap(t.projects) || !countMap(t.typos, k => TYPOS.includes(k))) throw bad('projects or typos')
  if (sum(t.days) !== t.prompts || t.hours.reduce((a, n) => a + n, 0) !== t.prompts || sum(t.projects) !== t.prompts) throw bad('totals do not add up')
  if (t.sessions > t.prompts || t.minutes > t.prompts * 60 * 24) throw bad('sessions or minutes')
  const first = t.first && Number.isFinite(t.first.t) && new Date(t.first.t).getFullYear() === t.year ? { t: t.first.t, project: String(t.first.project || '') } : null
  return { kind: 'totals', v: t.v, host: t.host, year: t.year, prompts: t.prompts, slash: t.slash, words: t.words, days: t.days, hours: t.hours, projects: t.projects, sessions: t.sessions, minutes: t.minutes, swears: t.swears, please: t.please, thanks: t.thanks, typos: t.typos, first, ...v3 }
}

// your org's own avatar, fetched at build time and inlined, never shipped in the repo
async function orgLogo(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return null
    const type = r.headers.get('content-type') || ''
    if (!/^image\/(png|jpeg|webp|gif)/.test(type)) return null
    return `data:${type.split(';')[0]};base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`
  } catch { return null }
}

async function main() {
  let args
  try { args = parseArgs(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exit(2) }
  let totals
  try { totals = loadTotals(args.totals, args.year) } catch (e) { console.error(e.message); process.exit(2) }
  if (args.help) { console.log(HELP); return }

  if (!fs.existsSync(args.claudeDir)) console.warn(`no claude folder at ${args.claudeDir}, only merged files will count`)
  const local = collect(args.claudeDir)
  if (args.export) {
    // the host goes in, so the main machine can refuse this one arriving twice
    fs.writeFileSync(args.export, JSON.stringify({ kind: 'export', v: 1, host: os.hostname(), ...local }))
    console.log(`saved ${local.prompts.length} prompts to ${args.export}. it holds your prompt text, keep it private.`)
  }
  // no machine arrives twice, and a totals file made on this one is marked local
  let extra, devices
  try {
    extra = args.merge.map(readExport)
    devices = args.devices.map(dir => ({ dir, records: collect(dir) }))
    const notes = checkMachines({
      exports: extra.map(e => ({ file: e.file, first: firstOf(e, args.year) })),
      devices: devices.map(d => ({ dir: d.dir, first: firstOf(d.records, args.year) })),
      totals, localFirst: firstOf(local, args.year),
    })
    for (const n of notes) console.log(n)
  } catch (e) { console.error(e.message); process.exit(2) }
  for (const [i, d] of devices.entries()) console.log(`device ${i + 1}: ${d.records.prompts.length} prompts`)
  const chats = args.claudeAi.map(f => { const r = collectClaudeAi(f); console.log(`${f}: ${r.prompts.length} claude.ai messages`); return r })
  const records = merge([local, ...extra, ...devices.map(d => d.records), ...chats])
  const stats = computeStats(records, { year: args.year, name: args.name })
  if (!stats.empty) {
    applyTotals(stats, totals)
    for (const t of totals) console.log(`${t.name}: ${t.prompts} prompts on ${Object.keys(t.days).length} days${t.local ? ', this machine, already counted' : ''}`)
  }
  if (args.github) {
    const gh = githubYear(args.year)
    if (gh) { stats.github = gh; if (gh.rateLimited) console.warn("github: hit the api rate limit, some counts may be low. run it again in an hour"); console.log(`github: ${gh.total} contributions on ${gh.activeDays} days`) } else console.warn('github: gh cli not available or not logged in, skipped')
  }

  if (stats.empty) {
    console.error(`no claude code prompts found for ${args.year}. read ${local.sources.transcripts} transcript files and ${args.claudeDir}/history.jsonl.`)
    process.exit(1)
  }
  if (args.top) {
    const { kept, unknown } = resolvePinned(args.top, stats)
    if (unknown.length) console.warn(`--top: ${unknown.join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not one of your projects or your org this year, left off the card`)
    stats.pinned = kept
  }
  const assets = loadAssets(path.join(here, 'assets'))
  const avatar = stats.github?.orgs?.[0]?.avatar
  if (avatar) { const logo = await orgLogo(avatar); if (logo) assets['org-logo'] = logo }

  const template = fs.readFileSync(path.join(here, 'template.html'), 'utf8')
  args.out ||= path.resolve(`claude-wrapped-${args.year}.html`)
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
  const audioFile = path.join(here, 'audio.js')
  const audio = fs.existsSync(audioFile) ? fs.readFileSync(audioFile, 'utf8') : ''
  if (!audio) console.warn('audio.js missing, the video will be silent')
  fs.writeFileSync(args.out, render(playerData(stats, { private: args.private }), template, audio, assets))

  // local dates, like every day count: a utc slice says Dec 31 for a Jan 1 morning east of greenwich
  const since = dayKey(Date.parse(stats.since))
  const days = Math.round((Date.parse(stats.until) - Date.parse(stats.since)) / 86400000) + 1
  const n = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`
  console.log(`${n(stats.prompts, 'prompt')}, ${n(stats.minutes, 'minute')}, ${n(stats.projectsCount, 'project')}, data from ${since} (${n(days, 'day')})`)
  console.log(`wrote ${path.resolve(args.out)}`)
  if (Date.parse(stats.since) > new Date(args.year, 1, 1).getTime()) {
    console.log(`heads up: the logs on this machine start ${since}. older sessions live on another machine, or claude code already cleaned them up.`)
  }
  if (args.open) openFile(path.resolve(args.out))
}

// run directly, through an npx .cmd shim on windows or a symlinked bin on mac and linux: compare real paths
export function isMain(argv1, url = import.meta.url) {
  if (!argv1) return false
  const real = p => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
  return real(argv1) === real(fileURLToPath(url))
}

if (isMain(process.argv[1])) main().catch(e => { console.error(e.message); process.exit(1) })

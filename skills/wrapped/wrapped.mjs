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
import { computeStats, TYPOS } from './lib/stats.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

const HELP = `claude wrapped

  node wrapped.mjs                      your story for this year, opens in the browser
  node wrapped.mjs --name yourname      put your name in the group chat line
  node wrapped.mjs --year 2026          pick the year
  node wrapped.mjs --private            hide your first prompt and your top words
  node wrapped.mjs --export other.json  save this machine's records (prompt text included), to merge on your main one
  node wrapped.mjs --merge other.json   add another machine's records (repeatable)
  node wrapped.mjs --totals x.json      add another machine's counts from aggregate.mjs, no prompt text (repeatable)
  node wrapped.mjs --claude-dir <dir>   read logs from somewhere other than ~/.claude
  node wrapped.mjs --device <dir>       add another machine's .claude folder (repeatable)
  node wrapped.mjs --claude-ai <zip>    add your claude.ai export: phone, web, desktop chats (repeatable)
  node wrapped.mjs --github             add your github year (needs the gh cli, logged in)
  node wrapped.mjs --top "a,b,c"        the projects the closing card names, the rest of five show as stars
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

// --private: no prompt text, no words, no folder names. client folders stay out of group chats.
export function anonymize(stats) {
  const alias = new Map(stats.topProjects.map((p, i) => [p.name, p.name === '~ home' ? p.name : `project ${'ABCDE'[i]}`]))
  for (const p of stats.topProjects) p.name = alias.get(p.name)
  stats.firstPrompt.text = ''
  stats.firstPrompt.project = alias.get(stats.firstPrompt.project) || 'a project'
  stats.mouth.topWords = []
  // the status line and the book title can quote a folder name too, swap every one of them
  const swap = s => [...alias].reduce((t, [from, to]) => t.split(from).join(to), s)
  stats.status.line = swap(stats.status.line)
  stats.book = swap(stats.book)
  // github: the org, its logo, repo names and the first commit's repo stay out too
  const gh = stats.github
  if (gh) {
    gh.orgs = (gh.orgs || []).map((o, i) => ({ ...o, name: i ? 'another org' : 'your org', avatar: null, repos: o.repos.map((r, j) => ({ ...r, name: `repo ${j + 1}` })) }))
    gh.topRepos = []
    if (gh.firstClaudeCommit) gh.firstClaudeCommit.repo = 'a project'
  }
  if (stats.pinned) stats.pinned = stats.pinned.map(() => '★★★★★')
  return stats
}

// every other machine once: the same host twice would count its year twice
export function loadTotals(files) {
  const seen = new Set()
  return files.map(f => {
    const t = readTotals(f)
    if (seen.has(t.host)) throw new Error(`${f}: a second totals file from ${t.host}, each machine counts once`)
    seen.add(t.host)
    return { ...t, name: path.basename(f).replace(/(\.totals)?\.json$/, ''), local: t.host === os.hostname() }
  })
}

function openFile(file) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]]
  execFile(cmd[0], cmd[1], () => {})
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
  for (const k of ['year', 'prompts', 'slash', 'words', 'sessions', 'minutes', 'swears', 'please', 'thanks']) if (!count(t[k])) throw bad(k)
  if (typeof t.host !== 'string' || !t.host) throw bad('host')
  if (!countMap(t.days, k => /^\d{4}-\d\d-\d\d$/.test(k) && k.startsWith(String(t.year)))) throw bad('days')
  if (!Array.isArray(t.hours) || t.hours.length !== 24 || !t.hours.every(count)) throw bad('hours')
  if (!countMap(t.projects) || !countMap(t.typos, k => TYPOS.includes(k))) throw bad('projects or typos')
  if (sum(t.days) !== t.prompts || t.hours.reduce((a, n) => a + n, 0) !== t.prompts || sum(t.projects) !== t.prompts) throw bad('totals do not add up')
  if (t.sessions > t.prompts || t.minutes > t.prompts * 60 * 24) throw bad('sessions or minutes')
  const first = t.first && Number.isFinite(t.first.t) && new Date(t.first.t).getFullYear() === t.year ? { t: t.first.t, project: String(t.first.project || '') } : null
  return { kind: 'totals', v: t.v, host: t.host, year: t.year, prompts: t.prompts, slash: t.slash, words: t.words, days: t.days, hours: t.hours, projects: t.projects, sessions: t.sessions, minutes: t.minutes, swears: t.swears, please: t.please, thanks: t.thanks, typos: t.typos, first }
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
  try { totals = loadTotals(args.totals) } catch (e) { console.error(e.message); process.exit(2) }
  if (args.help) { console.log(HELP); return }

  if (!fs.existsSync(args.claudeDir)) console.warn(`no claude folder at ${args.claudeDir}, only merged files will count`)
  const local = collect(args.claudeDir)
  if (args.export) {
    fs.writeFileSync(args.export, JSON.stringify(local))
    console.log(`saved ${local.prompts.length} prompts to ${args.export}. it holds your prompt text, keep it private.`)
  }
  const extra = args.merge.map(f => JSON.parse(fs.readFileSync(f, 'utf8')))
  // totals were read up front: a file made on this machine is marked local, so nothing counts twice
  const devices = args.devices.map(d => collect(d))
  for (const [i, r] of devices.entries()) console.log(`device ${i + 1}: ${r.prompts.length} prompts`)
  const chats = args.claudeAi.map(f => { const r = collectClaudeAi(f); console.log(`${f}: ${r.prompts.length} claude.ai messages`); return r })
  const records = merge([local, ...extra, ...devices, ...chats])
  const stats = computeStats(records, { year: args.year, name: args.name })
  if (!stats.empty) {
    applyTotals(stats, totals.filter(t => t.year === args.year || t.year == null))
    for (const t of totals) console.log(`${t.name}${t.local ? ' (this machine)' : ''}: ${t.prompts} prompts${t.days ? ` on ${Object.keys(t.days).length} days` : ', no per day counts'}`)
  }
  delete stats._days
  if (args.github) {
    const gh = githubYear(args.year)
    if (gh) { stats.github = gh; if (gh.rateLimited) console.warn("github: hit the api rate limit, some counts may be low. run it again in an hour"); console.log(`github: ${gh.total} contributions on ${gh.activeDays} days`) } else console.warn('github: gh cli not available or not logged in, skipped')
  }

  if (stats.empty) {
    console.error(`no claude code prompts found for ${args.year}. read ${local.sources.transcripts} transcript files and ${args.claudeDir}/history.jsonl.`)
    process.exit(1)
  }
  if (args.top) stats.pinned = args.top
  if (args.private) anonymize(stats)
  // the player never shows prompt text or your top words, so they never go into a file you might send
  stats.firstPrompt.text = ''
  stats.mouth.topWords = []
  const assets = loadAssets(path.join(here, 'assets'))
  const avatar = stats.github?.orgs?.[0]?.avatar
  if (avatar) { const logo = await orgLogo(avatar); if (logo) assets['org-logo'] = logo }

  const template = fs.readFileSync(path.join(here, 'template.html'), 'utf8')
  args.out ||= path.resolve(`claude-wrapped-${args.year}.html`)
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
  const audioFile = path.join(here, 'audio.js')
  const audio = fs.existsSync(audioFile) ? fs.readFileSync(audioFile, 'utf8') : ''
  if (!audio) console.warn('audio.js missing, the video will be silent')
  fs.writeFileSync(args.out, render(stats, template, audio, assets))

  const days = Math.round((Date.parse(stats.until) - Date.parse(stats.since)) / 86400000) + 1
  console.log(`${stats.prompts} prompts, ${stats.minutes} minutes, ${stats.projectsCount} project${stats.projectsCount === 1 ? '' : 's'}, data from ${stats.since.slice(0, 10)} (${days} days)`)
  console.log(`wrote ${path.resolve(args.out)}`)
  if (Date.parse(stats.since) > new Date(args.year, 1, 1).getTime()) {
    console.log(`heads up: the logs on this machine start ${stats.since.slice(0, 10)}. older sessions live on another machine, or claude code already cleaned them up.`)
  }
  if (args.open) openFile(path.resolve(args.out))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exit(1) })

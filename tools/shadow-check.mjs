#!/usr/bin/env node
// the shadow check. when claude code ships a built-in command with the same name as one of your skills, the
// built-in wins and your skill stops loading. claude code says so once, in a transcript, and nowhere else.
// this reads your skills' names and the newest transcripts, and says which skill a built-in hides.
//
//   node ~/.claude/tools/shadow-check.mjs [--skills <dir>] [--projects <dir>] [--transcripts 5] [--json | --quiet]
//     clean: prints nothing, exit 0. shadowed: one line per skill, exit 1. bad usage: one stderr line, exit 2.
//   node ~/.claude/tools/shadow-check.mjs --hook
//     for a SessionStart hook: prints the warning as hook json (shown to the user and the session), always exit 0.
//   node tools/shadow-check.mjs --self-test
//
// wire it as a SessionStart hook in ~/.claude/settings.json:
//   { "hooks": { "SessionStart": [ { "hooks": [
//     { "type": "command", "command": "node ~/.claude/tools/shadow-check.mjs --hook", "timeout": 10 } ] } ] } }
//
// two signs count: claude code's own "a custom /<name> isn't loaded, because claude code
// has a built-in command of that name" (only the line claude code wrote, not a quote of it), and the skill list
// where your skill shows up only as a built-in's alias, "- <builtin> (<name>):", with no "- <name>:" line of its own.
// only interactive sessions count ("entrypoint":"cli"): a headless `claude -p` session (sdk-cli) has no built-in
// commands to hide a skill, so it lists the skill as loaded. the window of transcripts is filled with cli ones only.
// the highest claude code version among them decides, since one machine can run two at once.
// it prints skill names, session file names and dates, never transcript text.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const USAGE = 'usage: node shadow-check.mjs [--skills <dir>] [--projects <dir>] [--transcripts <n>] [--json | --quiet | --hook]\n       node shadow-check.mjs --self-test\nbad usage (an unknown argument, a missing or bad value) exits 2. under --hook it runs on defaults and says so, exit 0.'
const home = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const MESSAGE = /A custom \/([A-Za-z0-9_.:-]+) isn['’]t loaded, because Claude Code has a built-in command of that name/
const LISTING_HEADER = 'skills are available for use with the Skill tool'
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// each skill folder's name: frontmatter name, else the folder. a folder with no SKILL.md is not a skill
export function readSkills(dir) {
  const out = []
  let entries = []
  try { entries = fs.readdirSync(dir) } catch { return out }
  for (const folder of entries.sort()) {
    let text
    try { text = fs.readFileSync(path.join(dir, folder, 'SKILL.md'), 'utf8') } catch { continue }
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
    const m = fm && /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(fm[1])
    out.push({ name: m ? m[1].trim() : folder, folder })
  }
  return out
}

// the newest top level transcripts across every project, newest first. subagent transcripts are skipped
export function newestTranscripts(dir, n = Infinity) {
  const files = []
  let projects = []
  try { projects = fs.readdirSync(dir) } catch { return files }
  for (const p of projects) {
    let names = []
    try { names = fs.readdirSync(path.join(dir, p)) } catch { continue }
    for (const f of names) {
      if (!f.endsWith('.jsonl')) continue
      const file = path.join(dir, p, f)
      try { const st = fs.statSync(file); if (st.isFile()) files.push({ file, mtime: st.mtimeMs }) } catch {}
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime).slice(0, n)
}

// the skill list text on a line, if the line carries one
function listingText(d) {
  const a = d && d.attachment
  if (a && a.type === 'skill_listing' && typeof a.content === 'string') return a.content
  let found = null
  const walk = v => {
    if (found) return
    if (typeof v === 'string') { if (v.includes(LISTING_HEADER)) found = v }
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  if (d && d.type === 'user') walk(d.message)
  return found
}

// what one skill list says about a name: 'shadowed', 'loaded' or null (not in this list)
export function listingSays(text, name) {
  if (new RegExp(`^- ${esc(name)}(:|\\s*$)`, 'm').test(text)) return 'loaded'
  if (new RegExp(`^- [^\\s(]+ \\(${esc(name)}\\)(:|\\s*$)`, 'm').test(text)) return 'shadowed'
  return null
}

// claude code's own message, not a quote of it: a meta user line a tool call put there
function messageName(d) {
  if (!d || d.type !== 'user' || !d.message) return null
  if (!d.isMeta && !d.sourceToolUseID) return null
  const c = d.message.content
  const texts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.map(x => (x && typeof x.text === 'string' ? x.text : typeof x?.content === 'string' ? x.content : '')) : []
  for (const t of texts) { const m = MESSAGE.exec(t); if (m) return m[1] }
  return null
}

// one transcript to its evidence, in file order: [{ name, says, version, date }]. lines that are not json are skipped.
// null when the session is not interactive: the first entrypoint it names is not cli. no entrypoint at all reads as cli
const ENTRYPOINT = /^\{.*?"entrypoint":"([^"]*)"/
async function scan(file, names) {
  const ev = []
  let entry = null
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    if (entry === null) {
      const m = ENTRYPOINT.exec(line)
      if (m) { entry = m[1]; if (entry !== 'cli') { rl.close(); return null } }
    }
    const hasMsg = line.includes('built-in command of that name')
    const hasList = line.includes('"skill_listing"') || line.includes(LISTING_HEADER)
    if (!hasMsg && !hasList) continue
    let d
    try { d = JSON.parse(line) } catch { continue }
    const meta = { version: typeof d.version === 'string' ? d.version : null, date: typeof d.timestamp === 'string' ? d.timestamp.slice(0, 10) : null }
    if (hasMsg) { const n = messageName(d); if (n && names.has(n)) ev.push({ name: n, says: 'shadowed', ...meta }) }
    if (hasList) {
      const text = listingText(d)
      if (text) for (const n of names) { const s = listingSays(text, n); if (s) ev.push({ name: n, says: s, ...meta }) }
    }
  }
  return ev
}

// "2.1.331" to a sortable number. no version sorts lowest
export function versionKey(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v || '')
  return m ? Number(m[1]) * 1e8 + Number(m[2]) * 1e4 + Number(m[3]) : -1
}

// one machine can run two claude code versions at once (a pinned binary, an older session still open), and only
// the newer one may ship the built-in. so the verdict per skill comes from the highest version that says anything
// about it, newest transcript first on a tie. "seen in" is the lowest version that says shadowed among the transcripts
// read: the real onset can be older than the window, so it is never called the start
export async function check({ skills, projects, transcripts = 5 }) {
  const list = readSkills(skills)
  const names = new Set(list.map(s => s.name))
  const files = []
  const said = new Map() // name -> [{ says, version, date, session, order }]
  let order = 0
  for (const { file, mtime } of names.size ? newestTranscripts(projects) : []) {
    if (files.length >= transcripts) break
    const ev = await scan(file, names)
    if (!ev) continue // a headless session does not count toward the window
    files.push(file)
    const last = new Map()
    for (const e of ev) last.set(e.name, e) // within one transcript, the last word wins
    const session = path.basename(file), fallback = new Date(mtime).toISOString().slice(0, 10)
    for (const [n, e] of last) {
      if (!said.has(n)) said.set(n, [])
      said.get(n).push({ ...e, date: e.date || fallback, session, order })
    }
    order++
  }
  const out = []
  for (const sk of list) {
    const ev = said.get(sk.name)
    if (!ev) continue
    const top = [...ev].sort((a, b) => versionKey(b.version) - versionKey(a.version) || a.order - b.order)[0]
    if (top.says !== 'shadowed') continue
    const since = ev.filter(e => e.says === 'shadowed').sort((a, b) => versionKey(a.version) - versionKey(b.version) || b.order - a.order)[0]
    out.push({ skill: sk.name, folder: sk.folder, seen_version: since.version, seen_date: since.date, session: since.session })
  }
  return { shadowed: out, transcripts: files.length, skills: list.length }
}

export const line = r => `${r.skill} is shadowed by a built-in claude code command, seen in ${r.seen_version ? `${r.seen_version} (${r.seen_date})` : r.seen_date}: rename the skill`

const FLAGS = '--skills <dir>, --projects <dir>, --transcripts <n>, --json, --quiet, --hook, --help, --self-test'
const VALUE = { '--skills': 'skills', '--projects': 'projects', '--transcripts': 'transcripts' }
const BOOL = { '--json': 'json', '--quiet': 'quiet', '--hook': 'hook', '--help': 'help', '--self-test': 'selfTest' }

// argv to options and one error per thing it could not read. "--transcripts 50" as one word is unknown, not a guess
export function parseArgs(a) {
  const opts = {}, errors = []
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    if (BOOL[x]) opts[BOOL[x]] = true
    else if (VALUE[x]) {
      const v = a[i + 1]
      if (v === undefined || v.startsWith('--')) { errors.push(`${x} needs a value`); continue }
      i++
      if (x === '--transcripts') {
        if (/^\d+$/.test(v) && Number(v) > 0) opts.transcripts = Number(v)
        else errors.push(`--transcripts ${JSON.stringify(v)} is not a positive whole number`)
      } else opts[VALUE[x]] = v
    } else errors.push(`unknown argument ${JSON.stringify(x)}`)
  }
  return { opts, errors }
}

async function selfTest() {
  let pass = 0, fail = 0
  const t = (name, ok) => { if (ok) pass++; else fail++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}`) }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-test-'))
  const skill = (dir, folder, body) => { fs.mkdirSync(path.join(dir, folder), { recursive: true }); fs.writeFileSync(path.join(dir, folder, 'SKILL.md'), body) }
  const fm = n => `---\nname: ${n}\ndescription: x\n---\nbody\n`
  const listing = (lines, version = '2.1.331', ts = '2026-11-24T10:00:00Z') => JSON.stringify({ type: 'attachment', version, timestamp: ts, attachment: { type: 'skill_listing', content: lines.join('\n'), isInitial: true } })
  const shadowMsg = (n, version = '2.1.331', ts = '2026-11-24T11:12:11Z') => JSON.stringify({ type: 'user', isMeta: true, sourceToolUseID: 'toolu_x', version, timestamp: ts, message: { role: 'user', content: [{ type: 'text', text: `Tell the user this:\n\nNothing started. A custom /${n} isn't loaded, because Claude Code has a built-in command of that name. To use the custom one, rename it.` }] } })
  let tick = Date.parse('2026-11-20T00:00:00Z')
  const transcript = (dir, name, lines) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name); fs.writeFileSync(f, lines.join('\n') + '\n'); tick += 60000; fs.utimesSync(f, tick / 1000, tick / 1000); return f }
  const run = args => import('node:child_process').then(cp => cp.spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { encoding: 'utf8' }))

  // skills: ship (shadowed via the message), deploy (shadowed via the listing), cook (clean), bare (no frontmatter)
  const sk = path.join(root, 'skills')
  skill(sk, 'ship', fm('ship')); skill(sk, 'deploy', fm('deploy')); skill(sk, 'cook', fm('cook')); skill(sk, 'bare', 'just text, no frontmatter\n')
  fs.mkdirSync(path.join(sk, 'not-a-skill'))
  const names = readSkills(sk)
  t('skill names come from frontmatter', names.some(s => s.name === 'ship') && names.some(s => s.name === 'cook'))
  t('a folder with no frontmatter falls back to the folder name', names.some(s => s.name === 'bare' && s.folder === 'bare'))
  t('a folder with no SKILL.md is not a skill', !names.some(s => s.folder === 'not-a-skill'))
  t('a missing skills dir reads as no skills', readSkills(path.join(root, 'nope')).length === 0)
  t('the listing reads own line as loaded, alias only as shadowed, absent as null', listingSays('- cook: x\n- ship-local (ship): y', 'cook') === 'loaded' && listingSays('- cook: x\n- ship-local (ship): y', 'ship') === 'shadowed' && listingSays('- cook: x', 'ship') === null)
  t('a listed skill with no description still counts as its own line', listingSays('- ship\n- ship-local (ship): y', 'ship') === 'loaded')
  t('a name that only starts the same is not a match', listingSays('- shipit: x\n- ship-local (shipper): y', 'ship') === null)

  // empty projects dir
  const empty = path.join(root, 'empty')
  fs.mkdirSync(empty)
  let r = await check({ skills: sk, projects: empty })
  t('an empty projects dir is clean', r.shadowed.length === 0 && r.transcripts === 0)
  r = await check({ skills: sk, projects: path.join(root, 'missing') })
  t('a missing projects dir is clean', r.shadowed.length === 0)

  // shadowed via the message, in an older transcript; shadowed via the listing in the newest; a malformed line in both
  const pr = path.join(root, 'projects')
  transcript(path.join(pr, 'p1'), 'old.jsonl', ['{not json', listing(['- ship: mine', '- cook: c'], '2.1.330', '2026-11-23T09:00:00Z')])
  transcript(path.join(pr, 'p1'), 'mid.jsonl', ['{"type":"user", broken', shadowMsg('ship')])
  transcript(path.join(pr, 'p2'), 'new.jsonl', ['}{', listing(['- cook: c', '- ship: mine', '- deploy-local (deploy): built in'], '2.1.340', '2026-12-01T09:00:00Z'), shadowMsg('ship', '2.1.340', '2026-12-01T09:01:00Z')])
  // a subagent transcript is never read
  transcript(path.join(pr, 'p2', 'new', 'subagents'), 'agent-x.jsonl', [listing(['- ship-local (ship): x', '- cook-local (cook): x'])])
  r = await check({ skills: sk, projects: pr })
  const by = n => r.shadowed.find(s => s.skill === n)
  t('shadowed via the message is flagged', !!by('ship'))
  t('the message in a later line wins over an own line earlier in the same transcript', !!by('ship') && by('ship').seen_version === '2.1.331')
  t('"seen in" is the lowest shadowed version among the transcripts read', by('ship')?.session === 'mid.jsonl' && by('ship')?.seen_version === '2.1.331' && by('ship')?.seen_date === '2026-11-24')
  t('shadowed via the listing is flagged', by('deploy')?.seen_version === '2.1.340' && by('deploy')?.session === 'new.jsonl')
  t('a clean skill is not flagged', !by('cook') && !by('bare'))
  t('a subagent transcript is not read', !by('cook'))
  t('malformed json lines are skipped, not fatal', r.transcripts === 3)
  t('the line names the skill, the version and says rename', line(by('deploy')) === 'deploy is shadowed by a built-in claude code command, seen in 2.1.340 (2026-12-01): rename the skill')
  r = await check({ skills: sk, projects: pr, transcripts: 1 })
  t('--transcripts 1 reads only the newest', r.transcripts === 1 && r.shadowed.length === 2 && by('ship')?.session === 'new.jsonl' && by('ship')?.seen_version === '2.1.340')
  t('an onset older than the window is not claimed: the line says seen in, never since', /seen in 2\.1\.340 /.test(line(by('ship'))) && !/since/.test(line(by('ship'))))

  // a quote of the message (an assistant line, or a user line no tool put there) is not evidence
  const qp = path.join(root, 'quoted')
  transcript(path.join(qp, 'p'), 'q.jsonl', [
    JSON.stringify({ type: 'assistant', version: '2.1.331', message: { role: 'assistant', content: [{ type: 'text', text: "A custom /cook isn't loaded, because Claude Code has a built-in command of that name." }] } }),
    JSON.stringify({ type: 'user', version: '2.1.331', message: { role: 'user', content: "pasted: A custom /cook isn't loaded, because Claude Code has a built-in command of that name." } }),
  ])
  r = await check({ skills: sk, projects: qp })
  t('a quote of the message is not evidence', r.shadowed.length === 0)

  // fixed: a newer listing with the skill's own line clears an older message
  const fx = path.join(root, 'fixed')
  transcript(path.join(fx, 'p'), 'a.jsonl', [shadowMsg('ship')])
  transcript(path.join(fx, 'p'), 'b.jsonl', [listing(['- ship: mine'], '2.1.345', '2026-12-05T09:00:00Z')])
  r = await check({ skills: sk, projects: fx })
  t('a newer listing with its own line clears an older message', r.shadowed.length === 0)

  // two versions on one machine: the newest session runs the older binary, which still loads the skill
  const mx = path.join(root, 'mixed')
  transcript(path.join(mx, 'p'), 'a.jsonl', [listing(['- ship-local (ship): b'], '2.1.337', '2026-12-06T09:00:00Z')])
  transcript(path.join(mx, 'p'), 'b.jsonl', [listing(['- ship: mine'], '2.1.330', '2026-12-07T09:00:00Z')])
  r = await check({ skills: sk, projects: mx })
  t('the highest version decides, not the newest session', r.shadowed.length === 1 && r.shadowed[0].seen_version === '2.1.337')
  // a headless session (sdk-cli) on a newer version lists the skill as loaded: it has no built-ins to hide it
  const hl = path.join(root, 'headless')
  const ep = (l, e) => JSON.stringify({ ...JSON.parse(l), entrypoint: e })
  transcript(path.join(hl, 'p'), 'cli.jsonl', [ep(listing(['- ship-local (ship): b'], '2.1.337', '2026-12-06T09:00:00Z'), 'cli')])
  transcript(path.join(hl, 'p'), 'sdk.jsonl', [JSON.stringify({ type: 'user', entrypoint: 'sdk-cli' }), ep(listing(['- ship: mine'], '2.1.339', '2026-12-07T09:00:00Z'), 'sdk-cli')])
  r = await check({ skills: sk, projects: hl })
  t('a newer headless listing does not clear an older interactive one', r.shadowed.length === 1 && r.shadowed[0].skill === 'ship' && r.shadowed[0].seen_version === '2.1.337' && r.transcripts === 1)
  r = await check({ skills: sk, projects: hl, transcripts: 1 })
  t('the window fills with interactive sessions only: --transcripts 1 skips the newer headless one', r.shadowed.length === 1 && r.shadowed[0].session === 'cli.jsonl')
  t('versions compare as numbers, not text', versionKey('2.1.40') < versionKey('2.1.331') && versionKey('2.10.0') > versionKey('2.9.99') && versionKey(null) < versionKey('0.0.1'))

  // renamed: the old message names a skill that no longer exists
  const rn = path.join(root, 'renamed-skills')
  skill(rn, 'preship', fm('preship'))
  r = await check({ skills: rn, projects: pr })
  t('a renamed skill is not flagged by its old name', r.shadowed.length === 0)

  // a skill list carried in a user message's system reminder, the older shape
  const old = path.join(root, 'oldshape')
  transcript(path.join(old, 'p'), 's.jsonl', [JSON.stringify({ type: 'user', version: '2.1.300', timestamp: '2026-10-01T00:00:00Z', message: { role: 'user', content: [{ type: 'text', text: `<system-reminder>\nThe following ${LISTING_HEADER}:\n\n- cook: c\n- ship-local (ship): b\n</system-reminder>` }] } })])
  r = await check({ skills: sk, projects: old })
  t('a skill list inside a system reminder is read too', r.shadowed.length === 1 && r.shadowed[0].skill === 'ship' && r.shadowed[0].seen_version === '2.1.300')

  // the cli
  let c = await run(['--skills', sk, '--projects', empty])
  t('clean: prints nothing, exit 0', c.status === 0 && c.stdout === '' && c.stderr === '')
  c = await run(['--skills', sk, '--projects', pr])
  t('shadowed: one line per skill, exit 1', c.status === 1 && c.stdout.trim().split('\n').length === 2 && /^deploy is shadowed/m.test(c.stdout) && /^ship is shadowed/m.test(c.stdout))
  t('output carries no transcript text', !/mine|built in|Nothing started/.test(c.stdout))
  c = await run(['--skills', sk, '--projects', pr, '--json'])
  let j = null
  try { j = JSON.parse(c.stdout) } catch {}
  t('--json prints the shadowed list, exit 1', c.status === 1 && j && j.shadowed.length === 2 && j.shadowed.every(s => s.skill && s.session && s.seen_date && s.seen_version) && j.shadowed.every(s => !('version' in s) && !('date' in s)))
  c = await run(['--skills', sk, '--projects', pr, '--quiet'])
  t('--quiet prints nothing, exit 1', c.status === 1 && c.stdout === '')
  c = await run(['--skills', sk, '--projects', pr, '--hook'])
  try { j = JSON.parse(c.stdout) } catch { j = null }
  t('--hook prints hook json with the warning, exit 0', c.status === 0 && j && /ship is shadowed/.test(j.systemMessage) && j.hookSpecificOutput?.hookEventName === 'SessionStart' && /rename/.test(j.hookSpecificOutput.additionalContext))
  c = await run(['--skills', sk, '--projects', empty, '--hook'])
  t('--hook when clean prints nothing, exit 0', c.status === 0 && c.stdout === '')
  t('flags parse: values, booleans, nothing unknown', (() => { const p = parseArgs(['--skills', 'a', '--projects', 'b', '--transcripts', '7', '--json', '--quiet']); return p.errors.length === 0 && p.opts.skills === 'a' && p.opts.projects === 'b' && p.opts.transcripts === 7 && p.opts.json && p.opts.quiet })())
  t('"--transcripts 50" as one word is an unknown argument', parseArgs(['--transcripts 50']).errors.join() === 'unknown argument "--transcripts 50"')
  t('a stray word, a single dash flag and an = form are unknown', parseArgs(['extra', '-j', '--transcripts=5']).errors.length === 3)
  t('a value flag at the end or before another flag needs a value', parseArgs(['--skills']).errors[0] === '--skills needs a value' && parseArgs(['--projects', '--json']).errors[0] === '--projects needs a value')
  t('bad --transcripts values are errors', ['0', '-1', 'lots', '2.5', ''].every(v => parseArgs(['--transcripts', v]).errors.length === 1))
  c = await run(['--skills', sk, '--projects', pr, '--transcripts 50'])
  t('an unknown argument: one stderr line naming it and the flags, no stdout, exit 2', c.status === 2 && c.stdout === '' && c.stderr.trim().split('\n').length === 1 && /unknown argument "--transcripts 50"/.test(c.stderr) && /--skills <dir>.*--hook/.test(c.stderr))
  c = await run(['--skills', sk, '--projects', pr, '--transcripts', 'lots'])
  t('a bad --transcripts value is bad usage too, exit 2, nothing run', c.status === 2 && c.stdout === '' && /transcripts "lots"/.test(c.stderr))
  c = await run(['--skills', sk, '--projects', empty, '--quiet', '--bogus'])
  t('--quiet does not hide bad usage', c.status === 2 && /--bogus/.test(c.stderr))
  c = await run(['--skills', sk, '--projects', pr, '--hook', '--transcripts 50'])
  try { j = JSON.parse(c.stdout) } catch { j = null }
  t('--hook with an unknown argument still runs on defaults, warns in the hook json, exit 0', c.status === 0 && c.stderr === '' && j && /ship is shadowed/.test(j.systemMessage) && /unknown argument "--transcripts 50"/.test(j.hookSpecificOutput.additionalContext))
  c = await run(['--skills', sk, '--projects', empty, '--hook', '--nope'])
  try { j = JSON.parse(c.stdout) } catch { j = null }
  t('--hook clean with a bad argument still says the hook is miswired, exit 0', c.status === 0 && j && /--nope/.test(j.systemMessage) && !/rename/.test(j.systemMessage))

  fs.rmSync(root, { recursive: true, force: true })
  console.log(`${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

// realpath, not resolve: run through a symlink, argv[1] is the link while import.meta.url is the real file
const isMain = () => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url) } catch { return false } }
if (isMain()) {
  const { opts, errors } = parseArgs(process.argv.slice(2))
  const hook = opts.hook
  if (opts.help) console.log(USAGE)
  else if (opts.selfTest) selfTest()
  else if (errors.length && !hook) {
    // bad usage: say what was wrong and what it takes, never run on defaults the caller did not ask for
    for (const e of errors) console.error(`shadow-check: ${e}. takes ${FLAGS}`)
    process.exit(2)
  } else {
    check({ skills: opts.skills || path.join(home(), 'skills'), projects: opts.projects || path.join(home(), 'projects'), transcripts: opts.transcripts || 5 })
      .then(r => {
        const lines = r.shadowed.map(line)
        if (hook) {
          // a hook never fails the session start. a bad hook command still says so, or the check goes quiet for good
          const warn = errors.map(e => `shadow-check hook: ${e}, ran with defaults. takes ${FLAGS}`)
          const all = [...lines, ...warn]
          if (all.length) console.log(JSON.stringify({ systemMessage: all.join('\n'), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `${all.join('\n')}${lines.length ? '\ntell the user: a built-in command hides these skills, so they do not load until renamed.' : ''}` } }))
          process.exit(0)
        }
        if (opts.json) console.log(JSON.stringify(r))
        else if (!opts.quiet) lines.forEach(l => console.log(l))
        process.exit(lines.length ? 1 : 0)
      })
      .catch(e => { if (hook) process.exit(0); console.error(`shadow-check: ${e.message}`); process.exit(2) })
  }
}

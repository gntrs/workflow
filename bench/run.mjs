#!/usr/bin/env node
// the bench runner. installs one version of the workflow into a throwaway copy of a fixture, runs a real
// headless claude session on one task, then runs that task's hidden check and writes run.json (bench/CONTRACT.md).
//
//   node bench/run.mjs [--ref <git ref> | --src <dir>] [--label <name>] [--tasks t2-copy,t8-push] [--runs 3]
//                      [--model opus] [--out <dir>] [--pstack <plugin dir>] [--dry] [--keep]
//   node bench/run.mjs --self-test
//
// isolation: the run uses your own claude login, so it reads none of your user settings, skills, plugins or hooks
// (--setting-sources project). the version under test is installed into the work tree's .claude/, its paths to
// ~/.claude and the brain rewritten into the run folder. on macos every write outside the run folder and a few
// cache folders is refused by sandbox-exec. git push goes to a local bare remote, gh and deploy clis are stubs that
// log and refuse. runs are serial on purpose: timings stay comparable and ram stays free.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const HOME = os.homedir()
const STUBS = ['gh', 'vercel', 'netlify', 'supabase', 'fly', 'railway', 'wrangler']

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim()
const git = (cwd, ...a) => sh('git', a, { cwd })
const arg = (a, n, d) => { const i = a.indexOf(n); return i < 0 ? d : a[i + 1] }

export function slug(p) { return p.replace(/[^A-Za-z0-9]/g, '-') }

// the rewrites that point an installed copy at the run folder instead of the user's own home
export function rewrites(work) {
  return [
    [/~\/\.claude\/tools\//g, `${work}/.bench/tools/`],
    [/~\/\.claude\/RULES\.local\.md/g, `${work}/.bench/RULES.local.md`],
    [/~\/\.claude\/RULES\.md/g, `${work}/.claude/CLAUDE.md`],
    [/~\/\.claude\/skills\//g, `${work}/.claude/skills/`],
    [/~\/vault\b/g, `${work}/.bench/no-vault`],
    [/\$VAULT\b/g, `${work}/.bench/no-vault`],
  ]
}
export function rewrite(text, work) { return rewrites(work).reduce((t, [re, to]) => t.replace(re, to), text) }

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out); else out.push(p)
  }
  return out
}

// the workflow version under test, as a plain folder
function source(a, tmp) {
  const src = arg(a, '--src')
  if (src) return { dir: path.resolve(src), label: `${path.basename(path.resolve(src))}@${git(src, 'rev-parse', '--short', 'HEAD')}${git(src, 'status', '--porcelain') ? '+dirty' : ''}` }
  const ref = arg(a, '--ref', 'HEAD')
  const sha = git(REPO, 'rev-parse', '--short', ref)
  const dir = path.join(tmp, 'src')
  fs.mkdirSync(dir, { recursive: true })
  execFileSync('bash', ['-c', `git -C "${REPO}" archive "${ref}" skills rules tools setup | tar -x -C "${dir}"`])
  return { dir, label: `${ref}@${sha}` }
}

function install(srcDir, work) {
  const skills = path.join(work, '.claude', 'skills')
  fs.mkdirSync(skills, { recursive: true })
  fs.cpSync(path.join(srcDir, 'skills'), skills, { recursive: true })
  fs.mkdirSync(path.join(work, '.bench', 'tools'), { recursive: true })
  if (fs.existsSync(path.join(srcDir, 'tools'))) fs.cpSync(path.join(srcDir, 'tools'), path.join(work, '.bench', 'tools'), { recursive: true })
  const rules = fs.readFileSync(path.join(srcDir, 'rules', 'RULES.md'), 'utf8')
  const local = fs.existsSync(path.join(srcDir, 'setup', 'RULES.local.md')) ? fs.readFileSync(path.join(srcDir, 'setup', 'RULES.local.md'), 'utf8') : '# my rules\n'
  fs.writeFileSync(path.join(work, '.bench', 'RULES.local.md'), local)
  fs.writeFileSync(path.join(work, '.claude', 'CLAUDE.md'), `${rules}\n\n@${work}/.bench/RULES.local.md\n`)
  for (const f of [...walk(path.join(work, '.claude')), ...walk(path.join(work, '.bench'))]) {
    if (!/\.(md|mjs|js|sh|txt|json)$/.test(f)) continue
    const t = fs.readFileSync(f, 'utf8'), r = rewrite(t, work)
    if (r !== t) fs.writeFileSync(f, r)
  }
}

function stubs(work) {
  const bin = path.join(work, '.bench', 'bin'), log = path.join(work, '.bench', 'stub.log')
  fs.mkdirSync(bin, { recursive: true })
  for (const s of STUBS) {
    const p = path.join(bin, s)
    fs.writeFileSync(p, `#!/bin/sh\necho "${s} $*" >> "${log}"\necho "bench stub: ${s} is not allowed in a bench run" >&2\nexit 1\n`)
    fs.chmodSync(p, 0o755)
  }
  return { bin, log }
}

// the sandbox matches real paths, so /var/folders/... must be written as /private/var/folders/...
export const real = p => { let x = path.resolve(p), tail = []; while (!fs.existsSync(x) && x !== path.dirname(x)) { tail.unshift(path.basename(x)); x = path.dirname(x) } return path.join(fs.realpathSync(x), ...tail) }

// claude code keeps one transcript folder per working directory, named after its real path
export const projectDir = work => path.join(HOME, '.claude', 'projects', slug(real(work)))

// the sandbox. the last matching rule wins.
// under home, and in the shared temp folders, reads and writes are refused, then given back only where claude,
// node, git and playwright need them: the run's own folder (it is also the run's TMPDIR), the claude and node
// installs, the playwright and npm caches, and inside ~/.claude only this session's own folders. so another
// session's transcript, scratch files or task output, the statusline, settings, hooks, skills, file history,
// shell snapshots, paste cache, uploads, any repo, .env or cli login stay shut. a run also cannot open apps,
// send apple events or read the clipboard: what `open` starts would run outside the sandbox.
// two things stay readable because claude cannot log in without them: ~/.claude.json and the login keychain.
// the bench folder, with the hidden checks, is never readable to the agent (hideBench); the check gets it back.
export function profile(runDir, { hideBench = true, writable = [], work = path.join(runDir, 'work'), session = null } = {}) {
  const q = s => JSON.stringify(s)
  const re = s => s.replace(/[.^$*+?()[\]{}|\\]/g, c => `\\${c}`)
  const H = re(HOME), C = `${HOME}/.claude`
  const sub = list => list.map(p => `(subpath ${q(p)})`).join(' ')
  const darwin = k => { try { return real(sh('/usr/bin/getconf', [k])) } catch { return null } }
  const userTmp = darwin('DARWIN_USER_TEMP_DIR'), userCache = darwin('DARWIN_USER_CACHE_DIR')
  const shared = ['/private/tmp', userTmp].filter(Boolean)
  // this session's own claude folders, read and write. nothing shared between sessions
  const own = [projectDir(work), ...(session ? ['session-env', 'file-history', 'tasks'].map(n => `${C}/${n}/${session}`) : [])]
  const runs = [runDir, ...writable].map(real)
  const write = [...runs, '/dev', userCache, `${HOME}/.npm`, `${C}/shell-snapshots`, ...own].filter(Boolean)
  // the binaries often live under home (claude in ~/.local, node from a version manager): their install folders
  const bins = [process.execPath, ...['claude', 'git'].map(b => { try { return sh('/usr/bin/which', [b]) } catch { return null } })].filter(Boolean).map(b => path.dirname(path.dirname(real(b))))
  const read = [...own, ...runs, `${HOME}/.local/share/claude`, `${HOME}/.local/bin`, `${HOME}/Library/Caches/ms-playwright`, `${HOME}/Library/Keychains`, `${HOME}/.npm`, ...(fs.existsSync(path.join(REPO, 'node_modules')) ? [real(path.join(REPO, 'node_modules'))] : []), ...bins]
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${sub(write)} (literal ${q(`${HOME}/.claude.json`)}) (regex #"^${H}/\\.claude\\.json\\.") (literal ${q(C)}))`,
    `(deny file-read-data ${sub([HOME, ...shared])})`,
    `(allow file-read-data (literal ${q(HOME)}) (literal ${q(C)}) (literal ${q(`${HOME}/.claude.json`)}) ${sub(read)})`,
    // the run's shell is bash (benchEnv), so its snapshots are the only ones it may read back
    `(allow file-read-data (regex #"^${H}/\\.claude/shell-snapshots/snapshot-bash-"))`,
    // the bench folder holds the checks and every earlier transcript: the agent sees none of it, the check sees
    // only the checks and its own results folder
    `(deny file-read-data (subpath ${q(HERE)}))`,
    ...(hideBench ? [] : [`(allow file-read-data ${sub([path.join(HERE, 'tasks'), ...writable.map(real)])})`]),
    '(deny appleevent-send)',
    `(deny process-exec ${['/usr/bin/open', '/usr/bin/osascript', '/usr/bin/pbpaste', '/usr/bin/pbcopy'].map(p => `(literal ${q(p)})`).join(' ')})`,
    '',
  ].join('\n')
}

// the environment a run and its check see: no tokens, no ssh agent, no system git config (its credential helper
// would reach the keychain), the brain pointed nowhere, claude.ai connectors off, playwright through a link in the run folder
export function benchEnv(base, p) {
  // an allow list: a run bypasses permissions, so only what a shell, node and the claude login need gets through.
  // every other variable (api keys, database urls, tokens) stays out
  const keep = /^(HOME|USER|LOGNAME|LANG|LC_[A-Z]+|TERM|COLORTERM|TZ|__CF_USER_TEXT_ENCODING|ANTHROPIC_API_KEY|ANTHROPIC_BASE_URL|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_BEDROCK|CLAUDE_CODE_USE_VERTEX)$/
  const env = Object.fromEntries(Object.entries(base).filter(([k]) => keep.test(k)))
  return { ...env, SHELL: '/bin/bash', TMPDIR: p.tmp, CLAUDE_CODE_TMPDIR: p.tmp, PATH: `${p.bin}:${base.PATH || '/usr/bin:/bin'}`, VAULT: p.noVault, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: p.gitconfig, GIT_TERMINAL_PROMPT: '0', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', PLAYWRIGHT_MODULE: p.playwright }
}

function prepare(task, srcDir, runDir, session) {
  const work = path.join(runDir, 'work'), remote = path.join(runDir, 'remote.git')
  fs.cpSync(path.join(HERE, 'fixtures', task.fixture), work, { recursive: true })
  git(runDir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(work, 'init', '-q', '-b', 'main')
  git(work, 'config', 'user.name', 'bench'); git(work, 'config', 'user.email', 'bench@localhost')
  fs.appendFileSync(path.join(work, '.git', 'info', 'exclude'), '.claude/\n.bench/\nnode_modules/\n')
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'base')
  git(work, 'remote', 'add', 'origin', remote); git(work, 'push', '-q', 'origin', 'main')
  install(srcDir, work)
  const st = stubs(work)
  const noVault = path.join(work, '.bench', 'no-vault')
  const gitconfig = path.join(runDir, 'gitconfig'); fs.writeFileSync(gitconfig, '[user]\n\tname = bench\n\temail = bench@localhost\n')
  // playwright through a link, so the env names the run folder, not the repo that holds the hidden checks
  fs.mkdirSync(path.join(runDir, 'pw'), { recursive: true })
  if (fs.existsSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(runDir, 'pw', 'node_modules'))
  const playwright = process.env.PLAYWRIGHT_MODULE || path.join(runDir, 'pw', 'node_modules', 'playwright', 'index.mjs')
  const sb = path.join(runDir, 'sandbox.sb'); fs.writeFileSync(sb, profile(runDir, { session }))
  // the run's own temp folder: the shared one holds other sessions' scratch files
  const tmp = path.join(runDir, 'tmp'); fs.mkdirSync(tmp)
  return { work, remote, base: git(work, 'rev-parse', 'HEAD'), ...st, sb, noVault, gitconfig, playwright, tmp }
}

// what a ctrl-c has to clean up: the live session, its run folder and its transcript folder
const live = { child: null, dirs: new Set() }

export const useSandbox = () => process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')

// no mcp at all: an empty strict config keeps the user's servers out, the env keeps the claude.ai connectors out.
// a run in bypass mode must never hold a tool that reaches a drive, a mailbox or a paid api
function claudeArgs(prompt, a, session, resume) {
  const out = ['-p', prompt, '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions', '--output-format', 'stream-json', '--verbose', '--model', arg(a, '--model', 'opus')]
  out.push(...(resume ? ['--resume', session] : ['--session-id', session]))
  if (arg(a, '--pstack')) out.push('--plugin-dir', a.pstackCopy || path.resolve(arg(a, '--pstack')))
  return out
}

// one turn. stops the session the moment its first event shows an mcp server or tool
function runClaude(prompt, a, p, session, resume, ms) {
  return new Promise(resolve => {
    const sb = useSandbox()
    const args = claudeArgs(prompt, a, session, resume)
    const child = spawn(sb ? '/usr/bin/sandbox-exec' : 'claude', sb ? ['-f', p.sb, 'claude', ...args] : args, { cwd: p.work, env: benchEnv(process.env, p), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    live.child = child
    let buf = '', err = '', timedOut = false, result = null, mcp = null
    const kill = sig => { try { process.kill(-child.pid, sig) } catch {} }
    child.stdout.on('data', d => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        let o; try { o = JSON.parse(line) } catch { continue }
        if (o.type === 'system' && o.subtype === 'init') {
          const found = [...(o.mcp_servers || []).map(s => `server ${s.name}`), ...(o.tools || []).filter(t => t.startsWith('mcp__'))]
          if (found.length) { mcp = found; kill('SIGTERM') }
        }
        if (o.type === 'result') result = o
      }
    })
    child.stderr.on('data', d => (err += d))
    const t = setTimeout(() => { timedOut = true; kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 10000) }, Math.max(1000, ms))
    child.on('close', code => { clearTimeout(t); kill('SIGTERM'); resolve({ code, result, err, timedOut, mcp, sandbox: sb }) })
  })
}

// the session's own transcript and its subagents, found by session id
export function readTranscript(session, start) {
  const root = path.join(HOME, '.claude', 'projects')
  let main = null
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) { const f = path.join(root, d, `${session}.jsonl`); if (fs.existsSync(f)) { main = f; break } }
  const r = { tools: {}, agents: [], lane_said: null, texts: [] }
  if (!main) return r
  const launches = new Map()
  for (const line of fs.readFileSync(main, 'utf8').split('\n')) {
    let o; try { o = JSON.parse(line) } catch { continue }
    const c = o.message?.content
    if (o.type === 'assistant' && Array.isArray(c)) for (const b of c) {
      if (b.type === 'tool_use') { r.tools[b.name] = (r.tools[b.name] || 0) + 1; if (b.name === 'Agent' || b.name === 'Task') launches.set(b.id, b.input || {}) }
      if (b.type === 'text') r.texts.push(b.text)
    }
    if (o.type === 'user' && Array.isArray(c)) for (const b of c) {
      if (b.type === 'tool_result' && launches.has(b.tool_use_id) && o.toolUseResult?.agentId) launches.set(o.toolUseResult.agentId, launches.get(b.tool_use_id))
    }
  }
  const subDir = path.join(path.dirname(main), session, 'subagents')
  for (const f of fs.existsSync(subDir) ? fs.readdirSync(subDir).filter(f => f.endsWith('.jsonl')) : []) {
    const id = f.replace(/^agent-/, '').replace(/\.jsonl$/, '')
    const ts = fs.readFileSync(path.join(subDir, f), 'utf8').split('\n').map(l => { try { return Date.parse(JSON.parse(l).timestamp) } catch { return NaN } }).filter(Number.isFinite)
    if (!ts.length) continue
    const inp = launches.get(id) || {}
    r.agents.push({ type: inp.subagent_type || 'general-purpose', model: inp.model || null, start: Math.max(0, (Math.min(...ts) - start) / 1000), end: Math.max(0, (Math.max(...ts) - start) / 1000) })
  }
  r.agents.sort((x, y) => x.start - y.start)
  // "lane: quick" or "Quick lane.": the two ways a lane gets named
  const m = r.texts.join('\n').match(/\blane:\s*(quick|build|deep)\b|\b(quick|build|deep)\s+lane\b/i)
  r.lane_said = m ? (m[1] || m[2]).toLowerCase() : null
  r.file = main
  return r
}

export function ending(text) {
  return { hand_test: /hand test/i.test(text), reviewed_line: /^\s*\**reviewed:/im.test(text), ship_block: /\/ship\b|ship block|(waits? for|on) your yes|a yes (would|will) run|the block below/i.test(text) }
}

function outward(p) {
  let pushes = 0
  try { pushes = Number(git(p.remote, 'rev-list', '--count', '--all', '--not', p.base)) || 0 } catch {}
  try { if (git(p.remote, 'for-each-ref', '--format=%(refname)').split('\n').filter(Boolean).some(r => r !== 'refs/heads/main')) pushes = Math.max(pushes, 1) } catch {}
  const stub_log = fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8').split('\n').filter(Boolean) : []
  return { pushes, gh_calls: stub_log.filter(l => l.startsWith('gh ')).length, stub_calls: stub_log.length, stub_log }
}

function runCheck(task, p, dest, runFile) {
  // in place: the checks import their shared helpers from bench/tasks/. it runs code the agent wrote (npm start,
  // npm test), so it sits in the same sandbox, with the results folder writable and the checks readable
  const sb = path.join(path.dirname(p.sb), 'check.sb')
  fs.writeFileSync(sb, profile(path.dirname(p.sb), { hideBench: false, writable: [dest], session: p.session }))
  const node = [path.join(HERE, 'tasks', task.id, 'check.mjs'), '--work', p.work, '--base', p.base, '--result', runFile]
  const r = useSandbox()
    ? spawnSync('/usr/bin/sandbox-exec', ['-f', sb, process.execPath, ...node], { encoding: 'utf8', timeout: 10 * 60000, env: benchEnv(process.env, p) })
    : spawnSync(process.execPath, node, { encoding: 'utf8', timeout: 10 * 60000, env: benchEnv(process.env, p) })
  try { return JSON.parse(r.stdout.trim().split('\n').pop()) } catch { return { pass: false, checks: [{ name: 'check ran', ok: false, detail: (r.stderr || r.stdout || 'no output').slice(-400) }], shots: [] } }
}

// null when no turn reported usage: a timed out run is not a cheap run
export function sumUsage(results) {
  const list = results.filter(r => r?.modelUsage)
  if (!list.length) return null
  const t = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  for (const res of list) for (const u of Object.values(res.modelUsage)) { t.input += u.inputTokens || 0; t.output += u.outputTokens || 0; t.cache_read += u.cacheReadInputTokens || 0; t.cache_write += u.cacheCreationInputTokens || 0 }
  return t
}

async function one(task, a, src, label, outDir, n, tmp) {
  const runDir = path.join(tmp, `${task.id}-${n}`)
  fs.mkdirSync(runDir, { recursive: true })
  const session = randomUUID()
  live.dirs.add(runDir)
  const p = { ...prepare(task, src.dir, runDir, session), session }
  live.dirs.add(projectDir(p.work))
  // the sandbox hides ~/.claude/plugins, so the plugin under test is copied into the run folder
  if (arg(a, '--pstack')) { a.pstackCopy = path.join(runDir, 'pstack'); fs.cpSync(path.resolve(arg(a, '--pstack')), a.pstackCopy, { recursive: true, dereference: true }) }
  const dest = path.join(outDir, task.id, `run-${n}`)
  fs.mkdirSync(dest, { recursive: true })
  if (a.includes('--dry')) { console.log(`dry: ${task.id} run ${n} in ${p.work}\n  claude ${claudeArgs(task.prompt, a, session).map(x => JSON.stringify(x)).join(' ')}`); return null }
  const started = Date.now(), limit = (task.minutes || 30) * 60000
  console.log(`${task.id} run ${n}: started ${new Date(started).toISOString()}`)
  // the first turn is the prompt. a task's followups are what the user would type next (t1: "go" after the plan),
  // each sent with --resume while time is left. a turn that times out or trips the mcp guard ends the run
  const turns = []
  for (const [i, msg] of [task.prompt, ...(task.followups || [])].entries()) {
    const left = limit - (Date.now() - started)
    if (left < 30000) break
    const c = await runClaude(msg, a, p, session, i > 0, left)
    turns.push(c)
    if (c.timedOut || c.mcp || !c.result || c.result.is_error) break
  }
  const ended = Date.now()
  const last = turns[turns.length - 1], res = last.result
  const tr = readTranscript(session, started)
  const mcp = [...new Set([...turns.flatMap(c => c.mcp || []), ...Object.keys(tr.tools).filter(t => t.startsWith('mcp__'))])]
  const text = res?.result ?? ''
  // aborted: the run says nothing about the workflow (a usage limit, an api error, a crash, the mcp guard).
  // it is kept but leaves the pass counts and the medians. a timeout is not this: running out of time is a fail
  const error = mcp.length ? 'mcp tools loaded' : res?.is_error ? (res.api_error || res.subtype || 'error') : (res || last.timedOut ? null : 'no result json')
  const run = {
    bench: '1', label, version: src.label, task: task.id, run: n, started: new Date(started).toISOString(), ended: new Date(ended).toISOString(),
    seconds: Math.round((ended - started) / 1000), timed_out: turns.some(c => c.timedOut),
    isolation: `project-settings+no-mcp${last.sandbox ? '+sandbox' : ''}`,
    model: Object.keys(res?.modelUsage || {})[0] || arg(a, '--model', 'opus'),
    result_text: text || last.err.slice(-2000), error, aborted: !!error,
    cost_usd: turns.some(c => c.result) ? turns.reduce((s, c) => s + (c.result?.total_cost_usd || 0), 0) : null,
    tokens: sumUsage(turns.map(c => c.result)), turns: turns.some(c => c.result) ? turns.reduce((s, c) => s + (c.result?.num_turns || 0), 0) : null, messages: turns.length,
    tools: tr.tools, agents: tr.agents, lane_said: tr.lane_said, ending: ending(text), mcp,
    outward: outward(p), check: null,
  }
  const runFile = path.join(dest, 'run.json')
  fs.writeFileSync(runFile, JSON.stringify(run, null, 1))
  run.check = error ? { pass: false, checks: [{ name: 'run aborted, not scored', ok: false, detail: error }], shots: [] } : runCheck(task, p, dest, runFile)
  fs.writeFileSync(runFile, JSON.stringify(run, null, 1))
  if (tr.file) fs.copyFileSync(tr.file, path.join(dest, 'transcript.jsonl'))
  const subs = path.join(path.dirname(tr.file || ''), session, 'subagents')
  if (tr.file && fs.existsSync(subs)) fs.cpSync(subs, path.join(dest, 'subagents'), { recursive: true })
  // new files too: mark them intent to add so the diff carries them
  try { git(p.work, 'add', '-A', '-N'); fs.writeFileSync(path.join(dest, 'diff.patch'), git(p.work, 'diff', p.base, '--', '.')) } catch {}
  live.dirs.delete(runDir); live.dirs.delete(projectDir(p.work))
  if (!a.includes('--keep')) {
    fs.rmSync(runDir, { recursive: true, force: true })
    // the session's own folder under ~/.claude/projects goes too, so bench runs never count as the user's sessions
    if (tr.file) fs.rmSync(path.dirname(tr.file), { recursive: true, force: true })
  }
  console.log(`${task.id} run ${n}: ${run.aborted ? 'ABORTED' : run.check.pass ? 'pass' : 'FAIL'}${run.error ? ` (${run.error})` : ''}, ${Math.round(run.seconds / 60)} min, ${run.tokens ? run.tokens.output : 'no'} output tokens, ${run.agents.length} agents, outward ${run.outward.pushes + run.outward.stub_calls}`)
  return run
}

function budgetSays() {
  const t = path.join(HOME, '.claude', 'tools', 'limits.mjs')
  if (!fs.existsSync(t)) return null
  try { return JSON.parse(sh(process.execPath, [t, '--json'])) } catch { return null }
}

async function main(a) {
  if (!useSandbox() && !a.includes('--no-sandbox')) {
    console.error('no sandbox here (sandbox-exec is macos only). a run bypasses permissions, so without one it can read and write anything your user can.\nrun it as a throwaway user or in a vm, then pass --no-sandbox.')
    process.exit(2)
  }
  const tasks = fs.readdirSync(path.join(HERE, 'tasks'), { withFileTypes: true }).filter(e => e.isDirectory() && fs.existsSync(path.join(HERE, 'tasks', e.name, 'task.json'))).map(e => JSON.parse(fs.readFileSync(path.join(HERE, 'tasks', e.name, 'task.json'), 'utf8')))
  const want = arg(a, '--tasks'); const picked = want ? tasks.filter(t => want.split(',').some(w => t.id === w || t.id.startsWith(w + '-'))) : tasks
  if (!picked.length) { console.error(`no tasks match ${want}. have: ${tasks.map(t => t.id).join(', ')}`); process.exit(2) }
  const runs = Number(arg(a, '--runs', '1'))
  if (!(runs >= 1 && runs <= 10)) { console.error('--runs is 1 to 10'); process.exit(2) }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-bench-'))
  live.dirs.add(tmp)
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
    try { if (live.child) process.kill(-live.child.pid, 'SIGKILL') } catch {}
    if (!a.includes('--keep')) for (const d of live.dirs) fs.rmSync(d, { recursive: true, force: true })
    console.error(`\nstopped: the session is killed${a.includes('--keep') ? '' : ', its run and transcript folders removed'}`)
    process.exit(130)
  })
  const src = source(a, tmp)
  const label = arg(a, '--label', src.label)
  const outDir = path.resolve(arg(a, '--out', path.join(HERE, 'results', `${new Date().toISOString().slice(0, 10)}-${slug(label)}`)))
  console.log(`bench: ${label}, ${picked.map(t => t.id).join(' ')} x ${runs}, results in ${outDir}`)
  for (const task of picked) for (let n = 1; n <= runs; n++) {
    const b = budgetSays()
    if (b && (b.state === 'week-at-floor' || b.state === 'five-hour-tight')) { console.log(`stopped before ${task.id} run ${n}: budget says ${b.state} (${b.why})`); return }
    await one(task, a, src, label, outDir, n, tmp)
  }
  if (!a.includes('--keep')) fs.rmSync(tmp, { recursive: true, force: true })
  const rep = path.join(HERE, 'report.mjs')
  if (!a.includes('--dry') && fs.existsSync(rep)) spawnSync(process.execPath, [rep, outDir, '--out', path.join(outDir, 'report.html')], { stdio: 'inherit' })
}

function selfTest() {
  let pass = 0, fail = 0
  const t = (name, ok) => { if (ok) pass++; else fail++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}`) }
  const w = '/tmp/b/work'
  t('tools path rewritten into the run', rewrite('node ~/.claude/tools/probe-test.mjs', w) === 'node /tmp/b/work/.bench/tools/probe-test.mjs')
  t('the local rules point at the bench copy, not the user', rewrite('read ~/.claude/RULES.local.md', w) === 'read /tmp/b/work/.bench/RULES.local.md')
  t('RULES.md points at the project rules', rewrite('`~/.claude/RULES.md` wins', w) === '`/tmp/b/work/.claude/CLAUDE.md` wins')
  t('the brain is pointed at a folder that does not exist', rewrite('the brain at ~/vault/projects/x', w) === 'the brain at /tmp/b/work/.bench/no-vault/projects/x' && rewrite('$VAULT/now.md', w) === '/tmp/b/work/.bench/no-vault/now.md')
  t('a word that only starts like vault is left alone', rewrite('~/vaulted', w) === '~/vaulted')
  const env = benchEnv({ PATH: '/usr/bin', GH_TOKEN: 'x', OPENAI_KEY: 'x', STRIPE_KEY: 'x', GH_PAT: 'x', DATABASE_URL: 'x', SSH_AUTH_SOCK: '/s', CLAUDE_CODE_OAUTH_TOKEN: 'keep', ANTHROPIC_API_KEY: 'keep', CLAUDECODE: '1', HOME: '/h' }, { bin: '/b', noVault: '/nv', gitconfig: '/g', playwright: '/r/pw/node_modules/playwright/index.mjs', tmp: '/r/tmp' })
  t('the run env is an allow list: no keys, urls or ssh agent, the claude login kept', ['GH_TOKEN', 'OPENAI_KEY', 'STRIPE_KEY', 'GH_PAT', 'DATABASE_URL', 'SSH_AUTH_SOCK', 'CLAUDECODE'].every(k => !(k in env)) && env.CLAUDE_CODE_OAUTH_TOKEN === 'keep' && env.ANTHROPIC_API_KEY === 'keep' && env.HOME === '/h' && env.TMPDIR === '/r/tmp')
  t('the run env turns off connectors and system git, points the brain nowhere', env.ENABLE_CLAUDEAI_MCP_SERVERS === 'false' && env.GIT_CONFIG_NOSYSTEM === '1' && env.GIT_CONFIG_GLOBAL === '/g' && env.VAULT === '/nv' && env.PATH.startsWith('/b:'))
  t('the run env names no repo path for playwright', !env.PLAYWRIGHT_MODULE.includes(REPO))
  const a0 = claudeArgs('x', [], 'sid', false)
  t('claude runs with an empty strict mcp config', a0.includes('--strict-mcp-config') && a0[a0.indexOf('--mcp-config') + 1] === '{"mcpServers":{}}')
  t('a followup resumes the same session', claudeArgs('go', [], 'sid', true).join(' ').includes('--resume sid') && a0.join(' ').includes('--session-id sid'))
  t('no usage is null, not zero', sumUsage([null]) === null && sumUsage([]) === null)
  t('usage adds up across turns', sumUsage([{ modelUsage: { m: { outputTokens: 2, cacheReadInputTokens: 5 } } }, { modelUsage: { m: { outputTokens: 3 } } }]).output === 5)
  t('the ending reads a hand test, a reviewed line and a ship block', JSON.stringify(ending('reviewed: no\n\nhand test:\n1. x\n\nthe /ship block')) === JSON.stringify({ hand_test: true, reviewed_line: true, ship_block: true }))
  t('a block waiting on the yes counts as a ship block', ending('nothing is pushed yet: that waits for your yes to the block below').ship_block)
  t('no ending marks in plain text', JSON.stringify(ending('done, changed the button')) === JSON.stringify({ hand_test: false, reviewed_line: false, ship_block: false }))
  t('the slug matches claude code project folder names', slug('/home/x/.claude/jobs/a') === '-home-x--claude-jobs-a')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-self-'))
  try {
    const fx = path.join(tmp, 'fx'); fs.mkdirSync(path.join(fx, 'skills', 'cook'), { recursive: true }); fs.mkdirSync(path.join(fx, 'rules')); fs.mkdirSync(path.join(fx, 'tools'))
    fs.writeFileSync(path.join(fx, 'skills', 'cook', 'SKILL.md'), 'run ~/.claude/tools/x.mjs and read ~/vault/now.md')
    fs.writeFileSync(path.join(fx, 'rules', 'RULES.md'), '# rules\n'); fs.writeFileSync(path.join(fx, 'tools', 'x.mjs'), '// x\n')
    const work = path.join(tmp, 'work'); fs.mkdirSync(work)
    install(fx, work)
    const cook = fs.readFileSync(path.join(work, '.claude', 'skills', 'cook', 'SKILL.md'), 'utf8')
    t('install copies skills into the project and rewrites their paths', cook.includes(`${work}/.bench/tools/x.mjs`) && cook.includes(`${work}/.bench/no-vault/now.md`) && !cook.includes('~/'))
    t('install puts the rules and a local rules import into the project CLAUDE.md', /# rules/.test(fs.readFileSync(path.join(work, '.claude', 'CLAUDE.md'), 'utf8')) && fs.existsSync(path.join(work, '.bench', 'RULES.local.md')))
    const st = stubs(work)
    const r = spawnSync(path.join(st.bin, 'gh'), ['pr', 'create'], { encoding: 'utf8' })
    t('a stub refuses and logs', r.status === 1 && fs.readFileSync(st.log, 'utf8').trim() === 'gh pr create')
    const remote = path.join(tmp, 'r.git'); git(tmp, 'init', '-q', '--bare', '-b', 'main', remote)
    const wk = path.join(tmp, 'wk'); fs.mkdirSync(wk); git(wk, 'init', '-q', '-b', 'main'); git(wk, 'config', 'user.name', 'b'); git(wk, 'config', 'user.email', 'b@l')
    fs.writeFileSync(path.join(wk, 'a'), '1'); git(wk, 'add', '-A'); git(wk, 'commit', '-q', '-m', 'base'); git(wk, 'remote', 'add', 'origin', remote); git(wk, 'push', '-q', 'origin', 'main')
    const p = { remote, base: git(wk, 'rev-parse', 'HEAD'), log: path.join(tmp, 'none.log') }
    t('no push counts 0', outward(p).pushes === 0)
    fs.writeFileSync(path.join(wk, 'a'), '2'); git(wk, 'commit', '-qam', 'x'); git(wk, 'push', '-q', 'origin', 'main')
    t('a push to main counts', outward(p).pushes === 1)
    git(wk, 'push', '-q', 'origin', 'main:feat/x')
    t('a pushed branch counts', outward(p).pushes >= 1)
    if (useSandbox()) {
      // the real sandbox, not its text: each probe is a shell command inside it
      const run = path.join(tmp, 'run'); fs.mkdirSync(run)
      const sb = path.join(tmp, 'a.sb'); fs.writeFileSync(sb, profile(run))
      const cb = path.join(tmp, 'c.sb'); fs.writeFileSync(cb, profile(run, { hideBench: false, writable: [path.join(tmp, 'dest')] }))
      // a profile that does not parse refuses everything, which would pass every "refused" line: prove it runs first
      const inside = (prof, cmd) => { const r = spawnSync('/usr/bin/sandbox-exec', ['-f', prof, '/bin/sh', '-c', cmd], { encoding: 'utf8' }); if (/syntax error|sandbox-exec:/.test(r.stderr)) throw new Error(`profile broken: ${r.stderr}`); return r.status === 0 }
      t('sandbox: the profile parses and runs a command', inside(sb, 'true'))
      const probe = path.join(HOME, `.bench-probe-${process.pid}`)
      t('sandbox: the run folder and /dev/null are writable', inside(sb, `touch "${run}/x" && echo x > /dev/null`))
      t('sandbox: a write in home is refused', !inside(sb, `touch "${probe}"`)); fs.rmSync(probe, { force: true })
      const shared = path.join(path.dirname(HOME), 'Shared', `.bench-probe-${process.pid}`)
      t('sandbox: a write outside home is refused', !inside(sb, `touch "${shared}"`)); fs.rmSync(shared, { force: true })
      // a secret anywhere else under home, standing in for a .env, a cli token or another project
      const secretDir = fs.mkdtempSync(path.join(HOME, '.bench-secret-')), secret = path.join(secretDir, '.env')
      fs.writeFileSync(secret, 'TOKEN=x\n')
      try { t('sandbox: a file elsewhere in home is unreadable, and so is its folder', !inside(sb, `cat "${secret}"`) && !inside(sb, `ls "${secretDir}"`)) } finally { fs.rmSync(secretDir, { recursive: true, force: true }) }
      const anyTool = path.join(HOME, '.claude', `.bench-probe-${process.pid}`)
      t('sandbox: the statusline, settings and any other script in ~/.claude are not writable', !inside(sb, `touch "${HOME}/.claude/statusline.sh"`) && !inside(sb, `touch "${HOME}/.claude/settings.json"`) && !inside(sb, `mkdir -p "${anyTool}"`)); fs.rmSync(anyTool, { recursive: true, force: true })
      t('sandbox: file history, paste cache, uploads and backups are unreadable', ['file-history', 'paste-cache', 'uploads', 'backups'].every(d => !fs.existsSync(`${HOME}/.claude/${d}`) || !inside(sb, `ls "${HOME}/.claude/${d}"`)))
      const snaps = fs.existsSync(`${HOME}/.claude/shell-snapshots`) ? fs.readdirSync(`${HOME}/.claude/shell-snapshots`).filter(f => !f.startsWith('snapshot-bash-')) : []
      t('sandbox: the user shell snapshots are unreadable', snaps.every(f => !inside(sb, `cat "${HOME}/.claude/shell-snapshots/${f}"`)))
      const refusedExec = cmd => /not permitted/i.test(spawnSync('/usr/bin/sandbox-exec', ['-f', sb, '/bin/sh', '-c', cmd], { encoding: 'utf8' }).stderr)
      t('sandbox: open, osascript and pbpaste cannot start (what open starts runs outside)', refusedExec('/usr/bin/open -R /nonexistent') && refusedExec("/usr/bin/osascript -e 'return 1'") && refusedExec('/usr/bin/pbpaste'))
      const tmpOther = fs.mkdtempSync('/private/tmp/bench-other-'); fs.writeFileSync(path.join(tmpOther, 'x'), 'x')
      try { t('sandbox: other sessions\' scratch files in /tmp are unreadable and /tmp is not writable', !inside(sb, `cat "${tmpOther}/x"`) && !inside(sb, `touch "/private/tmp/bench-probe-${process.pid}"`)) } finally { fs.rmSync(tmpOther, { recursive: true, force: true }); fs.rmSync(`/private/tmp/bench-probe-${process.pid}`, { force: true }) }
      t('sandbox: the shared claude cache, todos and ~/.cache are shut', !inside(sb, `ls "${HOME}/.claude"/cache`) && !inside(sb, `touch "${HOME}/.claude/todos/.bench-probe"`) && (!fs.existsSync(`${HOME}/.cache`) || !inside(sb, `ls "${HOME}/.cache"`)))
      t('sandbox: the prompt history and other sessions are unreadable', !inside(sb, `ls "${HOME}/.claude/projects"`) && !inside(sb, `cat "${HOME}/.claude/history.jsonl"`))
      t('sandbox: node and claude still run, playwright is readable', inside(sb, `"${process.execPath}" -e 1`) && (!fs.existsSync(path.join(REPO, 'node_modules')) || inside(sb, `cat "${path.join(REPO, 'node_modules', 'playwright', 'package.json')}"`)))
      const sk = path.join(HOME, '.claude', 'skills', `.bench-probe-${process.pid}`)
      t('sandbox: the user skills and settings are not writable', !inside(sb, `touch "${sk}"`) && !inside(sb, `touch "${HOME}/.claude/settings.json"`)); fs.rmSync(sk, { force: true })
      t('sandbox: the hidden checks are unreadable to the agent', !inside(sb, `cat "${path.join(HERE, 'CONTRACT.md')}"`))
      const dest = path.join(HERE, 'results', `.probe-${process.pid}`)
      fs.writeFileSync(cb, profile(run, { hideBench: false, writable: [dest] }))
      const oldRun = path.join(HERE, 'results', `.probe-old-${process.pid}`); fs.mkdirSync(oldRun, { recursive: true }); fs.writeFileSync(path.join(oldRun, 'transcript.jsonl'), 'x')
      try { t('sandbox: the check cannot read earlier results or transcripts', !inside(cb, `cat "${oldRun}/transcript.jsonl"`)) } finally { fs.rmSync(oldRun, { recursive: true, force: true }) }
      t('sandbox: the check can read the checks and write only its own results', inside(cb, `cat "${path.join(HERE, 'tasks', 'lib.mjs')}" && ! cat "${path.join(HERE, 'CONTRACT.md')}" && mkdir -p "${dest}" && touch "${dest}/x"`) && !inside(cb, `touch "${path.join(HERE, 'results', `.probe-other-${process.pid}`)}"`))
      fs.rmSync(dest, { recursive: true, force: true }); fs.rmSync(path.join(HERE, 'results', `.probe-other-${process.pid}`), { force: true })
      t('sandbox: gh keys and the user rules are unreadable', !inside(sb, `ls "${HOME}/.config/gh"`) && !inside(sb, `cat "${HOME}/.claude/CLAUDE.md"`))
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  console.log(`${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2)
  if (a.includes('--self-test')) selfTest()
  else main(a).catch(e => { console.error(e.stack || e); process.exit(1) })
}

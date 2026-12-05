import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collect, merge } from '../lib/collect.mjs'
import { computeStats, activeMinutes, projectName, claudeStatus } from '../lib/stats.mjs'
import { parseArgs, render } from '../wrapped.mjs'

process.env.TZ = 'UTC'
const at = (iso) => new Date(iso).toISOString()

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrapped-'))
  for (const [rel, lines] of Object.entries(files)) {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'))
  }
  return dir
}
const user = (t, text, extra = {}) => ({ type: 'user', timestamp: at(t), sessionId: 's1', cwd: '/home/me/code/alpha', message: { role: 'user', content: text }, ...extra })
const bot = (t, tools = [], extra = {}) => ({ type: 'assistant', timestamp: at(t), sessionId: 's1', message: { model: 'claude-opus-5-5', usage: { output_tokens: 100 }, content: tools.map(n => ({ type: 'tool_use', name: n, input: n === 'Skill' ? { skill: 'plug:cook' } : {} })) }, ...extra })

test('collect: counts human prompts and skips everything that is not a person typing', () => {
  const dir = fixture({
    'projects/a/s1.jsonl': [
      user('2026-03-01T10:00:00Z', 'fix the login please'),
      user('2026-03-01T10:01:00Z', [{ type: 'tool_result', content: 'ok' }]),
      user('2026-03-01T10:02:00Z', '<command-name>/clear</command-name>'),
      user('2026-03-01T10:03:00Z', 'agent says done', { promptSource: 'system', origin: { kind: 'peer' } }),
      user('2026-03-01T10:04:00Z', 'meta', { isMeta: true }),
      user('2026-03-01T10:05:00Z', [{ type: 'text', text: '[Request interrupted by user]' }]),
      user('2026-03-01T10:06:00Z', 'headless', { entrypoint: 'sdk-cli' }),
      '{"torn line',
      '',
      { type: 'user', message: { content: 'no timestamp' } },
      bot('2026-03-01T10:00:30Z', ['Bash', 'Skill']),
      bot('2026-03-01T10:00:40Z', [], { message: { model: '<synthetic>', content: [] } }),
    ],
    'projects/a/s1/subagents/agent-x.jsonl': [user('2026-03-01T10:00:50Z', 'subagent brief'), bot('2026-03-01T10:00:55Z', ['Read'])],
  })
  const r = collect(dir)
  assert.deepEqual(r.prompts.map(p => p.text), ['fix the login please'])
  assert.equal(r.interrupts.length, 1)
  assert.deepEqual(r.tools.map(t => t.name).sort(), ['Bash', 'Read', 'Skill'])
  assert.equal(r.models.length, 2)
})

test('collect: history.jsonl fills in sessions whose transcript is gone, never doubles one that exists', () => {
  const dir = fixture({
    'projects/a/s1.jsonl': [user('2026-03-01T10:00:00Z', 'kept')],
    'history.jsonl': [
      { display: 'kept', timestamp: Date.parse('2026-03-01T10:00:00Z'), project: '/home/me/code/alpha', sessionId: 's1' },
      { display: 'old one', timestamp: Date.parse('2026-01-02T09:00:00Z'), project: '/home/me/code/beta', sessionId: 'gone' },
      { display: '/model', timestamp: Date.parse('2026-01-02T09:01:00Z'), project: '/x', sessionId: 'gone' },
      { display: 'bad ts', timestamp: 'nope' },
    ],
  })
  const r = collect(dir)
  assert.deepEqual(r.prompts.map(p => p.text).sort(), ['kept', 'old one'])
  assert.equal(r.sources.history, 1)
})

test('collect: a missing folder gives empty records, not a crash', () => {
  const r = collect(path.join(os.tmpdir(), 'does-not-exist-' + Date.now()))
  assert.equal(r.prompts.length, 0)
})

test('activeMinutes: gaps over 15 minutes are idle, each burst counts at least a minute', () => {
  const s = 's'
  const t = m => ({ session: s, t: Date.parse('2026-05-01T00:00:00Z') + m * 60000 })
  const r = activeMinutes([t(0), t(10), t(20), t(60), t(61)])
  // 1 + 10 + 10 for the first burst, then a fresh minute, then 1
  assert.equal(r.minutes, 23)
  assert.equal(r.longestMinutes, 21)
  assert.deepEqual(activeMinutes([]), { minutes: 0, longestMinutes: 0 })
})

test('minutes: three sessions open in the same hour count that hour once', () => {
  const base = Date.parse('2026-05-01T10:00:00Z')
  const prompts = [], events = []
  for (const session of ['a', 'b', 'c']) for (const m of [0, 10, 20, 30, 40, 50, 58]) {
    events.push({ t: base + m * 60000 + 1000, session })
    prompts.push({ t: base + m * 60000 + 1000, session, project: '/x/y/app', text: 'go' })
  }
  const s = computeStats(merge([{ prompts, events, tools: [], models: [], interrupts: [], sources: {} }]), { year: 2026 })
  assert.equal(s.minutes, 59)
  assert.equal(s.longestSessionMinutes, 59)
  assert.equal(s.sessions, 3)
})

test('projectName: home folders and system32 are not projects, windows and mac paths both work', () => {
  assert.equal(projectName('C:\\Users\\sam'), '~ home')
  assert.equal(projectName('/home/sam'), '~ home')
  assert.equal(projectName('C:\\WINDOWS\\system32'), '~ home')
  assert.equal(projectName('D:\\Dev\\claude-wrapped'), 'claude-wrapped')
  assert.equal(projectName('/home/sam/code/harbor/'), 'harbor')
  assert.equal(projectName(null), 'no project')
})

test('computeStats: only the asked year counts, everything else is ignored', () => {
  const recs = merge([{
    prompts: [
      { t: Date.parse('2025-12-31T23:59:00Z'), session: 'x', project: '/a/b/old', text: 'last year' },
      { t: Date.parse('2026-02-03T22:30:00Z'), session: 'y', project: '/a/b/alpha', text: 'please fix this shit, still broken' },
      { t: Date.parse('2026-02-04T08:00:00Z'), session: 'y', project: '/a/b/alpha', text: 'thanks' },
      { t: Date.parse('2027-01-01T00:00:00Z'), session: 'z', project: '/a/b/new', text: 'next year' },
    ],
    events: [], tools: [{ t: Date.parse('2026-02-03T22:31:00Z'), name: 'Bash', skill: null }],
    models: [{ t: Date.parse('2026-02-03T22:31:00Z'), model: 'claude-sonnet-5-5', out: 500 }, { t: Date.parse('2025-02-03T22:31:00Z'), model: 'claude-opus-4-1', out: 9999 }],
    interrupts: [], sources: {},
  }])
  const s = computeStats(recs, { year: 2026 })
  assert.equal(s.prompts, 2)
  assert.equal(s.projectsCount, 1)
  assert.equal(s.topProjects[0].name, 'alpha')
  assert.equal(s.mouth.please, 1)
  assert.equal(s.mouth.thanks, 1)
  assert.equal(s.mouth.swears, 1)
  assert.equal(s.months[1], 2)
  assert.equal(s.streak, 2)
  assert.equal(s.firstPrompt.text, 'please fix this shit, still broken')
})

test('computeStats: no prompts in the year returns empty instead of NaN everywhere', () => {
  const s = computeStats(merge([]), { year: 2026 })
  assert.equal(s.empty, true)
})

test('claudeStatus: each of the six statuses is reachable', () => {
  const p = (...xs) => xs.map((c, i) => [`p${i}`, c])
  assert.equal(claudeStatus({ prompts: 100, nightShare: .5, avgWords: 10, projects: p(100) }).key, 'night')
  assert.equal(claudeStatus({ prompts: 100, nightShare: 0, avgWords: 80, projects: p(100) }).key, 'yapper')
  assert.equal(claudeStatus({ prompts: 100, nightShare: 0, avgWords: 10, projects: p(70, 30) }).key, 'married')
  assert.equal(claudeStatus({ prompts: 100, nightShare: 0, avgWords: 10, projects: p(40, 35, 25) }).key, 'complicated')
  assert.equal(claudeStatus({ prompts: 100, nightShare: 0, avgWords: 10, projects: p(...new Array(14).fill(7)) }).key, 'serial')
  assert.equal(claudeStatus({ prompts: 100, nightShare: 0, avgWords: 10, projects: p(30, 10, 10, 10, 10, 10, 10, 10) }).key, 'situationship')
})

test('render: a prompt holding </script> cannot break out of the data block', () => {
  const html = render({ text: '</script><script>alert(1)</script>' }, '<script>const DATA = /*__WRAPPED_DATA__*/null</script>')
  assert.equal(html.match(/<\/script>/g).length, 1)
  assert.ok(html.includes('\\u003c/script>'))
})

test('parseArgs: every flag, and bad input is refused with a reason', () => {
  const a = parseArgs(['--year', '2026', '--name', 'Sam', '--private', '--merge', 'a.json', '--merge', 'b.json', '--no-open', '--out', 'x.html'])
  assert.equal(a.year, 2026); assert.equal(a.name, 'Sam'); assert.equal(a.private, true); assert.deepEqual(a.merge, ['a.json', 'b.json']); assert.equal(a.open, false); assert.equal(a.out, 'x.html')
  assert.throws(() => parseArgs(['--year', 'soon']), /year/)
  assert.throws(() => parseArgs(['--name']), /needs a value/)
  assert.throws(() => parseArgs(['--name', '--private']), /needs a value/)
  assert.throws(() => parseArgs(['--wat']), /unknown/)
  assert.equal(parseArgs(['--name', 'x'.repeat(50)]).name.length, 24)
})

// regressions from the cold review, 2026-12-02
import { toolName } from '../lib/stats.mjs'
import { playerData } from '../wrapped.mjs'

test('render: $ patterns in a prompt are kept as text, the template is not doubled', () => {
  const tpl = '<script>const DATA = /*__WRAPPED_DATA__*/null</script>'
  for (const text of ["price is $' or $` ok", "echo $'\n' $& $1"]) {
    const html = render({ text }, tpl)
    assert.equal(html.match(/<script>/g).length, 1)
    assert.equal(JSON.parse(html.slice(html.indexOf('= ') + 2, html.lastIndexOf('</script>'))).text, text)
  }
})

test('toolName: mcp plumbing is dropped, plain tools pass through', () => {
  assert.equal(toolName('mcp__claude-in-chrome__javascript_tool'), 'javascript tool')
  assert.equal(toolName('Bash'), 'Bash')
  assert.equal(toolName('mcp__weird'), 'mcp__weird')
})

test('labels: dates are written on the sender machine as plain text', () => {
  const recs = merge([{ prompts: [{ t: Date.parse('2026-03-01T23:30:00Z'), session: 's', project: '/a/b/c', text: 'hi' }], events: [], tools: [], models: [], interrupts: [], sources: {} }])
  const s = computeStats(recs, { year: 2026 })
  assert.equal(s.firstPrompt.day, 'Mar 1')
  assert.equal(s.firstPrompt.clock, '11:30 PM')
  assert.equal(s.busiestDay.label, 'Mar 1')
})

test('--private: leaves no folder name, prompt or word anywhere in the data', () => {
  const recs = merge([{ prompts: [
    { t: Date.parse('2026-03-01T10:00:00Z'), session: 's', project: '/w/acme-secret-client', text: 'acmeword acmeword fix' },
    { t: Date.parse('2026-03-02T10:00:00Z'), session: 's', project: 'C:\\Users\\me', text: 'home stuff' },
  ], events: [], tools: [], models: [], interrupts: [], sources: {} }])
  const s = playerData(computeStats(recs, { year: 2026 }), { private: true })
  const json = JSON.stringify(s)
  assert.ok(!/acme/i.test(json), json)
  for (const p of s.topProjects) assert.match(p.name, /^(project [A-E]|~ home)$/)
  assert.ok(s.topProjects.some(p => p.name === '~ home'))
})

import { clip } from '../lib/stats.mjs'
test('clip: long text ends on a whole word with an ellipsis, short text untouched', () => {
  assert.equal(clip('short one', 120), 'short one')
  const long = 'and I cannot see it apart from having the usb stick plugged in so please fix everything for me today'
  const c = clip(long, 40)
  assert.ok(c.endsWith('…'))
  assert.ok(long.startsWith(c.slice(0, -1)))
  assert.ok(long.charAt(c.length - 1) === ' ' || c.length - 1 === long.length, c)
  assert.equal(clip('x'.repeat(50), 10), 'x'.repeat(10) + '…')
})

// more machines, the claude.ai export, github
import zlib from 'node:zlib'
import { collectClaudeAi, readZipEntry } from '../lib/collect.mjs'
import { summarizeGithub } from '../lib/github.mjs'

function zipOf(name, text, deflate) {
  const raw = Buffer.from(text), data = deflate ? zlib.deflateRawSync(raw) : raw, nm = Buffer.from(name)
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nm.length, 26)
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nm.length, 28); central.writeUInt32LE(0, 42)
  const cdStart = 30 + nm.length + data.length
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + nm.length, 12); end.writeUInt32LE(cdStart, 16)
  return Buffer.concat([local, nm, data, central, nm, end])
}

const CONVS = JSON.stringify([
  { uuid: 'c1', chat_messages: [
    { sender: 'human', text: 'hello from my phone', created_at: '2026-04-01T08:00:00Z' },
    { sender: 'assistant', text: 'hi', created_at: '2026-04-01T08:00:05Z' },
    { sender: 'human', text: '', content: [{ type: 'text', text: 'content blocks only' }], created_at: '2026-04-01T08:03:00Z' },
    { sender: 'human', text: '   ', created_at: '2026-04-01T08:04:00Z' },
    { sender: 'human', text: 'no date' },
  ] },
  { uuid: 'c2', chat_messages: 'not an array' },
])

test('claude.ai export: zip (stored or deflated), folder and json all read the same', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-'))
  fs.writeFileSync(path.join(dir, 'conversations.json'), CONVS)
  fs.writeFileSync(path.join(dir, 'a.zip'), zipOf('conversations.json', CONVS, false))
  fs.writeFileSync(path.join(dir, 'b.zip'), zipOf('data-2026/conversations.json', CONVS, true))
  for (const where of [dir, path.join(dir, 'conversations.json'), path.join(dir, 'a.zip'), path.join(dir, 'b.zip')]) {
    const r = collectClaudeAi(where)
    assert.deepEqual(r.prompts.map(p => p.text), ['hello from my phone', 'content blocks only'], where)
    assert.equal(r.events.length, 4)
    assert.ok(r.prompts.every(p => p.project === 'claude.ai'))
  }
})

test('claude.ai export: missing, broken or wrong files give nothing, not a crash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-'))
  fs.writeFileSync(path.join(dir, 'bad.json'), '{oops')
  fs.writeFileSync(path.join(dir, 'obj.json'), '{"a":1}')
  fs.writeFileSync(path.join(dir, 'bad.zip'), 'not a zip at all')
  for (const f of ['bad.json', 'obj.json', 'bad.zip', 'missing.zip']) assert.equal(collectClaudeAi(path.join(dir, f)).prompts.length, 0, f)
  assert.throws(() => readZipEntry(zipOf('other.json', '[]', false), 'conversations.json'), /not in the zip/)
})

test('merge: the same machine sent twice counts once, parallel tool calls stay separate', () => {
  const r = {
    prompts: [{ t: 1, session: 's', text: 'a' }], events: [{ t: 1, session: 's' }, { t: 2, session: 's' }],
    tools: [{ t: 5, id: 'tu1', name: 'Read' }, { t: 5, id: 'tu2', name: 'Read' }], models: [{ t: 5, model: 'm', out: 3 }], interrupts: [], sources: {},
  }
  const m = merge([r, JSON.parse(JSON.stringify(r))])
  assert.equal(m.prompts.length, 1); assert.equal(m.events.length, 2); assert.equal(m.tools.length, 2); assert.equal(m.models.length, 1)
})

test('github: summary counts the year and never names a private repo', () => {
  const days = [{ date: '2026-01-01', contributionCount: 2 }, { date: '2026-01-02', contributionCount: 5 }, { date: '2026-01-03', contributionCount: 0 }, { date: '2026-03-01', contributionCount: 1 }]
  const s = summarizeGithub({ data: { viewer: { login: 'me', contributionsCollection: {
    totalCommitContributions: 7, totalPullRequestContributions: 1, restrictedContributionsCount: 3,
    contributionCalendar: { totalContributions: 8, weeks: [{ contributionDays: days }] },
    commitContributionsByRepository: [{ repository: { name: 'secret-client', isPrivate: true }, contributions: { totalCount: 9 } }, { repository: { name: 'open', isPrivate: false }, contributions: { totalCount: 4 } }],
  } } } })
  assert.equal(s.total, 8); assert.equal(s.activeDays, 3); assert.equal(s.streak, 2)
  assert.deepEqual(s.best, { date: '2026-01-02', count: 5 })
  assert.equal(s.months[0], 7); assert.equal(s.months[2], 1)
  assert.deepEqual(s.topRepos, [{ name: 'open', commits: 4 }])
  assert.equal(summarizeGithub({}), null)
  assert.equal(summarizeGithub({ errors: [{}] }), null)
})

// other machines' counts folded into this one
import { applyTotals } from '../lib/totals.mjs'
import { aggregate } from '../aggregate.mjs'

function localStats() {
  const t0 = new Date(2026, 10, 1, 10).getTime()
  const r = { prompts: [{ t: t0, session: 's', project: '/home/me/app', text: 'fix it please' }, { t: t0 + 60000, session: 's', project: '/home/me/app', text: 'shit still broken' }], events: [{ t: t0, session: 's' }, { t: t0 + 60000, session: 's' }], tools: [], models: [], interrupts: [], sources: {} }
  return computeStats(r, { year: 2026 })
}

// another machine, as aggregate.mjs writes it and readTotals reads it back
const otherMachine = (host, rows) => JSON.parse(JSON.stringify(aggregate(rows.map(([display, t, project = '/home/me/app', sessionId = 'o1']) => JSON.stringify({ display, timestamp: t, project, sessionId })), { year: 2026, host })))

test('totals: days on two machines count once, busiest day adds both, streak runs across machines', () => {
  const s = localStats()
  const d = (day, h) => new Date(2026, 10, day, h).getTime()
  applyTotals(s, [otherMachine('mac', [['one', d(1, 12)], ['two', d(1, 12) + 60000], ['three', d(1, 12) + 120000], ['four', d(2, 9)], ['five', d(2, 9) + 60000]])])
  assert.equal(s.prompts, 7)
  assert.equal(s.words, 6 + 5)
  assert.equal(s.avgWords, 2)
  assert.equal(s.activeDays, 2)
  assert.equal(s.streak, 2)
  assert.equal(s.busiestDay.prompts, 5)
  assert.equal(s.busiestDay.label, 'Nov 1')
  assert.equal(s.months[10], 7)
  assert.equal(s.hours[12], 3)
  assert.equal(s.minutes, 2 + 3 + 2)
  assert.equal(s.sessions, 1 + 2)
  assert.deepEqual(s.topProjects.map(p => [p.name, p.prompts]), [['app', 7]])
  assert.ok(!JSON.stringify(s).includes('_days'))
})

test('totals: this machine is never counted twice, an earlier first prompt elsewhere comes through without text', () => {
  const s = localStats()
  const before = { prompts: s.prompts, minutes: s.minutes, words: s.words, sessions: s.sessions, swears: s.mouth.swears, activeDays: s.activeDays }
  const t0 = new Date(2026, 10, 1, 10).getTime()
  const self = { ...otherMachine('me', [['fix it please', t0, '/home/me/app', 's'], ['shit still broken', t0 + 60000, '/home/me/app', 's']]), local: true }
  applyTotals(s, [self])
  assert.deepEqual({ prompts: s.prompts, minutes: s.minutes, words: s.words, sessions: s.sessions, swears: s.mouth.swears, activeDays: s.activeDays }, before)
  const first = new Date(2026, 3, 4, 19, 19).getTime()
  applyTotals(s, [self, otherMachine('mac', [['hello there', first, '/x/atlas']])])
  assert.equal(s.prompts, 3)
  assert.equal(s.minutes, before.minutes + 1)
  assert.equal(s.firstPrompt.day, 'Apr 4'); assert.equal(s.firstPrompt.clock, '7:19 PM')
  assert.equal(s.firstPrompt.text, ''); assert.equal(s.firstPrompt.project, 'atlas')
  assert.equal(applyTotals(s, []), s)
})

test('totals: projects add up over every project, not only this machine top five', () => {
  const t0 = new Date(2026, 10, 1, 10).getTime()
  const prompts = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap((p, i) => Array.from({ length: 6 - i }, (_, k) => ({ t: t0 + (i * 10 + k) * 60000, session: 's', project: '/w/' + p, text: 'go' })))
  const s = computeStats({ prompts, events: prompts, tools: [], models: [], interrupts: [], sources: {} }, { year: 2026 })
  assert.ok(!s.topProjects.some(p => p.name === 'f'))
  applyTotals(s, [otherMachine('mac', Array.from({ length: 9 }, (_, k) => ['go', t0 + k * 60000, '/w/f']))])
  assert.deepEqual(s.topProjects[0], { rank: 1, name: 'f', prompts: 10, share: 10 / 30 })
  assert.equal(s.projectsCount, 6)
})

test('aggregate: counts only, slash commands apart, other years and junk skipped', () => {
  const at = (m, d, h) => new Date(2026, m, d, h).getTime()
  const lines = [
    JSON.stringify({ display: 'fix the fucking thing please', timestamp: at(0, 5, 23), project: '/home/sam/app', sessionId: 'a' }),
    JSON.stringify({ display: 'thanks', timestamp: at(0, 5, 23) + 120000, project: '/home/sam/app', sessionId: 'a' }),
    JSON.stringify({ display: '/model', timestamp: at(0, 5, 23), project: '/home/sam/app' }),
    JSON.stringify({ display: 'old', timestamp: new Date(2025, 5, 1).getTime() }),
    '{torn', '',
    JSON.stringify({ display: 'home', timestamp: at(1, 1, 9), project: 'C:\\Windows\\System32', sessionId: 'b' }),
  ]
  const a = aggregate(lines, { year: 2026, host: 'h' })
  assert.equal(a.prompts, 3); assert.equal(a.slash, 1)
  assert.deepEqual(a.days, { '2026-01-05': 2, '2026-02-01': 1 })
  assert.equal(a.hours[23], 2)
  assert.deepEqual(a.projects, { app: 2, '~ home': 1 })
  assert.equal(a.swears, 1); assert.equal(a.please, 1); assert.equal(a.thanks, 1)
  assert.equal(a.sessions, 2); assert.equal(a.minutes, 3 + 1)
  assert.ok(!JSON.stringify(a).includes('fucking thing'))
})

test('github orgs: commits summed per page, big repos included, empty or failing repos skipped, biggest org first', async () => {
  const { orgWork } = await import('../lib/github.mjs')
  const run = args => {
    const url = args[1]
    if (url === 'user/orgs') return JSON.stringify([[{ login: 'crew' }, { login: 'quiet' }]])
    if (url === 'orgs/crew') return 'https://avatars.example/crew.png'
    if (url.startsWith('orgs/crew/')) return JSON.stringify([[{ name: 'big', pushed_at: '2026-05-01' }, { name: 'small', pushed_at: '2026-02-01' }, { name: 'old', pushed_at: '2024-01-01' }, { name: 'broken', pushed_at: '2026-03-01' }]])
    if (url.startsWith('orgs/quiet/')) return JSON.stringify([[{ name: 'none', pushed_at: '2026-01-02' }]])
    if (url.startsWith('repos/crew/big/')) return '100\n100\n100\n17\n'
    if (url.startsWith('repos/crew/small/')) return '3\n'
    if (url.startsWith('repos/crew/broken/')) throw new Error('409 empty repo')
    if (url.startsWith('repos/quiet/none/')) return '0\n'
    throw new Error('unexpected ' + url)
  }
  const out = orgWork('me', 2026, run)
  assert.deepEqual(out, [{ name: 'crew', avatar: 'https://avatars.example/crew.png', commits: 320, repos: [{ name: 'big', commits: 317 }, { name: 'small', commits: 3 }] }])
  assert.deepEqual(orgWork('me', 2026, () => { throw new Error('logged out') }), [])
})

test('github lines: own and org repos summed, a repo still computing is asked again, no access is skipped', async () => {
  const { linesAdded } = await import('../lib/github.mjs')
  let asked = 0
  const run = args => {
    const url = args[1]
    if (url.startsWith('user/repos')) return JSON.stringify([[{ full_name: 'me/a', pushed_at: '2026-02-01', fork: false }, { full_name: 'me/fork', pushed_at: '2026-02-01', fork: true }, { full_name: 'me/old', pushed_at: '2025-02-01', fork: false }]])
    if (url === 'repos/me/a/stats/contributors') return '1000\n'
    if (url === 'repos/crew/big/stats/contributors') { asked++; return asked < 2 ? '' : '500\n' }
    if (url === 'repos/crew/locked/stats/contributors') throw new Error('404')
    throw new Error('unexpected ' + url)
  }
  const orgs = [{ name: 'crew', repos: [{ name: 'big' }, { name: 'locked' }] }]
  assert.equal(linesAdded('me', 2026, run, orgs, () => {}), 1500)
  assert.equal(linesAdded('me', 2026, () => { throw new Error('offline') }, [], () => {}), 0)
})

test('github first claude commit: matched on the trailer email, earliest hit labelled with its tool, none or failure is null', async () => {
  const { firstClaudeCommit } = await import('../lib/github.mjs')
  const asked = []
  const hit = JSON.stringify([{ repository: { name: 'side-project', isPrivate: false }, commit: { committer: { date: '2026-03-15T12:00:00Z' } } }])
  assert.deepEqual(firstClaudeCommit('me', 2026, args => { asked.push(args[2]); return hit }), { date: '2026-03-15T12:00:00Z', label: 'Mar 15', repo: 'side-project', via: 'claude' })
  assert.deepEqual(asked, ['"noreply@anthropic.com"', '"cursoragent@cursor.com"'])
  assert.equal(firstClaudeCommit('me', 2026, () => '[]'), null)
  assert.equal(firstClaudeCommit('me', 2026, () => { throw new Error('rate limit') }), null)
})

test('cli: --top pins up to five names', () => {
  assert.deepEqual(parseArgs(['--top', 'a, b ,c']).top, ['a', 'b', 'c'])
  assert.equal(parseArgs(['--top', '1,2,3,4,5,6']).top.length, 5)
  assert.throws(() => parseArgs(['--top', ' , ']), /needs names/)
})

test('typos: only words that are never english, counted per word, merged across machines', async () => {
  const { countTypos } = await import('../lib/stats.mjs')
  assert.deepEqual(countTypos('jsut psuh it, JSUT do it. the just push adn'), { jsut: 2, psuh: 1, adn: 1 })
  assert.deepEqual(countTypos(''), {})
  const s = localStats()
  const t = new Date(2026, 10, 3, 10).getTime()
  applyTotals(s, [otherMachine('mac', [['jsut jsut jsut', t]]), otherMachine('lap', [['jsut psuh', t], ['jsut', t + 60000]])])
  assert.deepEqual(s.mouth.typos, { jsut: 5, psuh: 1 })
})

test('github first commit: a cursor co-author earlier than claude wins', async () => {
  const { firstClaudeCommit } = await import('../lib/github.mjs')
  const at = (repo, date) => JSON.stringify([{ repository: { name: repo }, commit: { committer: { date } } }])
  const run = args => args[2].includes('cursor') ? at('side-project', '2026-02-08T13:48:09+02:00') : at('later', '2026-03-15T12:00:00Z')
  assert.equal(firstClaudeCommit('me', 2026, run).label, 'Feb 8')
  const onlyClaude = args => { if (args[2].includes('cursor')) throw new Error('rate limit'); return at('later', '2026-03-15T12:00:00Z') }
  assert.equal(firstClaudeCommit('me', 2026, onlyClaude).label, 'Mar 15')
})

test('cli: --totals is repeatable, the default output lands where you run it, not in the skill', () => {
  const a = parseArgs(['--totals', 'a.json', '--totals', 'b.totals.json'])
  assert.deepEqual(a.totals, ['a.json', 'b.totals.json'])
  assert.equal(a.out, '')
  assert.throws(() => parseArgs(['--totals']), /needs a value/)
})

test('totals files: only what aggregate.mjs printed, adding up, each machine once. forged numbers are refused', async () => {
  const { readTotals, loadTotals } = await import('../wrapped.mjs')
  const { aggregate } = await import('../aggregate.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wrapped-totals-'))
  const put = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body)); return f }
  const at = (d, h) => Date.UTC(2026, 2, d, h)
  const real = aggregate([1, 2, 3].map(d => JSON.stringify({ display: 'jsut ship it', timestamp: at(d, 12), project: '/x/app', sessionId: 's' + d })), { year: 2026, host: 'lap' })
  const ok = readTotals(put('lap.json', { ...real, extra: { outputTokens: 9e9 }, streak: 300, activeDays: 365, busiest: { date: '2026-01-01', prompts: 9999 }, longestSessionMinutes: 99999 }))
  assert.equal(ok.prompts, 3)
  for (const k of ['extra', 'streak', 'activeDays', 'busiest', 'longestSessionMinutes']) assert.equal(ok[k], undefined, k)
  const forged = [
    ['hand.json', { prompts: 5000 }],
    ['neg.json', { ...real, prompts: -1 }],
    ['float.json', { ...real, prompts: 1.5 }],
    ['inflated.json', { ...real, prompts: 3000 }],
    ['days.json', { ...real, days: { ...real.days, '2026-03-04': 1 } }],
    ['typo.json', { ...real, typos: { jsut: 1998, banana: 4 } }],
    ['hours.json', { ...real, hours: [3] }],
    ['year.json', { ...real, days: { '2025-03-01': 3 } }],
    ['sessions.json', { ...real, sessions: 40 }],
  ]
  for (const [name, body] of forged) assert.throws(() => readTotals(put(name, body)), /not an aggregate/, name)
  assert.throws(() => readTotals(put('bad.json', '{nope')), /not readable/)
  assert.throws(() => readTotals(path.join(dir, 'missing.json')), /not readable/)
  const a = put('a.json', real), b = put('b.json', real)
  assert.throws(() => loadTotals([a, b]), /each machine counts once/)
  assert.equal(loadTotals([a])[0].name, 'a')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('aggregate.mjs output passes readTotals as is', async () => {
  const { aggregate } = await import('../aggregate.mjs')
  const { readTotals } = await import('../wrapped.mjs')
  const t = aggregate([JSON.stringify({ display: 'jsut fix it', timestamp: Date.UTC(2026, 2, 1, 12), project: '/x/app', sessionId: 's' })], { year: 2026, host: 'box' })
  const f = path.join(os.tmpdir(), `agg-${process.pid}.json`)
  fs.writeFileSync(f, JSON.stringify(t))
  assert.equal(readTotals(f).prompts, 1)
  assert.deepEqual(readTotals(f).typos, { jsut: 1 })
  fs.rmSync(f)
})

test('totals files: a utf-16 file from a windows powershell redirect reads the same as utf-8', async () => {
  const { readTotals } = await import('../wrapped.mjs')
  const { aggregate } = await import('../aggregate.mjs')
  const t = aggregate([JSON.stringify({ display: 'hi', timestamp: Date.UTC(2026, 4, 1, 12), project: '/x/app', sessionId: 's' })], { year: 2026, host: 'win' })
  const f = path.join(os.tmpdir(), `agg16-${process.pid}.json`)
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(t) + '\r\n', 'utf16le')]))
  assert.equal(readTotals(f).prompts, 1)
  fs.writeFileSync(f, '\uFEFF' + JSON.stringify(t))
  assert.equal(readTotals(f).host, 'win')
  fs.rmSync(f)
})

// regressions from the second cold review: numbers must be what the person did, counted once
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fromHistory } from '../lib/collect.mjs'
const AGGREGATE = fileURLToPath(new URL('../aggregate.mjs', import.meta.url))

test('collect: compact summaries, agent turns and scripted runs are not prompts and add no words, swears or typos', () => {
  const summary = 'This session is being continued from a previous conversation. the user said fuck this, jsut push it, teh build ' + 'word '.repeat(500)
  const dir = fixture({
    'projects/a/s1.jsonl': [
      user('2026-03-01T10:00:00Z', 'ship the login'),
      user('2026-03-01T10:05:00Z', summary, { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
      user('2026-03-01T10:06:00Z', 'summary without the prefix fuck', { isCompactSummary: true }),
      user('2026-03-01T10:07:00Z', 'only visible in the transcript fuck', { isVisibleInTranscriptOnly: true }),
      user('2026-03-01T10:08:00Z', 'a peer agent wrote this fuck', { turnOrigin: 'peer' }),
      user('2026-03-01T10:09:00Z', 'a script sent this fuck', { promptSource: 'sdk', turnOrigin: 'sdk' }),
      user('2026-03-01T10:10:00Z', '<command-message>cook</command-message>\n<command-name>/cook</command-name>'),
      user('2026-03-01T10:11:00Z', 'queued while busy', { promptSource: 'queued', turnOrigin: 'human', origin: { kind: 'human' } }),
    ],
  })
  const r = collect(dir)
  assert.deepEqual(r.prompts.map(p => p.text), ['ship the login', 'queued while busy'])
  assert.equal(r.slash.length, 1)
  const s = computeStats(r, { year: 2026 })
  assert.equal(s.words, 6)
  assert.equal(s.mouth.swears, 0)
  assert.deepEqual(s.mouth.typos, {})
  assert.equal(aggregate(r, { year: 2026 }).slash, 1)
})

test('collect: a history line without a session id is the transcript prompt it matches, not a second one', () => {
  const t = Date.parse('2026-03-01T10:00:00Z')
  const dir = fixture({
    'projects/a/s1.jsonl': [user('2026-03-01T10:00:00Z', 'fix the login'), user('2026-03-01T10:01:00Z', 'and the logout')],
    'history.jsonl': [
      { display: 'fix the login', timestamp: t + 40, project: '/home/me/code/alpha' },
      { display: 'and the logout', timestamp: t + 60000 + 3, project: '/home/me/code/alpha' },
      // the same words typed again much later, or other words in the same second, are real prompts
      { display: 'fix the login', timestamp: t + 3600000, project: '/home/me/code/alpha' },
      { display: 'something else', timestamp: t + 10, project: '/home/me/code/alpha' },
    ],
  })
  const r = collect(dir)
  assert.deepEqual(r.prompts.map(p => p.text).sort(), ['and the logout', 'fix the login', 'fix the login', 'something else'])
  assert.equal(r.sources.history, 2)
})

test('collect and aggregate: a json line that is null, a number, a string or an array is skipped, not a crash', () => {
  const junk = ['null', '42', '"text"', '[1,2]', 'true']
  const good = { display: 'still here', timestamp: Date.parse('2026-03-01T10:00:00Z'), project: '/x/app', sessionId: 'h' }
  const dir = fixture({ 'projects/a/s1.jsonl': [...junk, user('2026-03-01T09:00:00Z', 'kept')], 'history.jsonl': [...junk, good] })
  assert.deepEqual(collect(dir).prompts.map(p => p.text).sort(), ['kept', 'still here'])
  assert.equal(aggregate([...junk, JSON.stringify(good)], { year: 2026 }).prompts, 1)
})

test('aggregate and the video count the same numbers from the same logs', () => {
  const T = '2026-06-0'
  const other = (t, text, sessionId, extra = {}) => user(t, text, { sessionId, cwd: '/home/me/code/beta', ...extra })
  const dir = fixture({
    'projects/a/s1.jsonl': [
      user(`${T}1T09:00:00Z`, 'please fix the café-ąčę page, its bs'),
      bot(`${T}1T09:05:00Z`, ['Bash']),
      user(`${T}1T09:20:00Z`, "don't break it, jsut ship it. thanks"),
      user(`${T}1T09:30:00Z`, 'summary fuck', { isCompactSummary: true }),
      user(`${T}2T21:00:00Z`, 'back the next evening, wtf teh tests'),
    ],
    'projects/b/s2.jsonl': [other(`${T}1T09:10:00Z`, 'second window at the same time pls', 's2'), other(`${T}1T09:25:00Z`, 'thx', 's2')],
    'history.jsonl': [
      { display: 'old session, transcript gone. damn', timestamp: Date.parse(`${T}3T08:00:00Z`), project: '/home/me/code/gamma', sessionId: 'gone' },
      { display: 'no id here', timestamp: Date.parse(`${T}4T08:00:00Z`), project: '/home/me/code/gamma' },
      { display: 'no id, four hours on', timestamp: Date.parse(`${T}4T12:00:00Z`), project: '/home/me/code/gamma' },
      { display: '/model', timestamp: Date.parse(`${T}4T12:01:00Z`), project: '/home/me/code/gamma' },
    ],
  })
  const r = collect(dir)
  const s = computeStats(r, { year: 2026 })
  const a = aggregate(r, { year: 2026, host: 'h' })
  const cli = spawnSync(process.execPath, [AGGREGATE, '2026', '--claude-dir', dir], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } })
  assert.equal(cli.status, 0, cli.stderr)
  const fromCli = JSON.parse(cli.stdout)
  for (const x of [a, fromCli]) {
    assert.equal(x.prompts, s.prompts)
    assert.equal(x.words, s.words)
    assert.equal(x.sessions, s.sessions)
    assert.equal(x.minutes, s.minutes)
    assert.equal(x.swears, s.mouth.swears)
    assert.equal(x.please, s.mouth.please)
    assert.equal(x.thanks, s.mouth.thanks)
    assert.deepEqual(x.typos, s.mouth.typos)
    assert.deepEqual(x.hours, s.hours)
    assert.equal(Object.keys(x.days).length, s.activeDays)
    assert.deepEqual(Object.keys(x.projects).sort(), s.topProjects.map(p => p.name).sort())
  }
  // and the numbers are the real ones
  assert.equal(s.prompts, 8)
  // s1 twice (a day apart), s2, gone, the project without ids split at the 4 hour gap
  assert.equal(s.sessions, 6)
  // wtf and damn. not bs, not the compact summary
  assert.equal(s.mouth.swears, 2)
  // 09:00 to 09:30 across both windows once (the compaction is claude working), then four lone prompts
  assert.equal(s.minutes, 31 + 1 + 1 + 1 + 1)
  assert.equal(a.slash, 1)
})

test('aggregate --out writes utf-8 itself, stdout escapes non ascii so a redirect cannot mangle it', () => {
  const dir = fixture({ 'projects/a/s1.jsonl': [user('2026-03-01T10:00:00Z', 'hi', { cwd: '/home/me/café-ąčę' })] })
  const out = path.join(dir, 'me.totals.json')
  const run = args => spawnSync(process.execPath, [AGGREGATE, '2026', '--claude-dir', dir, ...args], { encoding: 'utf8' })
  const w = run(['--out', out])
  assert.equal(w.status, 0, w.stderr)
  assert.equal(w.stdout, '')
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(out, 'utf8')).projects), ['café-ąčę'])
  const p = run([])
  assert.match(p.stdout, /^[\x00-\x7f]*$/)
  assert.deepEqual(Object.keys(JSON.parse(p.stdout).projects), ['café-ąčę'])
  // read back in any single byte code page, the escaped json is still the same
  assert.deepEqual(JSON.parse(Buffer.from(p.stdout, 'utf8').toString('latin1')), JSON.parse(p.stdout))
  assert.notEqual(run(['--out']).status, 0)
  assert.notEqual(run(['--wat']).status, 0)
})

test('aggregate: history lines alone count the same as the records collect builds from them', () => {
  const lines = [
    JSON.stringify({ display: 'one two three', timestamp: Date.UTC(2026, 0, 1, 9), project: '/x/app', sessionId: 'a' }),
    JSON.stringify({ display: 'four', timestamp: Date.UTC(2026, 0, 1, 9, 5), project: '/x/app', sessionId: 'b' }),
  ]
  assert.deepEqual(aggregate(lines, { year: 2026, host: 'h' }), aggregate(fromHistory(lines), { year: 2026, host: 'h' }))
  // two sessions five minutes apart are six minutes of one person, not two separate minutes
  assert.equal(aggregate(lines, { year: 2026, host: 'h' }).minutes, 6)
})

// work, tokens and habits: topModels, price, type, receipts, clock. every number is what the logs prove
import { tallyWork, medianOf, personType, peakClock, topModelsOf, priceOf, receiptsOf, TYPES, saysWrong } from '../lib/stats.mjs'
import { isGitCommit, usageOf } from '../lib/collect.mjs'
import { costOf, modelName, PRICES_DATE } from '../lib/prices.mjs'

// one billed answer, as claude code writes it: one line per content block, the same id and usage on each
const usage = (o = {}) => ({ input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0, ...o })
const answer = (t, id, model, u, blocks = [{ type: 'text', text: 'ok' }], extra = {}) => blocks.map(b => ({ type: 'assistant', timestamp: at(t), sessionId: 's1', requestId: 'req_' + id, message: { id, model, usage: u, content: [b] }, ...extra }))
const MT = 1e6

test('usage: a streamed answer written as several lines is billed once, by message id or request id', () => {
  const u = usage({ input_tokens: 10, cache_read_input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 } })
  const noId = answer('2026-03-01T10:00:20Z', undefined, 'claude-opus-5-5', usage({ output_tokens: 7 }), [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]).map(x => ({ ...x, requestId: 'req_same' }))
  const dir = fixture({
    'projects/a/s1.jsonl': [
      user('2026-03-01T10:00:00Z', 'go'),
      ...answer('2026-03-01T10:00:10Z', 'msg_1', 'claude-opus-5-5', u, [{ type: 'thinking' }, { type: 'text', text: 'x' }, { type: 'tool_use', id: 'tu1', name: 'Edit', input: {} }]),
      ...noId,
      // no usage at all, a synthetic turn and an api error bill nothing
      { type: 'assistant', timestamp: at('2026-03-01T10:00:30Z'), sessionId: 's1', message: { id: 'msg_x', model: 'claude-opus-5-5', content: [] } },
      ...answer('2026-03-01T10:00:40Z', 'msg_s', '<synthetic>', usage({ output_tokens: 99 })),
      ...answer('2026-03-01T10:00:50Z', 'msg_e', 'claude-opus-5-5', usage({ output_tokens: 99 }), undefined, { isApiErrorMessage: true }),
    ],
    // the same answer seen again from an agent transcript is still one bill
    'projects/a/s1/subagents/agent-1.jsonl': answer('2026-03-01T10:00:10Z', 'msg_1', 'claude-opus-5-5', u),
  })
  const r = collect(dir)
  assert.equal(r.usage.length, 2)
  assert.deepEqual(r.usage.find(x => x.id === 'msg_1'), { t: Date.parse('2026-03-01T10:00:10Z'), id: 'msg_1', session: 's1', model: 'claude-opus-5-5', speed: 'standard', input: 10, write5m: 100, write1h: 200, read: 1000, output: 500 })
  assert.equal(r.usage.find(x => x.id === 'req_same').output, 7)
  // merging the same machine twice adds nothing
  assert.equal(merge([r, r]).usage.length, 2)
  const s = computeStats(r, { year: 2026 })
  assert.deepEqual(s.topModels, [{ id: 'claude-opus-5-5', name: 'Opus 5.5', share: 1 }])
})

test('usage: every token type read, the old single cache write field when the split is missing, junk is zero', () => {
  assert.deepEqual(usageOf(usage({ input_tokens: 1, cache_creation_input_tokens: 40, cache_read_input_tokens: 3, output_tokens: 4 })), { input: 1, write5m: 40, write1h: 0, read: 3, output: 4 })
  assert.deepEqual(usageOf({ input_tokens: -5, output_tokens: 'many', cache_read_input_tokens: 2.9, cache_creation: { ephemeral_1h_input_tokens: 6 }, cache_creation_input_tokens: 6 }), { input: 0, write5m: 0, write1h: 6, read: 2, output: 0 })
  assert.equal(usageOf(null), null)
  assert.equal(usageOf('x'), null)
})

test('topModels: top three named models by output tokens, shares of all output, an unknown id never listed but counted', () => {
  const tk = (output) => ({ input: 0, write5m: 0, write1h: 0, read: 0, output })
  const m = topModelsOf({ 'claude-opus-5-5': tk(500), 'claude-opus-5-5|fast': tk(100), 'acme-model-9': tk(200), 'claude-fable-5-2': tk(150), 'claude-haiku-4-5-20251001': tk(50), 'claude-sonnet-5-5': tk(0) })
  assert.deepEqual(m.map(x => [x.id, x.name]), [['claude-opus-5-5', 'Opus 5.5'], ['claude-fable-5-2', 'Fable 5.2'], ['claude-haiku-4-5', 'Haiku 4.5']])
  // the unknown id's 200 still sits in the total, so the shares are of everything written
  assert.equal(m[0].share, 600 / 1000)
  assert.equal(m[1].share, 150 / 1000)
  assert.deepEqual(topModelsOf({ 'acme-model-9': tk(500) }), [])
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5')
  assert.equal(modelName('claude-opus-4-6[1m]'), 'Opus 4.6')
  assert.equal(modelName('claude-opus-9'), 'claude-opus-9')
  assert.deepEqual(topModelsOf({}), [])
  assert.deepEqual(topModelsOf({ 'claude-opus-5-5': tk(0) }), [])
})

test('price: each token type at its own list price, cache writes 5 min and 1 hour apart, floored to whole dollars', () => {
  // opus 5.5: 4 in, 5 write 5m, 8 write 1h, 0.20 read, 20 out
  const tokens = { 'claude-opus-5-5': { input: 1 * MT, write5m: 2 * MT, write1h: 1 * MT, read: 10 * MT, output: 1 * MT } }
  assert.equal(costOf(tokens).usd, 4 + 10 + 8 + 2 + 20)
  const p = priceOf(tokens, 5)
  assert.deepEqual(p, { usd: 44, perDay: 8, date: PRICES_DATE, unpriced: [] })
  // 0.99 dollars is 0, never 1
  assert.equal(priceOf({ 'claude-opus-5-5': { input: 0, write5m: 0, write1h: 0, read: 0, output: 49500 } }, 1).usd, 0)
  // zero active days: no division by zero
  assert.equal(priceOf(tokens, 0).perDay, 0)
  // an unknown model is named and adds nothing
  const u = priceOf({ ...tokens, 'acme-model-9': { input: MT, write5m: 0, write1h: 0, read: 0, output: MT } }, 1)
  assert.equal(u.usd, 44); assert.deepEqual(u.unpriced, ['acme-model-9'])
  // fast mode doubles every type on the models that list it, a model without a fast price is unpriced
  assert.equal(costOf({ 'claude-opus-5-5|fast': { input: MT, write5m: 0, write1h: 0, read: 0, output: MT } }).usd, 8 + 40)
  assert.deepEqual(costOf({ 'claude-haiku-4-5|fast': { input: MT, write5m: 0, write1h: 0, read: 0, output: 0 } }).unpriced, ['claude-haiku-4-5'])
  // a dated snapshot is priced as its model
  assert.equal(costOf({ 'claude-haiku-4-5-20251001': { input: MT, write5m: 0, write1h: 0, read: 0, output: 0 } }).usd, 1)
  assert.deepEqual(priceOf({}, 3), { usd: 0, perDay: 0, date: PRICES_DATE, unpriced: [] })
})

test('price: a haiku 5.5 request over 100,000 prompt tokens bills at the long prices, counting cache reads and writes', () => {
  const short = { t: 1, model: 'claude-haiku-5-5', speed: 'standard', input: 1000, write5m: 0, write1h: 0, read: 99000, output: MT }
  const long = { ...short, read: 99001 }
  assert.deepEqual(Object.keys(tallyWork([], [short], []).tokens), ['claude-haiku-5-5'])
  assert.deepEqual(Object.keys(tallyWork([], [long], []).tokens), ['claude-haiku-5-5|long'])
  // output: 0.50 short, 2.50 long
  assert.ok(Math.abs(costOf(tallyWork([], [short], []).tokens).usd - (1000 * 0.1 + 99000 * 0.01 + MT * 0.5) / MT) < 1e-9)
  assert.ok(Math.abs(costOf(tallyWork([], [long], []).tokens).usd - (1000 * 0.5 + 99001 * 0.05 + MT * 2.5) / MT) < 1e-9)
  // opus has one price at any length
  assert.deepEqual(Object.keys(tallyWork([], [{ ...long, model: 'claude-opus-5-5' }], []).tokens), ['claude-opus-5-5'])
})

test('type: all sixteen reachable, each a name and a line, the thresholds on the boundary', () => {
  const seen = new Set()
  for (const edit of [1, 0]) for (const agents of [16, 0]) for (const nightShare of [0.3, 0.29]) for (const medianWords of [25, 24]) {
    const t = personType({ edit, read: 3, agents, sessions: 16, nightShare, medianWords })
    seen.add(t.letters)
    assert.equal(t.name, TYPES[t.letters][0]); assert.equal(t.line, TYPES[t.letters][1])
  }
  assert.equal(seen.size, 16)
  assert.equal(new Set(Object.values(TYPES).map(x => x[0])).size, 16)
  for (const [name, line] of Object.values(TYPES)) { assert.ok(name && line.length <= 70, name); assert.ok(!(name + line).includes(String.fromCharCode(0x2014))) }
  // a quarter of edits plus reads builds, just under reads
  assert.equal(personType({ edit: 1, read: 3, agents: 0, sessions: 1, nightShare: 0, medianWords: 0 }).letters[0], 'B')
  assert.equal(personType({ edit: 1, read: 4, agents: 0, sessions: 1, nightShare: 0, medianWords: 0 }).letters[0], 'R')
  // no tools and no sessions at all: reader and solo, nothing invented
  assert.equal(personType({ edit: 0, read: 0, agents: 0, sessions: 0, nightShare: 0, medianWords: 0 }).letters, 'RSDQ')
  assert.equal(personType({ edit: 0, read: 0, agents: 15, sessions: 16, nightShare: 0, medianWords: 0 }).letters[1], 'S')
})

test('median words: the lower middle prompt, from a histogram that adds across machines', () => {
  assert.equal(medianOf({}), 0)
  assert.equal(medianOf({ 7: 1 }), 7)
  assert.equal(medianOf({ 3: 1, 40: 1 }), 3)
  assert.equal(medianOf({ 3: 1, 40: 2 }), 40)
  assert.equal(medianOf({ 200: 5, 1: 4 }), 200)
})

test('clock: the busiest four hours, wrapping midnight, a tie to the window centered on the prompts then the earliest, night by share', () => {
  const h = (map) => Array.from({ length: 24 }, (_, i) => map[i] || 0)
  assert.deepEqual(peakClock(h({ 23: 5, 0: 5, 1: 5, 2: 5 })), { label: 'Night Builder', peak: [23, 3], nightPct: 0 })
  // 8 and 9 fit in three windows, the one with them in the middle wins
  assert.deepEqual(peakClock(h({ 8: 3, 9: 3 })), { label: 'Morning Builder', peak: [7, 11], nightPct: 0 })
  // 14 sits equally close to the center of 12-16 and 13-17: the earlier one
  assert.deepEqual(peakClock(h({ 14: 9 })), { label: 'Afternoon Builder', peak: [12, 16], nightPct: 0 })
  assert.equal(peakClock(h({ 19: 9, 20: 9, 21: 9, 22: 9 })).label, 'Evening Builder')
  assert.deepEqual(peakClock(h({})), { label: 'Night Builder', peak: [0, 4], nightPct: 0 })
  // 30% or more of prompts at night is a night builder whatever the peak, the percent floored
  assert.deepEqual(peakClock(h({ 14: 9 }), 0.3), { label: 'Night Builder', peak: [12, 16], nightPct: 30 })
  assert.deepEqual(peakClock(h({ 14: 9 }), 0.299), { label: 'Afternoon Builder', peak: [12, 16], nightPct: 29 })
})

test('commits: a bash call that runs git commit counts, never a message, never git log or commit-tree', () => {
  for (const c of ['git commit -m "x"', 'cd app && git commit -am wip', 'git -C "my dir" commit', 'git -c user.name=x commit --amend', 'git add .; git commit']) assert.ok(isGitCommit(c), c)
  for (const c of ['echo git commit', 'git commit-tree abc', 'git log --grep commit', 'gh pr create', null, 42]) assert.ok(!isGitCommit(c), String(c))
  const dir = fixture({
    'projects/a/s1.jsonl': [
      user('2026-03-01T10:00:00Z', 'ship it'),
      ...answer('2026-03-01T10:00:10Z', 'm1', 'claude-opus-5-5', usage(), [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'git commit -m "secret plan"' } }]),
      ...answer('2026-03-01T10:00:20Z', 'm2', 'claude-opus-5-5', usage(), [{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'git log' } }]),
    ],
  })
  const r = collect(dir)
  assert.equal(r.tools.filter(t => t.commit).length, 1)
  assert.ok(!JSON.stringify(r.tools).includes('secret plan'))
})

test('wrong: a fixed list of phrases, one per prompt, curly quotes too, never inside another word', () => {
  assert.ok(saysWrong('That’s wrong, try again'))
  assert.ok(saysWrong('nope. still broken'))
  // a bug report is not telling claude it was wrong
  for (const x of ["it doesn't work", 'it doesnt work', 'still not working', 'this does not work']) assert.ok(!saysWrong(x), x)
  assert.ok(!saysWrong('networking is hard'))
  assert.ok(!saysWrong('what is wrong with the build'))
})

test('receipts: only tiles with ten or more, in their order, no absolutely right tile', () => {
  const r = receiptsOf({ interrupts: 10, commits: 9, please: 12, thanks: 10, wrong: 11 })
  assert.deepEqual(r.map(x => [x.key, x.count]), [['interrupts', 10], ['please', 12], ['thanks', 10], ['wrong', 11]])
  assert.equal(r[0].label, 'times you hit Esc mid answer')
  assert.equal(r.at(-1).label, 'times you told me I was wrong')
  for (const x of r) assert.ok(x.line && !/absolutely right/i.test(x.label + x.line))
  assert.deepEqual(receiptsOf({}), [])
})

test('computeStats: one prompt and no usage gives empty models, a zero price and a type, never NaN', () => {
  const dir = fixture({ 'projects/a/s1.jsonl': [user('2026-03-01T23:30:00Z', 'hi')] })
  const s = computeStats(collect(dir), { year: 2026 })
  assert.deepEqual(s.topModels, [])
  assert.deepEqual(s.price, { usd: 0, perDay: 0, date: PRICES_DATE, unpriced: [] })
  assert.equal(s.type.letters, 'RSNQ')
  assert.deepEqual(s.receipts, [])
  assert.deepEqual(s.clock, { label: 'Night Builder', peak: [21, 1], nightPct: 100 })
  assert.ok(!JSON.stringify(s).includes('_work'))
})

test('computeStats: work counts come from the year only, interrupts, commits, please and wrong become receipts', () => {
  const min = (h, m) => new Date(Date.UTC(2026, 2, 1, h, m)).toISOString()
  const ten = [...Array(10).keys()]
  const lines = [
    // ten wrongs and eleven pleases. "doesn't work" is a bug report, not a wrong
    ...ten.map(i => user(min(9, i), i % 2 ? 'please fix it, still broken' : 'please, that is wrong')),
    user(min(9, 30), "please, it doesn't work"),
    ...ten.map(i => user(min(10, i), [{ type: 'text', text: '[Request interrupted by user]' }])),
    ...ten.flatMap(i => answer(min(11, i), 'c' + i, 'claude-opus-5-5', usage({ output_tokens: 10 }), [{ type: 'tool_use', id: 'cb' + i, name: 'Bash', input: { command: 'git commit -m x' } }])),
    // last year: neither its tokens nor its commit count
    ...answer('2025-03-01T10:00:00Z', 'old', 'claude-fable-5-2', usage({ output_tokens: 9999 }), [{ type: 'tool_use', id: 'old1', name: 'Bash', input: { command: 'git commit -m x' } }]),
  ]
  const s = computeStats(collect(fixture({ 'projects/a/s1.jsonl': lines })), { year: 2026 })
  assert.deepEqual(s.receipts.map(x => [x.key, x.count]), [['interrupts', 10], ['commits', 10], ['please', 11], ['wrong', 10]])
  assert.deepEqual(s.topModels.map(m => m.id), ['claude-opus-5-5'])
})

test('totals v3: tokens and work counts survive aggregate and readTotals, forged or extra fields are refused or dropped', async () => {
  const { readTotals } = await import('../wrapped.mjs')
  const dir = fixture({
    'projects/a/s1.jsonl': [
      user('2026-03-01T10:00:00Z', 'go build it, that is wrong'),
      ...answer('2026-03-01T10:00:10Z', 'm1', 'claude-opus-5-5', usage({ input_tokens: 5, cache_read_input_tokens: 50, output_tokens: 20, cache_creation: { ephemeral_5m_input_tokens: 1, ephemeral_1h_input_tokens: 2 }, cache_creation_input_tokens: 3 }),
        [{ type: 'tool_use', id: 't1', name: 'Edit', input: {} }, { type: 'tool_use', id: 't2', name: 'Read', input: {} }, { type: 'tool_use', id: 't3', name: 'Agent', input: {} }]),
    ],
  })
  const a = aggregate(collect(dir), { year: 2026, host: 'lap' })
  assert.equal(a.v, 3)
  assert.deepEqual(a.tokens, { 'claude-opus-5-5': { input: 5, write5m: 1, write1h: 2, read: 50, output: 20 } })
  assert.deepEqual([a.edit, a.read, a.agents, a.commits, a.interrupts, a.wrong], [1, 1, 1, 0, 0, 1])
  assert.deepEqual(a.wordsHist, { 6: 1 })
  // the days and sessions the token logs cover, as counts
  assert.deepEqual(a.workDays, { '2026-03-01': 1 })
  assert.equal(a.workSessions, 1)
  const put = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(body)); return f }
  const ok = readTotals(put('ok.json', { ...a, tokens: { 'claude-opus-5-5': { ...a.tokens['claude-opus-5-5'], dollars: 9e9 } }, usd: 5000 }))
  assert.deepEqual(ok.tokens, a.tokens)
  assert.equal(ok.usd, undefined)
  assert.deepEqual(ok.wordsHist, a.wordsHist)
  const forged = [
    ['neg.json', { ...a, commits: -1 }],
    ['float.json', { ...a, edit: 1.5 }],
    ['missing.json', { ...a, agents: undefined }],
    ['wrong.json', { ...a, wrong: 2 }],
    ['hist.json', { ...a, wordsHist: { 6: 2 } }],
    ['histkey.json', { ...a, wordsHist: { 999: 1 } }],
    ['tokarr.json', { ...a, tokens: [] }],
    ['tokkey.json', { ...a, tokens: { 'bad key with spaces': a.tokens['claude-opus-5-5'] } }],
    ['toktype.json', { ...a, tokens: { 'claude-opus-5-5': { ...a.tokens['claude-opus-5-5'], output: '9e9' } } }],
    ['tokmissing.json', { ...a, tokens: { 'claude-opus-5-5': { input: 1 } } }],
    ['nodays.json', { ...a, workDays: undefined }],
    ['dayyear.json', { ...a, workDays: { '2025-03-01': 1 } }],
    ['daykey.json', { ...a, workDays: { 'monday': 1 } }],
    ['daycount.json', { ...a, workDays: { '2026-03-01': -1 } }],
    ['nosessions.json', { ...a, workSessions: undefined }],
  ]
  for (const [name, body] of forged) assert.throws(() => readTotals(put(name, body)), /not an aggregate/, name)
  // a v2 file still reads, it simply has no v3 counts
  const { tokens, edit, read, agents, commits, interrupts, wrong, wordsHist, workDays, workSessions, ...v2 } = a
  const old = readTotals(put('v2.json', { ...v2, v: 2, tokens: { x: 1 } }))
  assert.equal(old.prompts, 1)
  assert.equal(old.tokens, undefined)
})

test('totals: price, models, type, receipts and clock count every other machine, this machine once', () => {
  const s = localStats()
  const t0 = new Date(2026, 10, 1, 10).getTime()
  assert.equal(s.price.usd, 0)
  const mac = {
    ...otherMachine('mac', [['ok', t0 + 86400000], ['ok', t0 + 86400000 + 60000], ['ok', t0 + 86400000 + 120000]].map(([d, t]) => [d, t])),
    tokens: { 'claude-fable-5-2': { input: 0, write5m: 0, write1h: 0, read: 0, output: 1 * MT }, 'acme-model-9': { input: 0, write5m: 0, write1h: 0, read: 0, output: 1 } },
    edit: 10, read: 0, agents: 30, commits: 10, interrupts: 12, wrong: 0, wordsHist: { 1: 3 },
    workDays: { '2026-11-02': 5, '2026-11-03': 1 }, workSessions: 3,
  }
  applyTotals(s, [mac])
  assert.equal(s.price.usd, 40)
  // over the two days the token logs cover
  assert.equal(s.price.perDay, 20)
  assert.deepEqual(s.price.unpriced, ['acme-model-9'])
  assert.equal(s.topModels[0].name, 'Fable 5.2')
  // 10 edits and 30 agents over the 3 sessions with token logs: builder, crew. median of 3,3,1,1,1 words is 1
  assert.equal(s.type.letters, 'BCDQ')
  assert.deepEqual(s.receipts.map(x => x.key), ['interrupts', 'commits'])
  assert.equal(s.clock.label, 'Morning Builder')
  // the same file marked local, and a v2 file, add nothing to the work counts
  const again = localStats()
  const { tokens, edit, read, agents, commits, interrupts, wrong, wordsHist, workDays, workSessions, ...v2 } = mac
  applyTotals(again, [{ ...mac, local: true }, { ...v2, v: 2, host: 'old' }])
  assert.equal(again.price.usd, 0)
  assert.deepEqual(again.topModels, [])
  assert.deepEqual(again.receipts, [])
})

test('type and clock agree: an evening peak with 37% of prompts at night is N and a Night Builder in both scenes', () => {
  // 20 prompts at 7 and 8 PM, 12 at 11 PM and 1 AM: the peak is the evening, the night share is 12 / 32
  const hrs = [...Array(10).fill(19), ...Array(10).fill(20), ...Array(6).fill(23), ...Array(6).fill(1)]
  const prompts = hrs.map((h, i) => ({ t: Date.UTC(2026, 4, 1 + i, h), session: 's' + i, project: '/x/app', text: 'go' }))
  const s = computeStats({ prompts, events: prompts.map(p => ({ t: p.t, session: p.session })), tools: [], usage: [], interrupts: [] }, { year: 2026 })
  assert.equal(s.clock.label, 'Night Builder')
  assert.equal(s.clock.nightPct, 37)
  assert.equal(s.type.letters[2], 'N')
  // 29% at night: day letter and the block's own label
  const day = peakClock(Array.from({ length: 24 }, (_, i) => (i === 19 || i === 20 ? 10 : 0)), 0.29)
  assert.equal(day.label, 'Evening Builder')
  assert.equal(personType({ edit: 0, read: 0, agents: 0, sessions: 0, nightShare: 0.29, medianWords: 0 }).letters[2], 'D')
})

const tok = (o = {}) => ({ input: 0, write5m: 0, write1h: 0, read: 0, output: 0, ...o })
const useAt = (t, session, output = MT, model = 'claude-opus-5-5') => ({ t, id: `u${t}${session}`, session, model, speed: 'standard', ...tok({ output }) })

test('price per day: divides by the days with token logs, not every day in history', () => {
  // 100 days of prompts, token logs on 5 of them: opus output, 1M a day at 20 dollars
  const prompts = Array.from({ length: 100 }, (_, i) => ({ t: Date.UTC(2026, 0, 1 + i, 12), session: 's' + i, project: '/x/app', text: 'go' }))
  const usage = [0, 1, 2, 3, 4].map(i => useAt(Date.UTC(2026, 3, 1 + i, 12), 'w'))
  const s = computeStats({ prompts, events: [], tools: [], usage, interrupts: [] }, { year: 2026 })
  assert.equal(s.activeDays, 100)
  assert.equal(s.price.usd, 100)
  assert.equal(s.price.perDay, 20)
  // two answers on one day are still one day
  const twice = computeStats({ prompts, events: [], tools: [], usage: [...usage, useAt(Date.UTC(2026, 3, 1, 15), 'w')], interrupts: [] }, { year: 2026 })
  assert.equal(twice.price.perDay, 24)
  // a token log from last year adds no day
  const old = computeStats({ prompts, events: [], tools: [], usage: [...usage, useAt(Date.UTC(2025, 3, 1, 12), 'w')], interrupts: [] }, { year: 2026 })
  assert.equal(old.price.perDay, 20)
})

test('type: the crew letter divides agents by the sessions with token logs, not every session in history', () => {
  // ten history sessions, two agent calls, token logs in one session: 2 per session, a crew
  const prompts = Array.from({ length: 10 }, (_, i) => ({ t: Date.UTC(2026, 0, 1 + i, 12), session: 's' + i, project: '/x/app', text: 'go' }))
  const tools = [0, 1].map(i => ({ t: Date.UTC(2026, 0, 1, 12, i), id: 'a' + i, name: 'Agent' }))
  const usage = [useAt(Date.UTC(2026, 0, 1, 12), 's0', 10), useAt(Date.UTC(2026, 0, 1, 13), 's0', 10)]
  const s = computeStats({ prompts, events: [], tools, usage, interrupts: [] }, { year: 2026 })
  assert.equal(s.sessions, 10)
  assert.equal(s.type.letters[1], 'C')
  // the same two agents across three sessions with logs: under one each, solo
  const spread = computeStats({ prompts, events: [], tools, usage: ['s0', 's1', 's2'].map((x, i) => useAt(Date.UTC(2026, 0, 1 + i, 12), x, 10)), interrupts: [] }, { year: 2026 })
  assert.equal(spread.type.letters[1], 'S')
  // no token logs at all: never a crew, never NaN
  assert.equal(computeStats({ prompts, events: [], tools, usage: [], interrupts: [] }, { year: 2026 }).type.letters[1], 'S')
})

test('totals: a day with token logs on two machines counts once in the day rate', () => {
  const t = Date.UTC(2026, 10, 1, 10)
  const prompts = [{ t, session: 's', project: '/x/app', text: 'go' }]
  // here: 20 dollars of opus on Nov 1
  const s = computeStats({ prompts, events: [], tools: [], usage: [useAt(t, 's')], interrupts: [] }, { year: 2026 })
  assert.equal(s.price.perDay, 20)
  // the mac: 40 dollars of fable, the same Nov 1 and Nov 2
  const mac = { ...otherMachine('mac', [['go', t + 3600000]]), tokens: { 'claude-fable-5-2': tok({ output: MT }) }, edit: 0, read: 0, agents: 0, commits: 0, interrupts: 0, wrong: 0, wordsHist: { 1: 1 }, workDays: { '2026-11-01': 4, '2026-11-02': 1 }, workSessions: 2 }
  applyTotals(s, [mac])
  assert.equal(s.price.usd, 60)
  // Nov 1 and Nov 2: two days, not three
  assert.equal(s.price.perDay, 30)
  // the same file marked as this machine adds no day
  const again = computeStats({ prompts, events: [], tools: [], usage: [useAt(t, 's')], interrupts: [] }, { year: 2026 })
  applyTotals(again, [{ ...mac, local: true }])
  assert.equal(again.price.perDay, 20)
})

test('projects: the claude config folder and other dot folders are not projects', () => {
  assert.equal(projectName('/home/sam/.claude'), '~ home')
  assert.equal(projectName('/home/sam/work/.cache'), '~ home')
  assert.equal(projectName('/home/sam/code/app'), 'app')
})

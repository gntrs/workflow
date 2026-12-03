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
  assert.equal(projectName('/Users/g'), '~ home')
  assert.equal(projectName('C:\\WINDOWS\\system32'), '~ home')
  assert.equal(projectName('D:\\Dev\\claude-wrapped'), 'claude-wrapped')
  assert.equal(projectName('/Users/g/code/keeper/'), 'keeper')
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
  const a = parseArgs(['--year', '2026', '--name', 'G', '--private', '--merge', 'a.json', '--merge', 'b.json', '--no-open', '--out', 'x.html'])
  assert.equal(a.year, 2026); assert.equal(a.name, 'G'); assert.equal(a.private, true); assert.deepEqual(a.merge, ['a.json', 'b.json']); assert.equal(a.open, false); assert.equal(a.out, 'x.html')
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
  const r = { prompts: [{ t: t0, session: 's', project: '/Users/me/app', text: 'fix it please' }, { t: t0 + 60000, session: 's', project: '/Users/me/app', text: 'shit still broken' }], events: [{ t: t0, session: 's' }, { t: t0 + 60000, session: 's' }], tools: [], models: [], interrupts: [], sources: {} }
  return computeStats(r, { year: 2026 })
}

// another machine, as aggregate.mjs writes it and readTotals reads it back
const otherMachine = (host, rows) => JSON.parse(JSON.stringify(aggregate(rows.map(([display, t, project = '/Users/me/app', sessionId = 'o1']) => JSON.stringify({ display, timestamp: t, project, sessionId })), { year: 2026, host })))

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
  const self = { ...otherMachine('me', [['fix it please', t0, '/Users/me/app', 's'], ['shit still broken', t0 + 60000, '/Users/me/app', 's']]), local: true }
  applyTotals(s, [self])
  assert.deepEqual({ prompts: s.prompts, minutes: s.minutes, words: s.words, sessions: s.sessions, swears: s.mouth.swears, activeDays: s.activeDays }, before)
  const first = new Date(2026, 3, 4, 19, 19).getTime()
  applyTotals(s, [self, otherMachine('mac', [['hello there', first, '/x/timo']])])
  assert.equal(s.prompts, 3)
  assert.equal(s.minutes, before.minutes + 1)
  assert.equal(s.firstPrompt.day, 'Apr 4'); assert.equal(s.firstPrompt.clock, '7:19 PM')
  assert.equal(s.firstPrompt.text, ''); assert.equal(s.firstPrompt.project, 'timo')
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
    JSON.stringify({ display: 'fix the fucking thing please', timestamp: at(0, 5, 23), project: '/Users/g/app', sessionId: 'a' }),
    JSON.stringify({ display: 'thanks', timestamp: at(0, 5, 23) + 120000, project: '/Users/g/app', sessionId: 'a' }),
    JSON.stringify({ display: '/model', timestamp: at(0, 5, 23), project: '/Users/g/app' }),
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

// pure math: records in, the numbers the story shows out. local time of the machine running it.
import { bucketKey, bucketModel, baseModel, modelName, costOf, PRICES_DATE, NAMES } from './prices.mjs'

const IDLE_MS = 15 * 60 * 1000
const SITTING_MS = 3 * 3600000
const DAY = 86400000

// no bare "bs": it is a dd flag and a css prefix as often as it is a swear
const SWEARS = /\b(fuck\w*|shit\w*|bullshit|wtf|damn\w*|crap)\b/gi
const PLEASE = /\b(please|pls|plz)\b/gi
const THANKS = /\b(thanks|thank you|thx|ty)\b/gi
// fast typing, the classics. only words that are never real english, so nothing correct gets counted
export const TYPOS = ['jsut', 'psuh', 'teh', 'taht', 'thta', 'adn', 'waht', 'wiht', 'hte', 'becasue', 'becuase', 'soemthing', 'somehting', 'udpate', 'cahnge', 'evne', 'ecven', 'clsoe', 'tahn', 'yuo', 'fo', 'thsi', 'thier', 'recieve', 'seperate', 'definately', 'wierd', 'tomorow', 'untill']
export function countTypos(text) {
  const out = {}
  for (const w of String(text).toLowerCase().match(/[a-z]+/g) || []) if (TYPOS.includes(w)) out[w] = (out[w] || 0) + 1
  return out
}

// the person telling claude it got it wrong. one prompt counts once however many of these it holds
export const WRONG = ["that's wrong", 'thats wrong', 'that is wrong', "you're wrong", 'youre wrong', 'you are wrong', 'wrong again', 'still wrong',
  'not what i asked', 'not what i meant', 'still broken', 'you broke it', 'you broke']
const WRONG_RE = new RegExp(`(?<![\\p{L}\\p{N}])(${WRONG.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'u')
export const saysWrong = text => WRONG_RE.test(String(text).toLowerCase().replace(/[\u2018\u2019]/g, "'"))

const count = (s, re) => (s.match(re) || []).length
// a word is a run of letters or digits, any alphabet, with ' or - inside it
export const words = s => s.toLowerCase().match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []

export function projectName(p) {
  if (!p) return 'no project'
  const parts = String(p).split(/[\\/]+/).filter(Boolean)
  const last = parts.at(-1) || 'no project'
  // a session started in the home folder or system32 is not a project
  if (parts.length <= 3 && /^(users|home)$/i.test(parts.at(-2) || '')) return '~ home'
  if (/^system32$/i.test(last)) return '~ home'
  // the claude config folder itself (and any dot folder) is setup, not a project
  if (last.startsWith('.')) return '~ home'
  return last
}

// cut on a word, never mid word
export function clip(s, max) {
  if (s.length <= max) return s
  const cut = s.slice(0, max + 1)
  const sp = cut.lastIndexOf(' ')
  return (sp > max * .6 ? cut.slice(0, sp) : cut.slice(0, max)).replace(/[\s,.;:!?-]+$/, '') + '…'
}

export function toolName(n) {
  const m = String(n).match(/^mcp__(.+?)__(.+)$/)
  return m ? m[2].replace(/_/g, ' ') : String(n)
}

// dates are written out on the sender's machine, so a friend in another timezone sees the same day
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const dayLabel = d => `${MON[d.getMonth()]} ${d.getDate()}`
export const clockLabel = d => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`

function top(map, n) {
  return [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n)
}

// active time is one person's time: every event from every session on one line, so two sessions
// running side by side count once. a gap up to 15 minutes is still active, each burst counts at least a minute
export function activeMinutes(events) {
  const ts = events.map(e => e.t).sort((x, y) => x - y)
  if (!ts.length) return { minutes: 0, longestMinutes: 0 }
  let ms = 60000
  let run = 60000
  let longest = 0
  for (let i = 1; i < ts.length; i++) {
    const gap = ts[i] - ts[i - 1]
    if (gap <= IDLE_MS) { run += gap; ms += gap } else { longest = Math.max(longest, run); run = 60000; ms += 60000 }
  }
  longest = Math.max(longest, run)
  // whole minutes, rounded down: a minute and a half is one minute
  return { minutes: Math.floor(ms / 60000), longestMinutes: Math.floor(longest / 60000) }
}

// a session is one conversation, split where you walked away for over 3 hours.
// a resumed conversation the next day is a new sitting, and a history line without an id still splits
export function countSessions(prompts) {
  const by = new Map()
  for (const p of prompts) { if (!by.has(p.session)) by.set(p.session, []); by.get(p.session).push(p.t) }
  let n = 0
  for (const ts of by.values()) {
    ts.sort((x, y) => x - y)
    n += 1 + ts.slice(1).filter((t, i) => t - ts[i] > SITTING_MS).length
  }
  return n
}

const pad2 = x => String(x).padStart(2, '0')
export const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` }

// the counts both the video and aggregate.mjs show, from one place so they never drift.
// prompts and events already cut to the year
export function tally(prompts, events) {
  const time = activeMinutes(events)
  const out = { prompts: prompts.length, words: 0, days: {}, hours: new Array(24).fill(0), projects: {}, sessions: countSessions(prompts), minutes: time.minutes, longestMinutes: time.longestMinutes, swears: 0, please: 0, thanks: 0, wrong: 0, wordsHist: {}, typos: {}, first: null }
  for (const p of prompts) {
    const k = dayKey(p.t)
    out.days[k] = (out.days[k] || 0) + 1
    out.hours[new Date(p.t).getHours()]++
    const n = projectName(p.project)
    out.projects[n] = (out.projects[n] || 0) + 1
    const n2 = words(p.text).length
    out.words += n2
    // words per prompt, capped: enough for a median that other machines can add to
    const b = Math.min(n2, WORDS_CAP)
    out.wordsHist[b] = (out.wordsHist[b] || 0) + 1
    if (saysWrong(p.text)) out.wrong++
    out.swears += count(p.text, SWEARS)
    out.please += count(p.text, PLEASE)
    out.thanks += count(p.text, THANKS)
    for (const [w, c] of Object.entries(countTypos(p.text))) out.typos[w] = (out.typos[w] || 0) + c
    if (!out.first || p.t < out.first.t) out.first = { t: p.t, project: n, text: p.text }
  }
  return out
}

export const WORDS_CAP = 200
const BUILD_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob'])
const AGENT_TOOLS = new Set(['Agent', 'Task'])

// what claude did, from tool calls and billed responses already cut to the year. aggregate.mjs sends these too
export function tallyWork(tools, usage, interrupts) {
  const out = { tokens: {}, edit: 0, read: 0, agents: 0, commits: 0, interrupts: interrupts.length, workDays: {}, workSessions: 0 }
  const sessions = new Set()
  for (const x of tools) {
    if (BUILD_TOOLS.has(x.name)) out.edit++
    else if (READ_TOOLS.has(x.name)) out.read++
    else if (AGENT_TOOLS.has(x.name)) out.agents++
    if (x.commit) out.commits++
  }
  for (const u of usage) {
    const k = bucketKey(u)
    const t = out.tokens[k] || (out.tokens[k] = { input: 0, write5m: 0, write1h: 0, read: 0, output: 0 })
    for (const type of Object.keys(t)) t[type] += u[type] || 0
    const d = dayKey(u.t); out.workDays[d] = (out.workDays[d] || 0) + 1
    if (u.session) sessions.add(u.session)
  }
  out.workSessions = sessions.size
  return out
}

// the lower middle prompt, so a median never reads longer than what was typed
export function medianOf(hist) {
  const entries = Object.entries(hist || {}).map(([k, n]) => [Number(k), n]).sort((a, b) => a[0] - b[0])
  const total = entries.reduce((a, [, n]) => a + n, 0)
  if (!total) return 0
  let seen = 0
  const mid = Math.floor((total - 1) / 2)
  for (const [k, n] of entries) { seen += n; if (seen > mid) return k }
  return 0
}

// four axes, one letter each. B builder: edits are at least a quarter of edits plus reads. C crew: one agent or more
// per session on average. N night: 30% or more of prompts between 22:00 and 05:00. L long: median prompt of 25 words or more
export const TYPE_RULES = { buildShare: 0.25, agentsPerSession: 1, nightShare: 0.30, medianWords: 25 }
export const TYPES = {
  BCNQ: ['Midnight Foreman', 'Few words, a full crew, shipping while the city sleeps.'],
  BCNL: ['Midnight Architect', 'Long briefs, a crew on every task, built after dark.'],
  BCDQ: ['The Foreman', 'Short calls, many hands, the work keeps moving.'],
  BCDL: ['The Architect', 'Full blueprints and a crew to match.'],
  BSNQ: ['Night Welder', 'Short sparks, no backup needed, after hours.'],
  BSNL: ['Lamplight Author', 'Long drafts, one pair of hands, written by lamplight.'],
  BSDQ: ['The Machinist', 'Few words, steady hands, parts off the line all day.'],
  BSDL: ['The Craftsman', 'Detailed plans, built by hand, start to finish.'],
  RCNQ: ['Night Detective', 'Quick questions, a team of agents, cases closed by dawn.'],
  RCNL: ['Midnight Scholar', 'Deep questions and a research crew, reading past midnight.'],
  RCDQ: ['Scout Leader', 'Short orders, scouts sent out, the whole map read by noon.'],
  RCDL: ['The Professor', 'Long questions, a lab full of agents, every source read.'],
  RSNQ: ['Night Owl', 'Sharp questions, alone with the code, long after dark.'],
  RSNL: ['Lighthouse Keeper', 'Long reads on a solo watch, the light on all night.'], // check:allow, an archetype name
  RSDQ: ['The Inspector', 'Sharp questions, one set of eyes, nothing gets past.'],
  RSDL: ['The Cartographer', 'Long questions, every corner of the code mapped.'],
}
export function personType({ edit, read, agents, sessions, nightShare, medianWords }) {
  const letters = (edit > 0 && edit >= (edit + read) * TYPE_RULES.buildShare ? 'B' : 'R')
    + (sessions > 0 && agents / sessions >= TYPE_RULES.agentsPerSession ? 'C' : 'S')
    + (nightShare >= TYPE_RULES.nightShare ? 'N' : 'D')
    + (medianWords >= TYPE_RULES.medianWords ? 'L' : 'Q')
  const [name, line] = TYPES[letters]
  return { letters, name, line }
}

// the busiest four hours of the day, wrapping past midnight. on a tie, the window centered on the prompts wins.
// the label is the same call the type makes: 30% or more of prompts between 22:00 and 05:00 is a night builder,
// whatever the peak, so the clock and the type never disagree and a night owl is never called anything else
export function peakClock(hours, nightShare = 0) {
  let best = 0, bestN = -1, bestOff = Infinity
  for (let h = 0; h < 24; h++) {
    let n = 0, off = 0
    for (let i = 0; i < 4; i++) { const x = hours[(h + i) % 24] || 0; n += x; off += x * Math.abs(i - 1.5) }
    if (n > bestN || (n === bestN && off < bestOff)) { best = h; bestN = n; bestOff = off }
  }
  const mid = (best + 2) % 24
  const night = nightShare >= TYPE_RULES.nightShare
  const part = night ? 'Night' : mid >= 5 && mid < 12 ? 'Morning' : mid >= 12 && mid < 17 ? 'Afternoon' : mid >= 17 && mid < 22 ? 'Evening' : 'Night'
  return { label: `${part} Builder`, peak: [best, (best + 4) % 24], nightPct: Math.floor(nightShare * 100) }
}

// the top three models by what they wrote. an id with no known name shows as itself
export function topModelsOf(tokens) {
  const out = new Map()
  for (const [k, t] of Object.entries(tokens || {})) {
    const id = baseModel(bucketModel(k))
    out.set(id, (out.get(id) || 0) + (t.output || 0))
  }
  const total = [...out.values()].reduce((a, n) => a + n, 0)
  if (!total) return []
  // an id with no known name (a proxy, a cloud route) never reaches the video. it still counts in the shares
  return top([...out].filter(([id, n]) => n > 0 && NAMES[id]), 3).map(([id, n]) => ({ id, name: modelName(id), share: n / total }))
}

// the list price of every billed token, rounded down to whole dollars
// days: the days the token logs cover, not the whole year from history, or the day rate reads low
export function priceOf(tokens, activeDays) {
  const { usd, unpriced } = costOf(tokens)
  return { usd: Math.floor(usd), perDay: activeDays > 0 ? Math.floor(usd / activeDays) : 0, date: PRICES_DATE, unpriced }
}

export const RECEIPT_MIN = 10
const RECEIPTS = [
  ['interrupts', 'times you hit Esc mid answer', 'You saw where it was going.'],
  ['commits', 'commits I made for you', 'Signed, shipped, in the log.'],
  ['please', 'times you said please', 'Manners, at scale.'],
  ['thanks', 'times you said thanks', 'Gratitude, on the record.'],
  ['wrong', 'times you told me I was wrong', 'Every one made the code better.'],
]
export const receiptsOf = counts => RECEIPTS.filter(([k]) => (counts[k] || 0) >= RECEIPT_MIN).map(([key, label, line]) => ({ key, count: counts[key], label, line }))

// the scenes that read work, tokens and habits. stats already holds sessions, hours, mouth and activeDays,
// work is tallyWork plus the prompt counts it needs. run again after other machines fold in
export function deriveWork(s, work) {
  s.topModels = topModelsOf(work.tokens)
  // tokens, tools and agents live only in transcripts, which claude code keeps 30 days by default, so their
  // rates divide by the days and sessions the transcripts cover, never by the whole year from history
  const workDays = Object.keys(work.workDays || {}).length
  s.price = priceOf(work.tokens, workDays)
  s.clock = peakClock(s.hours, s.nightShare)
  s.type = personType({ edit: work.edit, read: work.read, agents: work.agents, sessions: work.workSessions || 0, nightShare: s.nightShare, medianWords: medianOf(work.wordsHist) })
  s.receipts = receiptsOf({ interrupts: work.interrupts, commits: work.commits, please: s.mouth.please, thanks: s.mouth.thanks, wrong: work.wrong })
  Object.defineProperty(s, '_work', { value: work, enumerable: false, configurable: true, writable: true })
  return s
}

export function claudeStatus({ prompts, nightShare, avgWords, projects }) {
  const [a, b] = projects
  const share = x => (x && prompts ? x[1] / prompts : 0)
  if (nightShare >= 0.35) return { key: 'night', name: 'Creature of the Night' }
  if (prompts >= 3000) return { key: 'lifer', name: 'Ride or Die' }
  if (avgWords >= 60) return { key: 'yapper', name: 'The Yapper' }
  if (share(a) >= 0.6) return { key: 'married', name: 'Happily Married' }
  if (b && share(b) >= 0.25 && share(a) - share(b) <= 0.12) return { key: 'complicated', name: "It's Complicated" }
  if (projects.length >= 12) return { key: 'serial', name: 'Serial Starter' }
  return { key: 'situationship', name: 'Situationship' }
}

// local time, like every day and hour count
export function inYearOf(year) {
  const from = new Date(year, 0, 1).getTime()
  const to = new Date(year + 1, 0, 1).getTime()
  return x => x.t >= from && x.t < to
}

export function computeStats(records, { year = new Date().getFullYear(), name = '' } = {}) {
  const inYear = inYearOf(year)
  const prompts = records.prompts.filter(inYear).sort((a, b) => a.t - b.t)
  const events = records.events.filter(inYear)
  const tools = records.tools.filter(inYear)
  const usage = (records.usage || []).filter(inYear)
  const interrupts = (records.interrupts || []).filter(inYear)

  if (!prompts.length) return { year, name, empty: true }

  const t = tally(prompts, events)
  const projectList = top(Object.entries(t.projects), Infinity)

  const toolMap = new Map()
  const skillMap = new Map()
  for (const x of tools) {
    toolMap.set(x.name, (toolMap.get(x.name) || 0) + 1)
    if (x.skill) { const k = x.skill.split(':').at(-1); skillMap.set(k, (skillMap.get(k) || 0) + 1) }
  }
  const topTools = top(toolMap, 5).map(([n, c]) => ({ name: toolName(n), count: c }))
  const topSkills = top(skillMap, 5).map(([n, c]) => ({ name: n, count: c }))

  const mouth = { swears: t.swears, please: t.please, thanks: t.thanks, typos: t.typos }

  const first = t.first
  const s = {
    year, name,
    since: new Date(first.t).toISOString(),
    until: new Date(prompts.at(-1).t).toISOString(),
    minutes: t.minutes,
    longestSessionMinutes: t.longestMinutes,
    sessions: t.sessions,
    prompts: t.prompts,
    words: t.words,
    avgWords: Math.round(t.words / t.prompts),
    ...dayFacts(t.days),
    firstPrompt: { t: new Date(first.t).toISOString(), day: dayLabel(new Date(first.t)), clock: clockLabel(new Date(first.t)), text: clip(first.text.replace(/\s+/g, ' ').trim(), 120), project: first.project },
    ...hourFacts(t.hours),
    ...projectFacts(t.projects, t.prompts),
    topTools, topSkills,
    agentsSpawned: (toolMap.get('Agent') || 0) + (toolMap.get('Task') || 0),
    mouth,
  }
  s.status = claudeStatus({ prompts: s.prompts, nightShare: s.nightShare, avgWords: t.words / t.prompts, projects: projectList })
  // per day and per project counts, for folding in other machines' totals. not enumerable, so they never reach the html
  Object.defineProperty(s, '_days', { value: t.days, enumerable: false, configurable: true, writable: true })
  Object.defineProperty(s, '_projects', { value: t.projects, enumerable: false, configurable: true, writable: true })
  return deriveWork(s, { ...tallyWork(tools, usage, interrupts), wrong: t.wrong, wordsHist: t.wordsHist })
}

const parseDay = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d) }

// from a per day map ('YYYY-MM-DD': prompts): busiest day, longest run of days in a row, active days, months
export function dayFacts(days) {
  const entries = Object.entries(days)
  const months = new Array(12).fill(0)
  for (const [k, n] of entries) months[Number(k.slice(5, 7)) - 1] += n
  const [bk, bn] = top(entries, 1)[0]
  const stamps = entries.map(([k]) => parseDay(k).getTime()).sort((x, y) => x - y)
  let streak = 1
  let run = 1
  for (let i = 1; i < stamps.length; i++) {
    run = Math.round((stamps[i] - stamps[i - 1]) / DAY) === 1 ? run + 1 : 1
    streak = Math.max(streak, run)
  }
  const d = parseDay(bk)
  return { activeDays: entries.length, streak, busiestDay: { date: d.toISOString(), label: dayLabel(d), prompts: bn }, months }
}

export function hourFacts(hours) {
  const total = hours.reduce((a, n) => a + n, 0) || 1
  const night = [22, 23, 0, 1, 2, 3, 4].reduce((a, h) => a + hours[h], 0)
  return { hours, nightShare: night / total }
}

export function projectFacts(projects, prompts) {
  const list = top(Object.entries(projects), Infinity)
  return { projectsCount: list.length, topProjects: list.slice(0, 5).map(([name, c], i) => ({ rank: i + 1, name, prompts: c, share: c / prompts })) }
}

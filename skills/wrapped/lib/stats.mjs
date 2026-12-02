// pure math: records in, the numbers the story shows out. local time of the machine running it.

const IDLE_MS = 15 * 60 * 1000
const DAY = 86400000

const SWEARS = /\b(fuck\w*|shit\w*|bullshit|wtf|damn\w*|crap|bs)\b/gi
const PLEASE = /\b(please|pls|plz)\b/gi
const THANKS = /\b(thanks|thank you|thx|ty)\b/gi
const UGLY = /\b(ugly|mid|slop|sloppy)\b/gi
const STILL_BROKEN = /\b(still (broken|not working|doesn'?t work|wrong|ugly)|doesn'?t work|not working)\b/gi
// fast typing, the classics. only words that are never real english, so nothing correct gets counted
export const TYPOS = ['jsut', 'psuh', 'teh', 'taht', 'thta', 'adn', 'waht', 'wiht', 'hte', 'becasue', 'becuase', 'soemthing', 'somehting', 'udpate', 'cahnge', 'evne', 'ecven', 'clsoe', 'tahn', 'yuo', 'fo', 'thsi', 'thier', 'recieve', 'seperate', 'definately', 'wierd', 'tomorow', 'untill']
export function countTypos(text) {
  const out = {}
  for (const w of String(text).toLowerCase().match(/[a-z]+/g) || []) if (TYPOS.includes(w)) out[w] = (out[w] || 0) + 1
  return out
}

const STOP = new Set(('the a an and or but if then so to of in on at for with from by is are was were be been it its this that these those i me my you your we our they them he she do does did done have has had not no yes can could would should will just like also as about into over all any some more most other than too very what which who how when where why there here up out get got make made want need let lets use one two now new see go going im dont its thats ok okay yeah well really thing things something way some kind sure right good still even only much many back first last same each every after before because while again maybe actually know think also please pls hey hi ill ive id youre theyre isnt doesnt cant wont didnt arent wasnt whats lets theres').split(' '))

const count = (s, re) => (s.match(re) || []).length
const words = s => s.toLowerCase().match(/[a-z][a-z'’-]{1,}/g) || []

export function projectName(p) {
  if (!p) return 'no project'
  const parts = String(p).split(/[\\/]+/).filter(Boolean)
  const last = parts.at(-1) || 'no project'
  // a session started in the home folder or system32 is not a project
  if (parts.length <= 3 && /^(users|home)$/i.test(parts.at(-2) || '')) return '~ home'
  if (/^system32$/i.test(last)) return '~ home'
  return last
}

function prettyModel(m) {
  const s = String(m).toLowerCase()
  const fam = ['opus', 'sonnet', 'haiku', 'fable'].find(f => s.includes(f))
  if (!fam) return m
  // one or two digit parts only, so a date stamp like 20250514 is never read as a version
  const v = s.match(/-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/)
  return fam[0].toUpperCase() + fam.slice(1) + (v ? ` ${v[1]}${v[2] ? '.' + v[2] : ''}` : '')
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

function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 }

export function activeMinutes(events) {
  const bySession = new Map()
  for (const e of events) {
    if (!bySession.has(e.session)) bySession.set(e.session, [])
    bySession.get(e.session).push(e.t)
  }
  let ms = 0
  let longest = 0
  for (const ts of bySession.values()) {
    ts.sort((a, b) => a - b)
    let run = 60000
    let sessionMs = 60000
    for (let i = 1; i < ts.length; i++) {
      const gap = ts[i] - ts[i - 1]
      if (gap <= IDLE_MS) { run += gap; sessionMs += gap } else { longest = Math.max(longest, run); run = 60000; sessionMs += 60000 }
    }
    longest = Math.max(longest, run)
    ms += sessionMs
  }
  return { minutes: Math.round(ms / 60000), longestMinutes: Math.round(longest / 60000), sessions: bySession.size }
}

export function claudeStatus({ prompts, nightShare, avgWords, projects }) {
  const [a, b] = projects
  const share = x => (x && prompts ? x[1] / prompts : 0)
  if (nightShare >= 0.35) return { key: 'night', name: 'Creature of the Night', line: `${Math.round(nightShare * 100)}% of your prompts were sent after 10 PM. Neither of us sleeps.` }
  if (prompts >= 3000) return { key: 'lifer', name: 'Ride or Die', line: `${prompts.toLocaleString('en-US')} prompts in one year. You don't visit, you live here.` }
  if (avgWords >= 60) return { key: 'yapper', name: 'The Yapper', line: `Your average prompt was ${Math.round(avgWords)} words. I read every single one.` }
  if (share(a) >= 0.6) return { key: 'married', name: 'Happily Married', line: `${Math.round(share(a) * 100)}% of everything went to ${a[0]}. Loyal to a fault.` }
  if (b && share(b) >= 0.25 && share(a) - share(b) <= 0.12) return { key: 'complicated', name: "It's Complicated", line: `${a[0]} and ${b[0]}, back and forth all year. Pick one.` }
  if (projects.length >= 12) return { key: 'serial', name: 'Serial Starter', line: `${projects.length} projects. Finishing is optional.` }
  return { key: 'situationship', name: 'Situationship', line: 'Short sessions, no labels. You call when you need something.' }
}

export function bookTitle(s) {
  const p = s.topProjects[0]?.name || 'nothing'
  const tool = s.topTools[0]?.name || 'vibes'
  const titles = [
    `The ${p} Chronicles`,
    `${s.mouth.please || 'Zero'} Ways to Say Please`,
    `A Field Guide to ${tool}`,
    `It Worked on My Machine`,
    `Midnight at ${p}`,
    `Fix It (Again)`,
    `${p}: A Love Story`,
    `Everything Is a ${tool} Call`,
  ]
  if (s.mouth.stillBroken >= 5) return 'Still Broken: A Memoir'
  if (s.status.key === 'night') return `Midnight at ${p}`
  return titles[hash(p + tool) % titles.length]
}

export function computeStats(records, { year = new Date().getFullYear(), name = '' } = {}) {
  const from = new Date(year, 0, 1).getTime()
  const to = new Date(year + 1, 0, 1).getTime()
  const inYear = x => x.t >= from && x.t < to
  const prompts = records.prompts.filter(inYear).sort((a, b) => a.t - b.t)
  const events = records.events.filter(inYear)
  const tools = records.tools.filter(inYear)
  const models = records.models.filter(inYear)
  const interrupts = records.interrupts.filter(inYear).length

  if (!prompts.length) return { year, name, empty: true }

  const time = activeMinutes(events)

  const byProject = new Map()
  const sessionsByProject = new Map()
  for (const p of prompts) {
    const n = projectName(p.project)
    byProject.set(n, (byProject.get(n) || 0) + 1)
    if (!sessionsByProject.has(n)) sessionsByProject.set(n, new Set())
    sessionsByProject.get(n).add(p.session)
  }
  const projectList = top(byProject, Infinity)
  const topProjects = projectList.slice(0, 5).map(([n, c], i) => ({
    rank: i + 1, name: n, prompts: c, share: c / prompts.length, sessions: sessionsByProject.get(n).size,
  }))

  const toolMap = new Map()
  const skillMap = new Map()
  for (const t of tools) {
    toolMap.set(t.name, (toolMap.get(t.name) || 0) + 1)
    if (t.skill) { const k = t.skill.split(':').at(-1); skillMap.set(k, (skillMap.get(k) || 0) + 1) }
  }
  const topTools = top(toolMap, 5).map(([n, c]) => ({ name: toolName(n), count: c }))
  const topSkills = top(skillMap, 5).map(([n, c]) => ({ name: n, count: c }))

  const modelMap = new Map()
  for (const m of models) { const k = prettyModel(m.model); modelMap.set(k, (modelMap.get(k) || 0) + 1) }
  const topModels = top(modelMap, 5).map(([n, c]) => ({ name: n, share: c / models.length }))

  const hours = new Array(24).fill(0)
  const months = new Array(12).fill(0)
  const days = new Map()
  for (const p of prompts) {
    const d = new Date(p.t)
    hours[d.getHours()]++
    months[d.getMonth()]++
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    days.set(key, (days.get(key) || 0) + 1)
  }
  const peakHour = hours.indexOf(Math.max(...hours))
  const night = [22, 23, 0, 1, 2, 3, 4].reduce((s, h) => s + hours[h], 0)
  const [busiestKey, busiestCount] = top(days, 1)[0]
  const [by, bm, bd] = busiestKey.split('-').map(Number)

  // longest run of consecutive days with at least one prompt
  const dayStamps = [...days.keys()].map(k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m, d).getTime() }).sort((a, b) => a - b)
  let streak = 1
  let run = 1
  for (let i = 1; i < dayStamps.length; i++) {
    run = Math.round((dayStamps[i] - dayStamps[i - 1]) / DAY) === 1 ? run + 1 : 1
    streak = Math.max(streak, run)
  }

  const allText = prompts.map(p => p.text).join('\n')
  const wordCounts = new Map()
  let totalWords = 0
  for (const p of prompts) for (const w of words(p.text)) {
    totalWords++
    const k = w.replace(/[’']/g, '')
    if (k.length < 3 || STOP.has(k)) continue
    wordCounts.set(k, (wordCounts.get(k) || 0) + 1)
  }
  const mouth = {
    swears: count(allText, SWEARS),
    please: count(allText, PLEASE),
    thanks: count(allText, THANKS),
    ugly: count(allText, UGLY),
    stillBroken: count(allText, STILL_BROKEN),
    typos: countTypos(allText),
    interrupts,
    shouts: prompts.filter(p => /[A-Z]{4,}/.test(p.text) && p.text === p.text.toUpperCase() && /[A-Z]/.test(p.text)).length,
    topWords: top(wordCounts, 5).map(([w, c]) => ({ word: w, count: c })),
  }

  const first = prompts[0]
  const avgWords = totalWords / prompts.length
  const status = claudeStatus({ prompts: prompts.length, nightShare: night / prompts.length, avgWords, projects: projectList })

  const s = {
    year, name,
    since: new Date(first.t).toISOString(),
    until: new Date(prompts.at(-1).t).toISOString(),
    minutes: time.minutes,
    longestSessionMinutes: time.longestMinutes,
    sessions: time.sessions,
    prompts: prompts.length,
    words: totalWords,
    avgWords: Math.round(avgWords),
    activeDays: days.size,
    streak,
    busiestDay: { date: new Date(by, bm, bd).toISOString(), label: dayLabel(new Date(by, bm, bd)), prompts: busiestCount },
    firstPrompt: { t: new Date(first.t).toISOString(), day: dayLabel(new Date(first.t)), clock: clockLabel(new Date(first.t)), text: clip(first.text.replace(/\s+/g, ' ').trim(), 120), project: projectName(first.project) },
    months, hours, peakHour,
    nightShare: night / prompts.length,
    projectsCount: projectList.length,
    topProjects, topTools, topSkills, topModels,
    toolCalls: tools.length,
    agentsSpawned: (toolMap.get('Agent') || 0) + (toolMap.get('Task') || 0),
    outputTokens: models.reduce((n, m) => n + (m.out || 0), 0),
    mouth, status,
  }
  s.book = bookTitle(s)
  // per day counts, for merging other machines' totals. wrapped.mjs removes it before render
  const pad = x => String(x).padStart(2, '0')
  s._days = Object.fromEntries([...days].map(([k, n]) => { const [y, m, d] = k.split('-').map(Number); return [`${y}-${pad(m + 1)}-${pad(d)}`, n] }))
  return s
}

// other machines send counts, not transcripts (aggregate.mjs, or a hand written summary).
// this folds them into the stats this machine computed from its own logs.
import { claudeStatus, bookTitle, dayLabel } from './stats.mjs'

const DAY = 86400000
const parseDay = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d) }

// totals: [{ host, local?, prompts, words?, days?: {'YYYY-MM-DD': n}, months?: [12], hours?: [24], projects?: {name: n},
//            sessions?, minutes?, swears?, please?, thanks?, first?: { t, project, text? },
//            activeDays?, streak?, busiest?: { date, prompts },
//            extra?: { outputTokens, toolCalls, agentsSpawned, cookRuns } }]
// a totals entry marked local: true is this machine, already inside stats, used only to fill what transcripts miss.
export function applyTotals(stats, totals) {
  if (!totals?.length) return stats
  const others = totals.filter(t => !t.local)
  const all = [{ ...localAsTotals(stats), ...(totals.find(t => t.local) || {}), _stats: true }, ...others]

  // prompts and words: this machine from stats, the rest summed
  stats.prompts = sum(all.map(t => t._stats ? stats.prompts : t.prompts))
  // an average over machines where only some counted words would be wrong, so then keep this machine's
  if (others.every(t => typeof t.words === 'number')) {
    stats.words = sum(all.map(t => t._stats ? stats.words : t.words))
    stats.avgWords = Math.round(stats.words / stats.prompts)
  }
  stats.sessions = sum(all.map(t => t._stats ? stats.sessions : (t.sessions || 0)))
  // this machine's minutes come from transcripts (agent time included), the others from their own count
  stats.minutes = sum(all.map(t => t._stats ? Math.max(stats.minutes, t.minutes || 0) : (t.minutes || 0)))
  // a machine that sent no minutes makes the total too low to show
  stats.minutesPartial = others.some(t => typeof t.minutes !== 'number')
  stats.longestSessionMinutes = Math.max(stats.longestSessionMinutes || 0, ...others.map(t => t.longestSessionMinutes || 0))

  // days: a union where per day counts exist, so a day used on two machines counts once
  const days = new Map()
  for (const t of all) for (const [k, n] of Object.entries(t._stats ? stats._days || {} : t.days || {})) days.set(k, (days.get(k) || 0) + n)
  const loose = all.filter(t => !t._stats && !t.days)
  if (days.size) {
    let best = null
    for (const [k, n] of days) if (!best || n > best[1]) best = [k, n]
    for (const t of loose) if (t.busiest && t.busiest.prompts > best[1]) best = [t.busiest.date, t.busiest.prompts]
    const d = parseDay(best[0])
    stats.busiestDay = { date: d.toISOString(), label: dayLabel(d), prompts: best[1] }
    const stamps = [...days.keys()].map(k => parseDay(k).getTime()).sort((a, b) => a - b)
    let run = 1, streak = 1
    for (let i = 1; i < stamps.length; i++) { run = Math.round((stamps[i] - stamps[i - 1]) / DAY) === 1 ? run + 1 : 1; streak = Math.max(streak, run) }
    stats.streak = Math.max(streak, ...loose.map(t => t.streak || 0))
    // a machine without per day counts can only add its own total, so active days may count a shared day twice
    stats.activeDays = days.size + sum(loose.map(t => t.activeDays || 0))
  }

  // months and hours: from days where possible, else the machine's own arrays
  const months = new Array(12).fill(0)
  const hours = new Array(24).fill(0)
  for (const t of all) {
    const m = t._stats ? stats.months : t.months || monthsFromDays(t.days)
    const h = t._stats ? stats.hours : t.hours
    m?.forEach((n, i) => { months[i] += n || 0 })
    h?.forEach((n, i) => { hours[i] += n || 0 })
  }
  stats.months = months
  stats.hours = hours
  stats.peakHour = hours.indexOf(Math.max(...hours))
  const night = [22, 23, 0, 1, 2, 3, 4].reduce((s, h) => s + hours[h], 0)
  const hoursTotal = sum(hours) || 1
  stats.nightShare = night / hoursTotal

  // projects
  const proj = new Map()
  for (const p of stats.topProjects) proj.set(p.name, p.prompts)
  for (const t of others) for (const [n, c] of Object.entries(t.projects || {})) proj.set(n, (proj.get(n) || 0) + c)
  const list = [...proj].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  stats.topProjects = list.slice(0, 5).map(([name, c], i) => ({ rank: i + 1, name, prompts: c, share: c / stats.prompts }))
  stats.projectsCount = Math.max(stats.projectsCount, list.length)

  // the mouth
  for (const k of ['swears', 'please', 'thanks']) stats.mouth[k] += sum(others.map(t => t[k] || 0))

  // the first prompt of the year, wherever it was typed
  for (const t of others) {
    if (!t.first || t.first.t >= Date.parse(stats.firstPrompt.t)) continue
    const d = new Date(t.first.t)
    stats.firstPrompt = { t: d.toISOString(), day: dayLabel(d), clock: clock(d), text: t.first.text || '', project: t.first.project || 'a project' }
    stats.since = d.toISOString()
  }

  // what only the other machines' transcripts know
  for (const t of others) {
    const x = t.extra || {}
    stats.outputTokens += x.outputTokens || 0
    stats.toolCalls += x.toolCalls || 0
    stats.agentsSpawned += x.agentsSpawned || 0
    for (const [w, n] of Object.entries(x.typos || t.typos || {})) stats.mouth.typos[w] = (stats.mouth.typos[w] || 0) + n
    for (const [name, count] of Object.entries(x.tools || {})) {
      const tool = stats.topTools.find(t => t.name === name)
      if (tool) tool.count += count; else stats.topTools.push({ name, count })
    }
    stats.topTools.sort((a, b) => b.count - a.count)
    if (x.cookRuns) {
      const cook = stats.topSkills.find(s => s.name === 'cook')
      if (cook) cook.count += x.cookRuns; else stats.topSkills.push({ name: 'cook', count: x.cookRuns })
    }
  }
  stats.topSkills.sort((a, b) => b.count - a.count)

  stats.status = claudeStatus({ prompts: stats.prompts, nightShare: stats.nightShare, avgWords: stats.avgWords, projects: list })
  stats.book = bookTitle(stats)
  stats.machines = all.length
  delete stats._days
  return stats
}

function localAsTotals() { return { local: true } }
const sum = a => a.reduce((s, n) => s + (Number(n) || 0), 0)
function monthsFromDays(days) {
  if (!days) return null
  const m = new Array(12).fill(0)
  for (const [k, n] of Object.entries(days)) m[Number(k.slice(5, 7)) - 1] += n
  return m
}
const clock = d => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`

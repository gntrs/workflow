// other machines send counts, not transcripts: what aggregate.mjs wrote, as readTotals in wrapped.mjs lets it through.
// this folds them into the stats this machine computed from its own logs.
import { claudeStatus, dayLabel, clockLabel, dayFacts, hourFacts, projectFacts } from './stats.mjs'

// totals: [{ host, local?, prompts, words, days: {'YYYY-MM-DD': n}, hours: [24], projects: {name: n},
//            sessions, minutes, swears, please, thanks, typos: {word: n}, first: { t, project } | null }]
// an entry marked local: true is this machine. its prompts are already inside stats (collect reads the same
// history.jsonl aggregate.mjs reads), so it adds nothing.
export function applyTotals(stats, totals) {
  if (!totals?.length) return stats
  const others = totals.filter(t => !t.local)
  const sum = f => others.reduce((a, t) => a + f(t), 0)

  stats.prompts += sum(t => t.prompts)
  stats.words += sum(t => t.words)
  stats.avgWords = Math.round(stats.words / stats.prompts)
  stats.sessions += sum(t => t.sessions)
  // every machine sends its minutes. two machines used in the same hour still count that hour on each
  stats.minutes += sum(t => t.minutes)
  // longestSessionMinutes stays this machine's: aggregate.mjs does not send one

  // days: one map over every machine, so a day used on two machines is one active day with both counts
  const days = { ...stats._days }
  for (const t of others) for (const [k, n] of Object.entries(t.days)) days[k] = (days[k] || 0) + n
  Object.assign(stats, dayFacts(days))

  const hours = stats.hours.slice()
  for (const t of others) t.hours.forEach((n, i) => { hours[i] += n })
  Object.assign(stats, hourFacts(hours))

  const projects = { ...stats._projects }
  for (const t of others) for (const [k, n] of Object.entries(t.projects)) projects[k] = (projects[k] || 0) + n
  Object.assign(stats, projectFacts(projects, stats.prompts))

  for (const k of ['swears', 'please', 'thanks']) stats.mouth[k] += sum(t => t[k])
  const typos = { ...stats.mouth.typos }
  for (const t of others) for (const [w, n] of Object.entries(t.typos)) typos[w] = (typos[w] || 0) + n
  stats.mouth.typos = typos

  // the first prompt of the year, wherever it was typed. another machine sends no text
  for (const t of others) {
    if (!t.first || t.first.t >= Date.parse(stats.firstPrompt.t)) continue
    const d = new Date(t.first.t)
    stats.firstPrompt = { t: d.toISOString(), day: dayLabel(d), clock: clockLabel(d), text: '', project: t.first.project || 'a project' }
    stats.since = d.toISOString()
  }

  const list = Object.entries(projects).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  stats.status = claudeStatus({ prompts: stats.prompts, nightShare: stats.nightShare, avgWords: stats.words / stats.prompts, projects: list })
  stats._days = days
  stats._projects = projects
  return stats
}

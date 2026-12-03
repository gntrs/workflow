// your github year through the gh cli, the account it is logged in as. returns null when gh is missing or logged out.
import { execFileSync } from 'node:child_process'

export function githubYear(year, run = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 })) {
  const q = `query{ viewer{ login contributionsCollection(from:"${year}-01-01T00:00:00Z", to:"${year}-12-31T23:59:59Z"){ totalCommitContributions totalPullRequestContributions restrictedContributionsCount contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } } commitContributionsByRepository(maxRepositories:5){ repository{ name isPrivate } contributions{ totalCount } } } } }`
  let j
  try { j = JSON.parse(run(['api', 'graphql', '-f', `query=${q}`])) } catch { return null }
  const s = summarizeGithub(j)
  if (!s) return null
  // repos you own that were born or touched this year. names never leave this function
  try {
    const repos = JSON.parse(run(['api', 'user/repos?per_page=100&affiliation=owner', '--paginate', '--slurp'])).flat()
    const y = String(year), next = `${year + 1}-01-01`
    s.reposCreated = repos.filter(r => !r.fork && String(r.created_at).startsWith(y)).length
    s.reposTouched = repos.filter(r => !r.fork && String(r.pushed_at) >= `${y}-01-01` && String(r.pushed_at) < next).length
  } catch { /* the counts just stay off the video */ }
  s.orgs = orgWork(s.login, year, run)
  s.linesAdded = linesAdded(s.login, year, run, s.orgs)
  s.firstClaudeCommit = firstClaudeCommit(s.login, year, run)
  try {
    const left = String(run(['api', 'rate_limit', '-q', '[.resources.core.remaining, .resources.search.remaining] | @tsv'])).trim().split(/\s+/).map(Number)
    s.rateLimited = left.some(n => n === 0)
  } catch { s.rateLimited = true }
  return s
}

// the first commit of the year with an ai co-author trailer: claude code's, or cursor's (which many ran claude through).
// matched on the trailer's own email, so a message that only mentions claude does not count. search only sees repos github indexes
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function firstClaudeCommit(login, year, run) {
  const hits = []
  for (const [via, email] of [['claude', 'noreply@anthropic.com'], ['cursor', 'cursoragent@cursor.com']]) {
    try { hits.push(...JSON.parse(run(['search', 'commits', `"${email}"`, '--author', login, '--committer-date', `${year}-01-01..${year}-12-31`, '--sort', 'committer-date', '--order', 'asc', '--limit', '1', '--json', 'repository,commit'])).map(h => ({ ...h, via }))) } catch { /* that one just does not count */ }
  }
  try {
    const c = hits.sort((a, b) => Date.parse(a.commit.committer.date) - Date.parse(b.commit.committer.date))[0]
    if (!c) return null
    const d = new Date(c.commit.committer.date)
    // a repo's name leaves this function only when github says it is public. a missing flag counts as private
    return { date: c.commit.committer.date, label: `${MON[d.getMonth()]} ${d.getDate()}`, repo: c.repository.isPrivate === false ? c.repository.name : null, via: c.via }
  } catch { return null }
}

// lines you added this year, in every repo you can push to (yours, ones you collaborate on, your orgs'). github counts every added line, lockfiles included.
// the stats endpoint answers 202 with nothing while it computes, so it gets asked again a few times
export function linesAdded(login, year, run, orgs = [], wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)) {
  let repos = []
  try { repos = JSON.parse(run(['api', 'user/repos?per_page=100&affiliation=owner,collaborator,organization_member', '--paginate', '--slurp'])).flat().filter(r => !r.fork && String(r.pushed_at) >= `${year}-01-01`).map(r => r.full_name) } catch { /* only org repos then */ }
  for (const o of orgs) for (const r of o.repos) repos.push(`${o.name}/${r.name}`)
  repos = [...new Set(repos)]
  const from = Date.UTC(year, 0, 1) / 1000, to = Date.UTC(year + 1, 0, 1) / 1000
  const done = new Map()
  for (let pass = 0; pass < 4 && done.size < repos.length; pass++) {
    if (pass) wait(4000)
    for (const r of repos) {
      if (done.has(r)) continue
      try {
        const out = String(run(['api', `repos/${r}/stats/contributors`, '-q', `.[] | select(.author.login=="${login}") | [.weeks[] | select(.w >= ${from} and .w < ${to}) | .a] | add`])).trim()
        if (out) done.set(r, Number(out) || 0)
      } catch { /* still computing, or no access */ }
    }
  }
  return [...done.values()].reduce((a, n) => a + n, 0)
}

// your commits inside each org you belong to. github hides private org work from the public numbers, so count it repo by repo
export function orgWork(login, year, run) {
  const out = []
  let orgs = []
  try { orgs = JSON.parse(run(['api', 'user/orgs', '--paginate', '--slurp'])).flat().map(o => o.login) } catch { return out }
  for (const org of orgs) {
    let repos = []
    // a fork holds someone else's history, so its commits are not your org work
    try { repos = JSON.parse(run(['api', `orgs/${org}/repos?per_page=100`, '--paginate', '--slurp'])).flat().filter(r => !r.fork && String(r.pushed_at) >= `${year}-01-01`) } catch { continue }
    const per = []
    for (const r of repos) {
      try {
        // one number per page, summed here: a big repo's full commit list would overflow the output buffer
        const pages = run(['api', `repos/${org}/${r.name}/commits?author=${login}&since=${year}-01-01T00:00:00Z&until=${year + 1}-01-01T00:00:00Z&per_page=100`, '--paginate', '-q', 'length'])
        const n = String(pages).split(/\s+/).reduce((a, x) => a + (Number(x) || 0), 0)
        if (n) per.push({ name: r.name, commits: n })
      } catch { /* an empty repo answers 409, skip it */ }
    }
    let avatar = null
    try { avatar = String(run(['api', `orgs/${org}`, '-q', '.avatar_url'])).trim() || null } catch { /* the scene shows the name alone */ }
    if (per.length) out.push({ name: org, avatar, commits: per.reduce((n, r) => n + r.commits, 0), repos: per.sort((a, b) => b.commits - a.commits) })
  }
  return out.sort((a, b) => b.commits - a.commits)
}

export function summarizeGithub(j) {
  const c = j?.data?.viewer?.contributionsCollection
  if (!c) return null
  const days = c.contributionCalendar.weeks.flatMap(w => w.contributionDays)
  const months = new Array(12).fill(0)
  let best = { date: null, count: 0 }, streak = 0, run = 0
  for (const d of days) {
    months[Number(d.date.slice(5, 7)) - 1] += d.contributionCount
    if (d.contributionCount > best.count) best = { date: d.date, count: d.contributionCount }
    run = d.contributionCount ? run + 1 : 0
    streak = Math.max(streak, run)
  }
  return {
    login: j.data.viewer.login,
    total: c.contributionCalendar.totalContributions,
    commits: c.totalCommitContributions,
    prs: c.totalPullRequestContributions,
    privateCount: c.restrictedContributionsCount,
    activeDays: days.filter(d => d.contributionCount > 0).length,
    best, streak, months,
    // private repo names stay out of the video
    topRepos: c.commitContributionsByRepository.filter(r => r.repository.isPrivate === false).map(r => ({ name: r.repository.name, commits: r.contributions.totalCount })),
  }
}

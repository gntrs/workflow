#!/usr/bin/env node
// counts only, no prompt text. run on each machine, send the json to the main one, drop it in .claude/devices/.
//   node aggregate.mjs [year] > <machine>.totals.json
// self-contained on purpose: it can be pasted onto a machine that does not have this repo.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const IDLE = 15 * 60 * 1000
const year = Number(process.argv[2]) || new Date().getFullYear()
const file = path.join(process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude'), 'history.jsonl')
const day = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const n = (s, re) => (s.match(re) || []).length
const TYPOS = new Set(['jsut', 'psuh', 'teh', 'taht', 'thta', 'adn', 'waht', 'wiht', 'hte', 'becasue', 'becuase', 'soemthing', 'somehting', 'udpate', 'cahnge', 'evne', 'ecven', 'clsoe', 'tahn', 'yuo', 'fo', 'thsi', 'thier', 'recieve', 'seperate', 'definately', 'wierd', 'tomorow', 'untill'])

export function aggregate(lines, { year, host = os.hostname() } = {}) {
  const out = { kind: 'totals', v: 1, host, year, prompts: 0, slash: 0, words: 0, days: {}, hours: Array(24).fill(0), projects: {}, sessions: 0, minutes: 0, swears: 0, please: 0, thanks: 0, typos: {}, first: null }
  const bySession = new Map()
  for (const line of lines) {
    let o; try { o = JSON.parse(line) } catch { continue }
    const t = Number(o.timestamp), text = typeof o.display === 'string' ? o.display : ''
    if (!Number.isFinite(t) || new Date(t).getFullYear() !== year || !text.trim()) continue
    if (text.startsWith('/')) { out.slash++; continue }
    out.prompts++
    out.words += (text.match(/\S+/g) || []).length
    out.days[day(t)] = (out.days[day(t)] || 0) + 1
    out.hours[new Date(t).getHours()]++
    const proj = String(o.project || '').split(/[\\/]+/).filter(Boolean)
    const pname = proj.length <= 3 && /^(users|home)$/i.test(proj.at(-2) || '') || /^system32$/i.test(proj.at(-1) || '') || !proj.length ? '~ home' : proj.at(-1)
    out.projects[pname] = (out.projects[pname] || 0) + 1
    out.swears += n(text, /\b(fuck\w*|shit\w*|bullshit|wtf|damn\w*|crap)\b/gi)
    out.please += n(text, /\b(please|pls|plz)\b/gi)
    out.thanks += n(text, /\b(thanks|thank you|thx|ty)\b/gi)
    // the same typo list as lib/stats.mjs, copied so this file runs on its own
    for (const w of text.toLowerCase().match(/[a-z]+/g) || []) if (TYPOS.has(w)) out.typos[w] = (out.typos[w] || 0) + 1
    if (!out.first || t < out.first.t) out.first = { t, project: pname }
    const key = o.sessionId || `${o.project}`
    if (!bySession.has(key)) bySession.set(key, [])
    bySession.get(key).push(t)
  }
  // active time: inside a session, gaps up to 15 minutes count, plus a minute per burst
  for (const ts of bySession.values()) {
    ts.sort((a, b) => a - b)
    let ms = 60000
    for (let i = 1; i < ts.length; i++) { const g = ts[i] - ts[i - 1]; ms += g <= IDLE ? g : 60000 }
    out.minutes += ms / 60000
    // a session without an id is a whole project, split it where you walked away for 3 hours
    out.sessions += 1 + ts.slice(1).filter((t, i) => t - ts[i] > 3 * 3600000).length
  }
  out.minutes = Math.round(out.minutes)
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { console.error(`no ${file}`); process.exit(1) }
  process.stdout.write(JSON.stringify(aggregate(text.split('\n'), { year })) + '\n')
}

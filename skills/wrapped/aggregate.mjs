#!/usr/bin/env node
// counts only, no prompt text. run it on each other machine, carry the file to the main one and add it there
// with `node wrapped.mjs --totals <file>`.
//   node aggregate.mjs [year] --out <machine>.totals.json
// --out writes utf-8 itself. without it the json goes to stdout, every non ascii character escaped, so even a
// windows powershell `>` redirect keeps it intact. it counts with the same code as wrapped.mjs (lib/), so a
// machine's numbers are the same whichever of the two read them.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collect, fromHistory } from './lib/collect.mjs'
import { inYearOf, tally, tallyWork } from './lib/stats.mjs'

// records from collect(), or the raw lines of a history.jsonl
export function aggregate(input, { year = new Date().getFullYear(), host = os.hostname() } = {}) {
  const records = Array.isArray(input) ? fromHistory(input) : input
  const inYear = inYearOf(year)
  const prompts = records.prompts.filter(inYear)
  const t = tally(prompts, records.events.filter(inYear))
  const w = tallyWork((records.tools || []).filter(inYear), (records.usage || []).filter(inYear), (records.interrupts || []).filter(inYear))
  return {
    kind: 'totals', v: 3, host, year,
    prompts: t.prompts, slash: (records.slash || []).filter(inYear).length, words: t.words,
    days: t.days, hours: t.hours, projects: t.projects, sessions: t.sessions, minutes: t.minutes,
    swears: t.swears, please: t.please, thanks: t.thanks, typos: t.typos,
    // v3: tokens per model and type, tool counts, agents, and prompt lengths as a histogram. counts, never text
    tokens: w.tokens, edit: w.edit, read: w.read, agents: w.agents, commits: w.commits, interrupts: w.interrupts, workDays: w.workDays, workSessions: w.workSessions,
    wrong: t.wrong, wordsHist: t.wordsHist,
    first: t.first && { t: t.first.t, project: t.first.project },
  }
}

// json with every character past ascii written as \uXXXX, so no code page can mangle it
export const asciiJson = o => JSON.stringify(o).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

export function parseArgs(argv) {
  const a = { year: new Date().getFullYear(), out: '', claudeDir: process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude') }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = () => { const x = argv[++i]; if (x == null || x.startsWith('--')) throw new Error(`${k} needs a value`); return x }
    if (k === '--out') a.out = v()
    else if (k === '--claude-dir') a.claudeDir = v()
    else if (/^\d{4}$/.test(k)) a.year = Number(k)
    else throw new Error(`unknown option ${k}. usage: node aggregate.mjs [year] [--out file] [--claude-dir dir]`)
  }
  return a
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let a
  try { a = parseArgs(process.argv.slice(2)) } catch (e) { console.error(e.message); process.exit(2) }
  if (!fs.existsSync(a.claudeDir)) { console.error(`no claude folder at ${a.claudeDir}`); process.exit(1) }
  const json = asciiJson(aggregate(collect(a.claudeDir), { year: a.year })) + '\n'
  if (a.out) {
    fs.writeFileSync(a.out, json, 'utf8')
    console.error(`wrote ${path.resolve(a.out)}. counts only, no prompt text. add it on your main machine with --totals`)
  } else process.stdout.write(json)
}

#!/usr/bin/env node
// the budget check. claude code hands the statusline your plan's usage limits (rate_limits.five_hour and
// rate_limits.seven_day, each with used_percentage and, where sent, resets_at). an agent cannot read that input,
// so the statusline taps it into a small file, and cook reads the file at three points: a build or deep task's
// start, before a fan out, each wake of a long run. never per agent call.
//
//   tap, from your statusline script (prints nothing, never fails the statusline):
//     input=$(cat); printf '%s' "$input" | node ~/.claude/tools/limits.mjs --tap >/dev/null 2>&1 || true
//   read, from cook:
//     node ~/.claude/tools/limits.mjs [--floor 5] [--json]
//   node tools/limits.mjs --self-test
//
// no rate_limits in the input (an api key, another plan): no file, and the read says unknown. nothing changes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULTS = { floor: 5, fiveHourTight: 90, weekTight: 80, resetSoonHours: 36, staleMinutes: 30 }
const USAGE = 'usage: node limits.mjs --tap [--file <path>]\n       node limits.mjs [--floor <percent>] [--json] [--file <path>]\n       node limits.mjs --self-test'
const defaultFile = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'usage', 'limits.json')

// seconds, milliseconds or an iso string, to milliseconds. anything else: null
export function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v
  if (typeof v === 'string' && v.trim()) { const t = Date.parse(v); return Number.isFinite(t) ? t : null }
  return null
}

function window(l) {
  if (!l || typeof l !== 'object') return null
  const p = l.used_percentage
  if (typeof p !== 'number' || !Number.isFinite(p)) return null
  return { used: Math.max(0, Math.min(100, p)), resets_at: toMs(l.resets_at) }
}

// the statusline input to the snapshot. null when there is nothing to keep
export function snapshot(input, now = Date.now()) {
  const r = input && typeof input === 'object' ? input.rate_limits : null
  if (!r) return null
  const five = window(r.five_hour), week = window(r.seven_day)
  if (!five && !week) return null
  return { written_at: now, five_hour: five, seven_day: week }
}

const hoursTo = (ms, now) => (ms == null ? null : Math.max(0, (ms - now) / 3600000))
const fmt = h => (h == null ? 'reset time not sent' : h < 1 ? `resets in ${Math.round(h * 60)} min` : h < 48 ? `resets in ${Math.round(h)} h` : `resets in ${Math.round(h / 24)} days`)

// the snapshot to one state and the move cook makes
export function decide(snap, { now = Date.now(), ...o } = {}) {
  const c = { ...DEFAULTS, ...o }
  if (!snap || typeof snap !== 'object') return { state: 'unknown', move: 'as planned', why: 'no snapshot: the statusline does not tap the limits, or the plan has none' }
  const age = (now - Number(snap.written_at)) / 60000
  if (!Number.isFinite(age) || age > c.staleMinutes) return { state: 'unknown', move: 'as planned', why: `snapshot is ${Number.isFinite(age) ? Math.round(age) + ' min' : 'of unknown'} old` }
  // a window whose reset has passed since the tap is empty again, whatever it said then
  const fresh = w => (w && w.resets_at != null && w.resets_at <= now ? { ...w, used: 0 } : w)
  const five = fresh(snap.five_hour), week = fresh(snap.seven_day)
  const h5 = hoursTo(five?.resets_at, now), h7 = hoursTo(week?.resets_at, now)
  if (week && 100 - week.used <= c.floor) return { state: 'week-at-floor', move: 'stop: start nothing new, park the rest in ## cooking, say when it resets', why: `7d ${Math.round(week.used)}% used, floor ${c.floor}%, ${fmt(h7)}` }
  if (week && week.used >= c.weekTight) {
    if (h7 != null && h7 <= c.resetSoonHours) return { state: 'week-tight-reset-soon', move: `go full on what matters now, stop with ${c.floor}% left`, why: `7d ${Math.round(week.used)}% used, ${fmt(h7)}` }
    return { state: 'week-tight-reset-far', move: 'ask once: stop here, continue, or cheaper and slower (lower effort, fewer agents in flight, no second family). user away: cheaper and slower, say so in the recap', why: `7d ${Math.round(week.used)}% used, ${fmt(h7)}` }
  }
  if (five && five.used >= c.fiveHourTight) return { state: 'five-hour-tight', move: 'finish the lane in flight, park the rest in ## cooking, wake after the reset', why: `5h ${Math.round(five.used)}% used, ${fmt(h5)}` }
  return { state: 'plenty', move: 'as planned', why: `5h ${five ? Math.round(five.used) + '%' : 'n/a'}, 7d ${week ? Math.round(week.used) + '%' : 'n/a'}` }
}

function arg(a, name) { const i = a.indexOf(name); return i < 0 ? undefined : a[i + 1] }

function selfTest() {
  let pass = 0, fail = 0
  const t = (name, ok) => { if (ok) pass++; else fail++; console.log(`${ok ? 'pass' : 'FAIL'}  ${name}`) }
  const now = Date.parse('2026-12-04T12:00:00Z'), H = 3600000
  const snap = (f, w, extra = {}) => ({ written_at: now, five_hour: f, seven_day: w, ...extra })
  t('seconds, milliseconds and iso all read as milliseconds', toMs(1764849600) === 1764849600000 && toMs(1764849600000) === 1764849600000 && toMs('2026-12-04T12:00:00Z') === now)
  t('junk reset times read as null', toMs('soon') === null && toMs(-1) === null && toMs(null) === null && toMs(NaN) === null)
  t('no rate_limits keeps nothing', snapshot({ model: {} }, now) === null && snapshot(null, now) === null && snapshot('x', now) === null)
  t('a window without a number keeps nothing', snapshot({ rate_limits: { five_hour: { used_percentage: 'a lot' } } }, now) === null)
  const s = snapshot({ rate_limits: { five_hour: { used_percentage: 41.6, resets_at: (now + 2 * H) / 1000 }, seven_day: { used_percentage: 12 } } }, now)
  t('the tap keeps both windows and the write time', s.written_at === now && s.five_hour.used === 41.6 && s.five_hour.resets_at === now + 2 * H && s.seven_day.resets_at === null)
  t('a percent outside 0 to 100 is clamped', snapshot({ rate_limits: { seven_day: { used_percentage: 140 } } }, now).seven_day.used === 100)
  t('no snapshot is unknown, as planned', decide(null, { now }).state === 'unknown' && decide(null, { now }).move === 'as planned')
  t('a snapshot older than 30 min is unknown', decide({ ...snap({ used: 10 }, { used: 10 }), written_at: now - 31 * 60000 }, { now }).state === 'unknown')
  t('a snapshot 29 min old still counts', decide({ ...snap({ used: 10 }, { used: 10 }), written_at: now - 29 * 60000 }, { now }).state === 'plenty')
  t('low use is plenty', decide(snap({ used: 20 }, { used: 30 }), { now }).state === 'plenty')
  t('5h at 90 is tight, 89 is not', decide(snap({ used: 90 }, { used: 10 }), { now }).state === 'five-hour-tight' && decide(snap({ used: 89 }, { used: 10 }), { now }).state === 'plenty')
  t('a window past its reset counts as empty', decide(snap({ used: 95, resets_at: now - 10 * 60000 }, { used: 97, resets_at: now - H }), { now }).state === 'plenty')
  t('null, empty, true or a string as the percent keep nothing', [null, '', true, '50'].every(v => snapshot({ rate_limits: { five_hour: { used_percentage: v } } }, now) === null))
  t('week at 80 resetting in 20 h goes full to the floor', decide(snap({ used: 10 }, { used: 80, resets_at: now + 20 * H }), { now }).state === 'week-tight-reset-soon')
  t('week at 80 resetting in 3 days asks once', decide(snap({ used: 10 }, { used: 80, resets_at: now + 72 * H }), { now }).state === 'week-tight-reset-far')
  t('week tight with no reset time asks once', decide(snap(null, { used: 90, resets_at: null }), { now }).state === 'week-tight-reset-far')
  t('week at the floor stops, before the 5h check', decide(snap({ used: 99 }, { used: 95 }), { now }).state === 'week-at-floor' && /start nothing new/.test(decide(snap(null, { used: 96 }), { now }).move))
  t('the floor is configurable', decide(snap(null, { used: 88, resets_at: now + 72 * H }), { now, floor: 15 }).state === 'week-at-floor')
  t('the week check wins over a tight 5h', decide(snap({ used: 95 }, { used: 85, resets_at: now + 10 * H }), { now }).state === 'week-tight-reset-soon')
  t('only a 5h window still decides', decide(snap({ used: 92 }, null), { now }).state === 'five-hour-tight')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'limits-test-')), file = path.join(dir, 'u', 'limits.json')
  const run = (args, input) => import('node:child_process').then(cp => cp.spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { input, encoding: 'utf8' }))
  return (async () => {
    let r = await run(['--tap', '--file', file], JSON.stringify({ rate_limits: { five_hour: { used_percentage: 50 }, seven_day: { used_percentage: 90, resets_at: '2099-01-01T00:00:00Z' } } }))
    t('the tap writes the file, prints nothing, exits 0', r.status === 0 && r.stdout === '' && JSON.parse(fs.readFileSync(file, 'utf8')).seven_day.used === 90)
    r = await run(['--tap', '--file', file], 'not json at all')
    t('junk on stdin exits 0 and keeps the old file', r.status === 0 && JSON.parse(fs.readFileSync(file, 'utf8')).seven_day.used === 90)
    r = await run(['--file', file, '--json'])
    t('the read prints json with a state', r.status === 0 && JSON.parse(r.stdout).state === 'week-tight-reset-far')
    r = await run(['--file', path.join(dir, 'none.json')])
    t('the read with no file says unknown, exit 0', r.status === 0 && /unknown/.test(r.stdout))
    r = await run(['--floor', 'lots'])
    t('a bad floor exits 2', r.status === 2)
    fs.rmSync(dir, { recursive: true, force: true })
    console.log(`${pass} passed, ${fail} failed`)
    process.exit(fail ? 1 : 0)
  })()
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2)
  const file = arg(a, '--file') || defaultFile()
  if (a.includes('--self-test')) selfTest()
  else if (a.includes('--tap')) {
    try {
      const s = snapshot(JSON.parse(fs.readFileSync(0, 'utf8')))
      if (s) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, file) }
    } catch {}
    process.exit(0)
  } else {
    const f = arg(a, '--floor')
    if (f !== undefined && !(Number(f) >= 0 && Number(f) < 100)) { console.error(USAGE); process.exit(2) }
    let snap = null
    try { snap = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
    const d = decide(snap, f !== undefined ? { floor: Number(f) } : {})
    console.log(a.includes('--json') ? JSON.stringify(d) : `${d.state}: ${d.move} (${d.why})`)
  }
}

// reads claude code's local logs into plain records. no math here, that lives in stats.mjs.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function* jsonLines(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return }
  yield* parseLines(text.split('\n'))
}

// only json objects. a torn line from a live session, a bare null or a number is skipped
function* parseLines(lines) {
  for (const line of lines) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (o && typeof o === 'object' && !Array.isArray(o)) yield o
  }
}

function walk(dir, out = []) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.jsonl')) out.push(p)
  }
  return out
}

function promptText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  if (content.some(b => b?.type === 'tool_result')) return null
  const text = content.filter(b => b?.type === 'text').map(b => b.text).join('\n')
  return text || null
}

// claude code injects these as "user" turns. they are not the human typing.
const NOT_HUMAN = /^\s*(<command-|<local-command|<system-reminder|<bash-|<task-notification|Caveat:|Base directory for this skill|This session is being continued from a previous conversation)/
const SLASH = /^\s*<command-(name|message)>/

// a user turn the person typed, or why not: a compact summary, an agent report, a skill body
function typedByHuman(o, text, isSubagent) {
  if (isSubagent || o.isSidechain || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) return false
  if (NOT_HUMAN.test(text)) return false
  // agent reports and task notifications arrive as user turns too
  if (o.promptSource === 'system' || o.promptSource === 'sdk') return false
  if (o.turnOrigin && o.turnOrigin !== 'human') return false
  if (/^(peer|task-notification|coordinator)$/.test(o.origin?.kind || '')) return false
  return true
}

const emptyRecords = () => ({ prompts: [], slash: [], events: [], tools: [], models: [], usage: [], interrupts: [], sources: { transcripts: 0, history: 0 } })

// `git commit`, `git -C dir commit`, `git -c k=v commit --amend`, inside a && chain too. never `git commit-tree` or `echo git commit`
const GIT_COMMIT = /(?:^|[;&|(\n]\s*)(?:\w+=\S*\s+)*git(?:\s+-(?:C|c)\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+commit(?![\w-])/
export const isGitCommit = cmd => typeof cmd === 'string' && GIT_COMMIT.test(cmd)

const tokens = n => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 0)
// every token type a response was billed for. cache writes split by lifetime when the log has the split,
// else all of cache_creation_input_tokens is a 5 minute write, the default and the cheaper one
export function usageOf(u) {
  if (!u || typeof u !== 'object') return null
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null
  const split = cc && ('ephemeral_5m_input_tokens' in cc || 'ephemeral_1h_input_tokens' in cc)
  return {
    input: tokens(u.input_tokens),
    write5m: split ? tokens(cc.ephemeral_5m_input_tokens) : tokens(u.cache_creation_input_tokens),
    write1h: split ? tokens(cc.ephemeral_1h_input_tokens) : 0,
    read: tokens(u.cache_read_input_tokens),
    output: tokens(u.output_tokens),
  }
}

export function collect(claudeDir) {
  const transcripts = walk(path.join(claudeDir, 'projects'))
  const records = emptyRecords()
  records.sources.transcripts = transcripts.length

  // a streamed answer is written as one line per content block, each with the same message id and usage.
  // one answer is one bill, so it counts once
  const billed = new Map()
  for (const file of transcripts) {
    const isSubagent = file.includes(`${path.sep}subagents${path.sep}`)
    for (const o of jsonLines(file)) {
      const t = Date.parse(o.timestamp)
      if (!Number.isFinite(t)) continue
      // headless runs (claude -p, the sdk) are scripts, not you
      if (typeof o.entrypoint === 'string' && o.entrypoint.startsWith('sdk')) continue
      const session = o.sessionId || file
      const project = o.cwd || null
      if (o.type === 'user' && o.message) {
        const text = promptText(o.message.content)
        if (text == null) continue
        if (text.startsWith('[Request interrupted')) { records.interrupts.push({ t }); continue }
        records.events.push({ t, session })
        if (!isSubagent && !o.isSidechain && SLASH.test(text)) { records.slash.push({ t, session }); continue }
        if (!typedByHuman(o, text, isSubagent)) continue
        records.prompts.push({ t, session, project, text })
      } else if (o.type === 'assistant' && o.message) {
        const m = o.message
        // agents working while you wait is time spent with claude too
        records.events.push({ t, session })
        if (m.model && m.model !== '<synthetic>') records.models.push({ t, model: m.model, out: Number(m.usage?.output_tokens) || 0 })
        const u = m.model && m.model !== '<synthetic>' && !o.isApiErrorMessage ? usageOf(m.usage) : null
        if (u) {
          const id = m.id || o.requestId || null
          const rec = { t, id, session, model: String(m.model), speed: m.usage.speed === 'fast' ? 'fast' : 'standard', ...u }
          const prev = id && billed.get(id)
          // the copies carry the same usage. if one ever differs, the fuller one is the final count
          if (!prev) { if (id) billed.set(id, rec); records.usage.push(rec) } else if (rec.output > prev.output) Object.assign(prev, rec)
        }
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b?.type !== 'tool_use') continue
          const skill = b.name === 'Skill' ? b.input?.skill : null
          const tool = { t, id: b.id || null, name: b.name, skill: typeof skill === 'string' ? skill : null }
          // only the fact that a commit ran, never its message
          if (b.name === 'Bash' && isGitCommit(b.input?.command)) tool.commit = true
          records.tools.push(tool)
        }
      }
    }
  }

  addHistory(records, jsonLines(path.join(claudeDir, 'history.jsonl')))
  return records
}

// history.jsonl alone, as records. what aggregate.mjs gets when it is handed lines instead of a folder
export function fromHistory(lines) {
  return addHistory(emptyRecords(), parseLines(lines))
}

// an old history line has no session id. it is the same prompt as a transcript one typed this close with the same text
const SAME_PROMPT_MS = 60 * 1000

// history.jsonl keeps every prompt even after transcripts age out (30 days by default).
// add the prompts from sessions whose transcript is gone.
function addHistory(records, objects) {
  const sessionsSeen = new Set(records.prompts.map(p => p.session))
  for (const s of records.slash) sessionsSeen.add(s.session)
  const byText = new Map()
  for (const p of records.prompts) {
    const k = p.text.trim()
    if (!byText.has(k)) byText.set(k, [])
    byText.get(k).push(p.t)
  }
  for (const o of objects) {
    const t = Number(o.timestamp)
    if (!Number.isFinite(t) || typeof o.display !== 'string') continue
    if (o.sessionId && sessionsSeen.has(o.sessionId)) continue
    const text = o.display
    if (!text.trim()) continue
    if (!o.sessionId && (byText.get(text.trim()) || []).some(x => Math.abs(x - t) <= SAME_PROMPT_MS)) continue
    // without an id the 3 hour rule in stats.mjs splits a project into sittings
    const session = o.sessionId || `h:${o.project || ''}`
    if (text.trimStart().startsWith('/')) { records.slash.push({ t, session }); continue }
    if (NOT_HUMAN.test(text)) continue
    records.sources.history++
    records.prompts.push({ t, session, project: o.project || null, text })
    records.events.push({ t, session })
  }
  return records
}

// a claude.ai export (settings, privacy, export data): phone, web and desktop chats.
// takes the zip, the unzipped folder, or conversations.json itself.
export function collectClaudeAi(where) {
  const records = { ...emptyRecords(), sources: { transcripts: 0, history: 0, claudeAi: 0 } }
  let text = null
  try {
    const st = fs.statSync(where)
    if (st.isDirectory()) text = fs.readFileSync(path.join(where, 'conversations.json'), 'utf8')
    else if (where.toLowerCase().endsWith('.zip')) text = readZipEntry(fs.readFileSync(where), 'conversations.json')
    else text = fs.readFileSync(where, 'utf8')
  } catch { return records }
  let convs
  try { convs = JSON.parse(text) } catch { return records }
  if (!Array.isArray(convs)) return records
  for (const c of convs) {
    const session = `ai:${c.uuid || c.name || Math.random()}`
    for (const msg of Array.isArray(c.chat_messages) ? c.chat_messages : []) {
      const t = Date.parse(msg.created_at)
      if (!Number.isFinite(t)) continue
      records.events.push({ t, session })
      if (msg.sender !== 'human') continue
      const body = typeof msg.text === 'string' && msg.text ? msg.text
        : (Array.isArray(msg.content) ? msg.content.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '')
      if (!body.trim()) continue
      records.sources.claudeAi++
      records.prompts.push({ t, session, project: 'claude.ai', text: body })
    }
  }
  return records
}

// just enough zip to pull one file out: the central directory, stored or deflated entries.
export function readZipEntry(buf, wanted) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('not a zip')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nlen)
    if (name === wanted || name.endsWith('/' + wanted)) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + csize)
      return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8')
    }
    p += 46 + nlen + elen + clen
  }
  throw new Error(`${wanted} not in the zip`)
}

// merge several exports (one per machine) into one record set.
export function merge(list) {
  const out = emptyRecords()
  // the same machine sent twice must not count twice
  const seen = new Set()
  const key = (k, x) => k === 'prompts' || k === 'events' || k === 'slash' ? `${k}|${x.session}|${x.t}` : k === 'tools' ? (x.id ? `${k}|${x.id}` : `${k}|${x.t}|${x.name}|${Math.random()}`) : k === 'models' ? `${k}|${x.t}|${x.model}|${x.out}` : k === 'usage' ? (x.id ? `${k}|${x.id}` : `${k}|${x.t}|${x.model}|${x.input}|${x.output}`) : `${k}|${x.t}`
  for (const r of list) {
    for (const k of ['prompts', 'slash', 'events', 'tools', 'models', 'usage', 'interrupts']) for (const x of r[k] || []) { const id = key(k, x); if (seen.has(id)) continue; seen.add(id); out[k].push(x) }
    out.sources.transcripts += r.sources?.transcripts || 0
    out.sources.history += r.sources?.history || 0
  }
  return out
}

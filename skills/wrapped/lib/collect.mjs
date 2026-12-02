// reads claude code's local logs into plain records. no math here, that lives in stats.mjs.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function* jsonLines(file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try { yield JSON.parse(line) } catch { /* a torn line from a live session, skip it */ }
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
const NOT_HUMAN = /^\s*(<command-|<local-command|<system-reminder|<bash-|<task-notification|Caveat:|Base directory for this skill)/

export function collect(claudeDir) {
  const transcripts = walk(path.join(claudeDir, 'projects'))
  const records = { prompts: [], events: [], tools: [], models: [], interrupts: [], sources: { transcripts: transcripts.length, history: 0 } }
  const sessionsSeen = new Set()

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
        if (isSubagent || o.isSidechain || o.isMeta || NOT_HUMAN.test(text)) continue
        // agent reports and task notifications arrive as user turns too
        if (o.promptSource === 'system' || /^(peer|task-notification|coordinator)$/.test(o.origin?.kind || '')) continue
        sessionsSeen.add(session)
        records.prompts.push({ t, session, project, text })
      } else if (o.type === 'assistant' && o.message) {
        const m = o.message
        // agents working while you wait is time spent with claude too
        records.events.push({ t, session })
        if (m.model && m.model !== '<synthetic>') records.models.push({ t, model: m.model, out: Number(m.usage?.output_tokens) || 0 })
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b?.type !== 'tool_use') continue
          const skill = b.name === 'Skill' ? b.input?.skill : null
          records.tools.push({ t, id: b.id || null, name: b.name, skill: typeof skill === 'string' ? skill : null })
        }
      }
    }
  }

  // history.jsonl keeps every prompt even after transcripts age out (30 days by default).
  // add the prompts from sessions whose transcript is gone.
  for (const o of jsonLines(path.join(claudeDir, 'history.jsonl'))) {
    const t = Number(o.timestamp)
    if (!Number.isFinite(t) || typeof o.display !== 'string') continue
    if (o.sessionId && sessionsSeen.has(o.sessionId)) continue
    const text = o.display
    if (!text.trim() || text.startsWith('/')) continue
    records.sources.history++
    const session = o.sessionId || `h:${o.project}:${new Date(t).toDateString()}`
    records.prompts.push({ t, session, project: o.project || null, text })
    records.events.push({ t, session })
  }
  return records
}

// a claude.ai export (settings, privacy, export data): phone, web and desktop chats.
// takes the zip, the unzipped folder, or conversations.json itself.
export function collectClaudeAi(where) {
  const records = { prompts: [], events: [], tools: [], models: [], interrupts: [], sources: { transcripts: 0, history: 0, claudeAi: 0 } }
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
  const out = { prompts: [], events: [], tools: [], models: [], interrupts: [], sources: { transcripts: 0, history: 0 } }
  // the same machine sent twice must not count twice
  const seen = new Set()
  const key = (k, x) => k === 'prompts' || k === 'events' ? `${k}|${x.session}|${x.t}` : k === 'tools' ? (x.id ? `${k}|${x.id}` : `${k}|${x.t}|${x.name}|${Math.random()}`) : k === 'models' ? `${k}|${x.t}|${x.model}|${x.out}` : `${k}|${x.t}`
  for (const r of list) {
    for (const k of ['prompts', 'events', 'tools', 'models', 'interrupts']) for (const x of r[k] || []) { const id = key(k, x); if (seen.has(id)) continue; seen.add(id); out[k].push(x) }
    out.sources.transcripts += r.sources?.transcripts || 0
    out.sources.history += r.sources?.history || 0
  }
  return out
}

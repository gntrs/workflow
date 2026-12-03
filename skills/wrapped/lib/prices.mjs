// list prices and model names, for the "what this would cost on the api" scene.
// source: anthropic's official pricing page, https://platform.claude.com/docs/en/about-claude/pricing
// (model pricing, prompt caching, fast mode and long context sections), read on PRICES_DATE.
// usd per million tokens, claude api first party, standard speed, global routing. a model missing here is
// shown as unpriced and adds nothing, it is never guessed from a sibling.
export const PRICES_DATE = '2026-12-03'

// [input, 5 min cache write, 1 hour cache write, cache read, output]
const row = (input, write5m, write1h, read, output) => ({ input, write5m, write1h, read, output })
export const PRICES = {
  'claude-fable-5-2': row(8, 10, 16, 0.20, 40),
  'claude-mythos-5-2': row(8, 10, 16, 0.20, 40),
  'claude-fable-5-1': row(10, 12.5, 20, 0.25, 50),
  'claude-mythos-5-1': row(10, 12.5, 20, 0.25, 50),
  'claude-fable-5': row(10, 12.5, 20, 1, 50),
  'claude-mythos-5': row(10, 12.5, 20, 1, 50),
  'claude-opus-5-5': row(4, 5, 8, 0.20, 20),
  'claude-opus-5': row(5, 6.25, 10, 0.50, 25),
  'claude-opus-4-8': row(5, 6.25, 10, 0.50, 25),
  'claude-opus-4-7': row(5, 6.25, 10, 0.50, 25),
  'claude-opus-4-6': row(5, 6.25, 10, 0.50, 25),
  'claude-opus-4-5': row(5, 6.25, 10, 0.50, 25),
  'claude-opus-4-1': row(15, 18.75, 30, 1.50, 75),
  'claude-opus-4': row(15, 18.75, 30, 1.50, 75),
  'claude-sonnet-5-5': row(2, 2.5, 4, 0.10, 10),
  'claude-sonnet-5': row(2, 2.5, 4, 0.20, 10),
  'claude-sonnet-4-6': row(3, 3.75, 6, 0.30, 15),
  'claude-sonnet-4-5': row(3, 3.75, 6, 0.30, 15),
  'claude-sonnet-4': row(3, 3.75, 6, 0.30, 15),
  'claude-haiku-5-5': row(0.10, 0.125, 0.20, 0.01, 0.50),
  'claude-haiku-4-5': row(1, 1.25, 2, 0.10, 5),
}

// haiku 5.5 bills a request whose prompt (input, cache writes and cache reads together) is over 100,000 tokens at these
export const LONG_PROMPT = 100000
const LONG = { 'claude-haiku-5-5': row(0.50, 0.625, 1, 0.05, 2.50) }

// fast mode: input and output listed, the cache multipliers apply on top, so every token type scales by the same factor
const FAST = { 'claude-fable-5-2': 2, 'claude-mythos-5-2': 2, 'claude-opus-5-5': 2, 'claude-opus-5': 2 }

export const NAMES = {
  'claude-fable-5-2': 'Fable 5.2', 'claude-mythos-5-2': 'Mythos 5.2', 'claude-fable-5-1': 'Fable 5.1', 'claude-mythos-5-1': 'Mythos 5.1',
  'claude-fable-5': 'Fable 5', 'claude-mythos-5': 'Mythos 5', 'claude-mythos-preview': 'Mythos Preview',
  'claude-opus-5-5': 'Opus 5.5', 'claude-opus-5': 'Opus 5', 'claude-opus-4-8': 'Opus 4.8', 'claude-opus-4-7': 'Opus 4.7',
  'claude-opus-4-6': 'Opus 4.6', 'claude-opus-4-5': 'Opus 4.5', 'claude-opus-4-1': 'Opus 4.1', 'claude-opus-4': 'Opus 4',
  'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-sonnet-5': 'Sonnet 5', 'claude-sonnet-4-6': 'Sonnet 4.6', 'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-sonnet-4': 'Sonnet 4', 'claude-haiku-5-5': 'Haiku 5.5', 'claude-haiku-4-5': 'Haiku 4.5',
}

// a dated snapshot (claude-haiku-4-5-20251001) or a 1m suffix (claude-opus-4-6[1m]) is the same model
export function baseModel(id) {
  return String(id).replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '')
}

export const modelName = id => NAMES[baseModel(id)] || String(id)

// usage is bucketed by what changes the price: the model, fast mode, a long haiku prompt.
// a bucket key is the model id with |fast and |long after it when they apply
export function bucketKey({ model, speed, input = 0, write5m = 0, write1h = 0, read = 0 }) {
  const base = baseModel(model)
  let k = String(model)
  if (speed === 'fast') k += '|fast'
  if (LONG[base] && input + write5m + write1h + read > LONG_PROMPT) k += '|long'
  return k
}
export const bucketModel = k => String(k).split('|')[0]

// the price row for a bucket, or null when the official page does not list one
export function priceOf(key) {
  const [id, ...flags] = String(key).split('|')
  const base = baseModel(id)
  const p = flags.includes('long') ? LONG[base] : PRICES[base]
  if (!p) return null
  if (!flags.includes('fast')) return p
  const f = FAST[base]
  if (!f) return null
  return row(p.input * f, p.write5m * f, p.write1h * f, p.read * f, p.output * f)
}

// tokens: { bucket: { input, write5m, write1h, read, output } }. dollars, not rounded, plus the models with no price
export function costOf(tokens) {
  let usd = 0
  const unpriced = new Set()
  for (const [k, t] of Object.entries(tokens || {})) {
    const p = priceOf(k)
    if (!p) { if (Object.values(t).some(n => n > 0)) unpriced.add(bucketModel(k)); continue }
    for (const type of ['input', 'write5m', 'write1h', 'read', 'output']) usd += (t[type] || 0) * p[type] / 1e6
  }
  return { usd, unpriced: [...unpriced].sort() }
}

// claude wrapped: the soundtrack. original synthesis, web audio only, no files.
// the song is built from the person's own data: the hours they work become the
// melody, the months pick the key and the chord progression. same data, same song.
;(function () {
  'use strict'

  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
  const hz = m => 440 * Math.pow(2, (m - 69) / 12)
  const quiet = p => { if (p && p.catch) p.catch(() => {}) } // old webkit returns no promise
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] // check:allow, the note names
  const noteName = m => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1)

  function rng(seed) { // mulberry32
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  function nums(a, n) {
    const out = new Array(n).fill(0)
    if (Array.isArray(a)) for (let i = 0; i < n; i++) { const v = +a[i]; out[i] = isFinite(v) && v > 0 ? v : 0 }
    return out
  }

  // ---------- composition: data in, notes out ----------
  const MAJOR = [0, 2, 4, 5, 7, 9, 11]
  const PENT = [0, 2, 4, 7, 9]
  const FIFTHS = [0, 7, 2, 9, 4, 11, 5, 10, 3, 8, 1, 6] // busiest month walks the circle of fifths
  const PROGS = [
    [3, 4, 2, 5], // IV V iii vi   growing year, wide swings
    [0, 4, 5, 3], // I V vi IV
    [3, 0, 4, 5], // IV I V vi
    [5, 3, 0, 4], // vi IV I V     fading year
    [5, 4, 3, 4], // vi V IV V
    [1, 4, 5, 3], // ii V vi IV
  ]
  const VOWELS = { ah: [800, 1150], oh: [460, 820], ee: [300, 2250], eh: [530, 1750] }

  function compose(hours, months) {
    let seed = 2166136261
    for (const v of hours.concat(months)) { seed ^= Math.round(v) & 0xffff; seed = Math.imul(seed, 16777619) }
    const R = rng(seed)

    // key from the busiest month
    let pm = 0
    for (let i = 1; i < 12; i++) if (months[i] > months[pm]) pm = i
    const rootPc = FIFTHS[pm]

    // progression from the shape of the year: trend and spread
    const sumM = months.reduce((a, b) => a + b, 0)
    const first = months.slice(0, 6).reduce((a, b) => a + b, 0), second = sumM - first
    const mean = sumM / 12 || 1
    const spread = (Math.max(...months) - Math.min(...months)) / mean
    const progIdx = (second >= first ? 0 : 3) + (spread < 1.2 ? 1 : spread < 2.4 ? 2 : 0)
    const prog = PROGS[progIdx]

    const chords = prog.map(d => {
      const tones = []
      for (let k = 0; k < 4; k++) {
        const i = d + k * 2
        tones.push(rootPc + MAJOR[i % 7] + 12 * Math.floor(i / 7))
      }
      // voice into 55..74 for pads
      const pad = tones.map(n => { let m = 48 + n; while (m < 55) m += 12; while (m >= 74) m -= 12; return m }).sort((a, b) => a - b)
      let bass = 24 + ((tones[0] % 12) + 12) % 12; if (bass < 28) bass += 12
      return { degree: d, tones, pad, bass, arp: pad.concat(pad[0] + 12) }
    })
    // the big last chord: tonic maj9
    const tonic = [0, 4, 7, 11, 14].map(i => 48 + rootPc + i).map(m => (m < 52 ? m + 12 : m))
    tonic.push(36 + rootPc)

    // the motif: 24 hours folded into 16 steps
    const v = new Array(16).fill(0)
    for (let i = 0; i < 16; i++) {
      const a = i * 1.5, b = a + 1.5
      for (let h = Math.floor(a); h < Math.ceil(b); h++) {
        const ov = Math.min(b, h + 1) - Math.max(a, h)
        if (ov > 0) v[i] += hours[h] * ov / 1.5
      }
    }
    let max = Math.max(...v)
    if (!(max > 0)) { for (let i = 0; i < 16; i++) v[i] = [5, 0, 3, 0, 4, 2, 0, 6, 0, 3, 5, 0, 2, 0, 4, 1][i]; max = 6 }
    const order = v.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
    let on = v.map(x => x >= max * 0.3)
    let count = on.filter(Boolean).length
    if (count < 5) { on = new Array(16).fill(false); order.slice(0, 5).forEach(([, i]) => { on[i] = true }) }
    if (count > 12) { on = new Array(16).fill(false); order.slice(0, 12).forEach(([, i]) => { on[i] = true }) }
    const top = order[0][1]
    let leadBase = 60 + rootPc; if (leadBase > 65) leadBase -= 12
    const deg = k => leadBase + PENT[k % 5] + 12 * Math.floor(k / 5)
    const raw = v.map((x, i) => {
      if (!on[i]) return null
      const k = i === top ? 9 : Math.min(8, Math.round(8 * Math.pow(x / max, 0.75)))
      return { k, midi: deg(k) }
    })
    // start the phrase on a note so the hook lands on the downbeat
    let first0 = raw.findIndex(Boolean); if (first0 < 0) first0 = 0
    const motif = raw.slice(first0).concat(raw.slice(0, first0))
    for (let i = 0; i < 16; i++) {
      const n = motif[i]; if (!n) continue
      n.len = motif[(i + 1) % 16] ? 1 : (motif[(i + 2) % 16] || i + 2 >= 16 ? 2 : 3)
      n.vowel = n.k >= 6 ? 'ee' : n.k >= 3 ? 'ah' : 'oh'
    }
    for (let i = 0; i < 16; i++) {
      const n = motif[i]; if (!n) continue
      let j = (i + 1) % 16; while (!motif[j] && j !== i) j = (j + 1) % 16
      n.to = motif[j] && motif[j] !== n ? motif[j].vowel : R() < 0.5 ? 'eh' : 'oh'
    }
    return {
      seed, rootPc, key: NAMES[rootPc] + ' major', progression: prog.map(d => ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii'][d]).join(' '),
      chords, tonic, motif, motifText: motif.map(n => (n ? noteName(n.midi) : '.')).join(' '),
    }
  }

  // ---------- the engine ----------
  function create(opts) {
    opts = opts || {}
    const bpm = +opts.bpm > 0 ? +opts.bpm : 120
    const total = +opts.total > 0 ? +opts.total : 76
    const S16 = 60 / bpm / 4, BAR = S16 * 16
    const hours = nums(opts.hours, 24), months = nums(opts.months, 12)
    const MODES = ['intro', 'build', 'drop', 'break', 'outro']
    let S = (Array.isArray(opts.sections) ? opts.sections : [])
      .filter(s => s && isFinite(+s.at))
      .map(s => ({
        at: Math.max(0, +s.at), mode: MODES.includes(s.mode) ? s.mode : 'drop',
        reveal: s.reveal != null && isFinite(+s.reveal) ? +s.reveal : null,
        strength: s.strength != null && isFinite(+s.strength) ? clamp(+s.strength, 0, 1) : 0.7,
      }))
      .sort((a, b) => a.at - b.at)
    if (!S.length || S[0].at > 0) S.unshift({ at: 0, mode: 'intro', reveal: null, strength: 0 })
    let drops = 0
    S.forEach((s, i) => {
      s.step0 = Math.ceil(s.at / S16 - 1e-6)
      s.end = i + 1 < S.length ? S[i + 1].at : total
      s.ord = s.mode === 'drop' ? drops++ : 0
    })
    const song = compose(hours, months)
    const MIX = 0.4, TRIM = 0.3, POST = 1.6, TICK_LVL = 0.6
    const tickR = rng(song.seed ^ 0x9e3779b9) // tick variation, seeded so a render is repeatable

    const injected = opts.context || null
    const offline = !!(injected && typeof injected.startRendering === 'function')
    let ctx = null, outMix, muteG, streamDest = null, analyser = null, fbuf = null
    let B = {} // buffers
    let sess = null, timer = null, state = 'idle', muted = false
    let live = 0, anchorCtx = 0, anchorTl = 0, frozenTl = 0, lastTick = -1, lvl = 0, suspendT = null

    // ----- setup -----
    function init() {
      if (ctx) return true
      if (injected) ctx = injected
      else if (AC) { try { ctx = new AC({ latencyHint: 'interactive' }) } catch (e) { ctx = new AC() } }
      if (!ctx) return false
      outMix = ctx.createGain()
      muteG = ctx.createGain(); muteG.gain.value = muted ? 0 : 1
      outMix.connect(muteG); muteG.connect(ctx.destination)
      if (!offline && ctx.createMediaStreamDestination) {
        try { streamDest = ctx.createMediaStreamDestination(); outMix.connect(streamDest) } catch (e) { streamDest = null }
      }
      const low = ctx.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 150; low.Q.value = 0.6
      analyser = ctx.createAnalyser(); analyser.fftSize = 1024
      fbuf = new Float32Array(analyser.fftSize)
      outMix.connect(low); low.connect(analyser)
      makeBuffers()
      return true
    }

    function makeBuffers() {
      const sr = ctx.sampleRate, R = rng(song.seed ^ 0x5bd1e995)
      const nb = ctx.createBuffer(1, sr * 2, sr), nd = nb.getChannelData(0)
      for (let i = 0; i < nd.length; i++) nd[i] = R() * 2 - 1
      B.noise = nb
      // vinyl: soft hiss, a slow rumble, sparse pops of different sizes
      const cb = ctx.createBuffer(1, sr * 4, sr), cd = cb.getChannelData(0)
      let lp = 0
      for (let i = 0; i < cd.length; i++) { lp += ((R() * 2 - 1) - lp) * 0.08; cd[i] = lp * 0.25 }
      for (let k = 0; k < 140; k++) {
        const at = Math.floor(R() * (cd.length - 400)), amp = 0.15 + R() * R() * 0.85, len = 8 + Math.floor(R() * 60)
        const sgn = R() < 0.5 ? -1 : 1
        for (let j = 0; j < len; j++) cd[at + j] += sgn * amp * Math.exp(-j / (len * 0.25)) * (j % 2 ? -0.6 : 1)
      }
      B.crackle = cb
      // reverb impulse: stereo decaying noise, getting darker as it decays
      const rl = Math.floor(sr * 2.8), ir = ctx.createBuffer(2, rl, sr)
      for (let c = 0; c < 2; c++) {
        const d = ir.getChannelData(c); let y = 0
        for (let i = 0; i < rl; i++) {
          const t = i / sr, pre = t < 0.012 ? 0 : 1
          const a = 0.92 - 0.75 * Math.min(1, t / 2.4) // one-pole coefficient, closes over time
          y += a * ((R() * 2 - 1) - y)
          d[i] = pre * y * Math.pow(1 - i / rl, 2.2) * Math.exp(-t * 1.6)
        }
      }
      B.ir = ir
      // reverse cymbal: noise rising into a hard stop
      const sl = Math.floor(sr * 1.6), sb = ctx.createBuffer(2, sl, sr)
      for (let c = 0; c < 2; c++) {
        const d = sb.getChannelData(c); let prev = 0
        for (let i = 0; i < sl; i++) { const x = R() * 2 - 1, hp = x - prev; prev = x; d[i] = hp * Math.pow(i / sl, 3) }
      }
      B.swell = sb
    }

    function curve(fn, n) { const c = new Float32Array(n || 2048); for (let i = 0; i < c.length; i++) c[i] = fn((i / (c.length - 1)) * 2 - 1); return c }
    const tapeCurve = curve(x => Math.tanh(2.4 * x) / 1.2) // input pre-scaled by .5, unity at low level
    const clipCurve = curve(u => { const x = 2 * u, a = Math.abs(x); return a < 0.7 ? x : Math.sign(x) * (0.7 + 0.24 * Math.tanh((a - 0.7) / 0.24)) }) // ceiling .94
    const subCurve = curve(x => Math.tanh(2.2 * x) / Math.tanh(2.2), 1024)

    // ----- per-start session: everything that makes sound, thrown away on restart -----
    function makeSession() {
      const s = { srcs: new Set(), nodes: [] }
      const keep = n => { s.nodes.push(n); return n }
      const gain = v => { const g = keep(ctx.createGain()); g.gain.value = v; return g }
      s.out = gain(1); s.out.connect(outMix)
      const pre = gain(0.5)
      const tape = keep(ctx.createWaveShaper()); tape.curve = tapeCurve; tape.oversample = '2x'
      const comp = keep(ctx.createDynamicsCompressor())
      comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 2.5; comp.attack.value = 0.008; comp.release.value = 0.18
      const lim = keep(ctx.createDynamicsCompressor())
      lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.09
      const trim = gain(TRIM)
      const clip = keep(ctx.createWaveShaper()); clip.curve = clipCurve; clip.oversample = '2x'
      // music: bus -> tape delay (for the tape stop) -> tape gate -> duck gate -> master
      // effects (s.fx) skip all three, so a duck or a tape stop never eats a whoosh or a tick
      s.bus = gain(MIX)
      s.tapeD = keep(ctx.createDelay(1)); s.tapeD.delayTime.value = 0
      s.tapeG = gain(1); s.mus = gain(1)
      s.bus.connect(s.tapeD); s.tapeD.connect(s.tapeG); s.tapeG.connect(s.mus); s.mus.connect(pre)
      s.fx = gain(MIX); s.fx.connect(pre)
      pre.connect(tape); tape.connect(comp); comp.connect(lim); lim.connect(trim); trim.connect(clip); clip.connect(s.out)

      s.drums = gain(1); s.drums.connect(s.bus)
      s.post = gain(POST); s.post.connect(lim) // impacts skip the glue compressor so they punch through
      s.sfx = gain(1); s.sfx.connect(s.bus)
      s.duck = gain(1); s.duck.connect(s.bus)
      s.chordLP = keep(ctx.createBiquadFilter()); s.chordLP.type = 'lowpass'; s.chordLP.Q.value = 1.4; s.chordLP.frequency.value = 800
      s.chordLP.connect(s.duck)
      s.lead = gain(1); s.lead.connect(s.bus)
      // reverb
      s.rev = gain(1)
      const revHP = keep(ctx.createBiquadFilter()); revHP.type = 'highpass'; revHP.frequency.value = 220
      const conv = keep(ctx.createConvolver()); conv.buffer = B.ir
      s.revOut = gain(0.8)
      s.rev.connect(revHP); revHP.connect(conv); conv.connect(s.revOut); s.revOut.connect(s.bus)
      // dotted-eighth echo for the lead
      s.dly = gain(1)
      const d = keep(ctx.createDelay(1.5)); d.delayTime.value = S16 * 3
      const fb = gain(0.32), dlp = keep(ctx.createBiquadFilter()); dlp.type = 'lowpass'; dlp.frequency.value = 2800
      const dret = gain(0.55)
      s.dly.connect(d); d.connect(dlp); dlp.connect(fb); fb.connect(d); dlp.connect(dret); dret.connect(s.bus); dret.connect(s.rev)
      return s
    }

    function killSession(s, fade) {
      if (!s) return
      const t = ctx.currentTime
      try { s.out.gain.cancelScheduledValues(t); s.out.gain.setValueAtTime(s.out.gain.value, t); s.out.gain.linearRampToValueAtTime(0, t + fade) } catch (e) {}
      s.srcs.forEach(n => { try { n.stop(t + fade + 0.01) } catch (e) {} })
      setTimeout(() => {
        s.srcs.forEach(n => { try { n.disconnect() } catch (e) {} })
        s.nodes.forEach(n => { try { n.disconnect() } catch (e) {} })
        s.srcs.clear(); s.nodes.length = 0
      }, fade * 1000 + 150)
    }

    // ----- voice helpers -----
    // a voice is a few nodes plus sources that all stop at the same time; on end it disconnects itself
    function voice(s, nodes, srcs, t0, t1) {
      let left = srcs.length
      srcs.forEach(src => {
        s.srcs.add(src); live++
        src.onended = () => {
          s.srcs.delete(src); live--
          if (--left === 0) nodes.concat(srcs).forEach(n => { try { n.disconnect() } catch (e) {} })
        }
        if (src.buffer && src.off) src.start(Math.max(0, t0), src.off); else src.start(Math.max(0, t0))
        src.stop(Math.max(t0, t1) + 0.02)
      })
    }
    const gain = v => { const g = ctx.createGain(); g.gain.value = v; return g }
    const filt = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q != null) b.Q.value = q; return b }
    const oscN = (type, f) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; return o }
    const noiseSrc = (buf, loop) => { const b = ctx.createBufferSource(); b.buffer = buf || B.noise; b.loop = !!loop; return b }
    const pan = v => { if (!ctx.createStereoPanner) return gain(1); const p = ctx.createStereoPanner(); p.pan.value = v; return p }
    function sendTo(s, node, bus, amt, extra) { if (amt <= 0) return; const g = gain(amt); node.connect(g); g.connect(bus); extra.push(g) }
    function perc(g, t, peak, dec, att) { // attack then exponential decay
      att = att || 0.002
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + att + dec)
    }

    function duckAt(s, t, depth, rec) {
      const p = s.duck.gain
      p.setTargetAtTime(depth, t, 0.006)
      p.setTargetAtTime(1, t + 0.05, rec || 0.09)
    }

    function kick(s, t, vel) {
      const o = oscN('sine', 160), g = gain(0), o2 = oscN('triangle', 80), g2 = gain(0)
      o.frequency.setValueAtTime(170, t); o.frequency.exponentialRampToValueAtTime(52, t + 0.09); o.frequency.exponentialRampToValueAtTime(44, t + 0.35)
      perc(g, t, 0.95 * vel, 0.42, 0.0015)
      o2.frequency.setValueAtTime(240, t); o2.frequency.exponentialRampToValueAtTime(60, t + 0.05)
      perc(g2, t, 0.25 * vel, 0.06)
      const n = noiseSrc(), hp = filt('highpass', 2500), ng = gain(0)
      perc(ng, t, 0.22 * vel, 0.012, 0.0005)
      o.connect(g); o2.connect(g2); n.connect(hp); hp.connect(ng)
      g.connect(s.drums); g2.connect(s.drums); ng.connect(s.drums)
      voice(s, [g, g2, hp, ng], [o, o2, n], t, t + 0.5)
      duckAt(s, t, 0.22, 0.1)
    }

    function clap(s, t, vel, rev) {
      const n = noiseSrc(), bp = filt('bandpass', 1350, 0.9), hp = filt('highpass', 650), g = gain(0), extra = []
      const p = g.gain, v = 0.7 * vel
      p.setValueAtTime(0.0001, t)
      for (const o of [0, 0.011, 0.022]) { p.linearRampToValueAtTime(v, t + o + 0.001); p.exponentialRampToValueAtTime(v * 0.15, t + o + 0.009) }
      p.linearRampToValueAtTime(v * 0.8, t + 0.032); p.exponentialRampToValueAtTime(0.0001, t + 0.24)
      n.connect(bp); bp.connect(hp); hp.connect(g); g.connect(s.drums)
      sendTo(s, g, s.rev, rev == null ? 0.45 : rev, extra)
      voice(s, [bp, hp, g].concat(extra), [n], t, t + 0.26)
    }

    function hat(s, t, vel, open, side) {
      const n = noiseSrc(), hp = filt('highpass', open ? 7000 : 8200), bp = filt('peaking', 10500, 1), g = gain(0), pn = pan(side || 0)
      bp.gain.value = 6
      perc(g, t, (open ? 0.16 : 0.2) * vel, open ? 0.2 : 0.035, 0.001)
      n.connect(hp); hp.connect(bp); bp.connect(g); g.connect(pn); pn.connect(s.drums)
      voice(s, [hp, bp, g, pn], [n], t, t + (open ? 0.25 : 0.06))
    }

    function sub(s, t0, t1, midi, lvl) {
      if (t1 - t0 < 0.02) return
      const o = oscN('sine', hz(midi)), o2 = oscN('triangle', hz(midi + 12)), ws = ctx.createWaveShaper(), g = gain(0), g2 = gain(0.22)
      ws.curve = subCurve
      const pre = gain(0.9)
      o.connect(pre); pre.connect(ws); ws.connect(g); o2.connect(g2); g2.connect(g); g.connect(s.duck)
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(lvl, t0 + 0.012)
      g.gain.setValueAtTime(lvl, Math.max(t0 + 0.013, t1 - 0.03)); g.gain.linearRampToValueAtTime(0, t1)
      voice(s, [ws, g, g2, pre], [o, o2], t0, t1)
    }

    // detuned saw stack through the shared pumping lowpass
    function supersaw(s, notes, t0, t1, opt) {
      const det = opt.wide ? [-16, -7, 0, 7, 16] : [-10, 0, 10]
      const pans = opt.wide ? [-0.7, -0.35, 0, 0.35, 0.7] : [-0.5, 0, 0.5]
      const vg = gain(0), extra = [], srcs = [], nodes = [vg]
      const lvl = opt.level / Math.sqrt(notes.length * det.length)
      const pn = pans.map(p => { const n = pan(p); n.connect(vg); nodes.push(n); return n })
      const R = rng((song.seed + Math.round(t0 * 1000)) >>> 0)
      notes.forEach(m => det.forEach((d, i) => {
        const o = oscN('sawtooth', hz(m)); o.detune.value = d + (R() - 0.5) * 4
        const og = gain(lvl); o.connect(og); og.connect(pn[i]); nodes.push(og); srcs.push(o)
      }))
      vg.connect(s.chordLP)
      sendTo(s, vg, s.rev, opt.rev || 0, extra)
      const end = opt.env(vg.gain, t0, t1)
      voice(s, nodes.concat(extra), srcs, t0, end)
    }
    const padEnv = (lvl, att, rel) => (p, t0, t1) => {
      p.setValueAtTime(0.0001, t0); p.linearRampToValueAtTime(lvl, t0 + att)
      p.setValueAtTime(lvl, Math.max(t0 + att, t1)); p.setTargetAtTime(0.0001, Math.max(t0 + att, t1), rel / 4)
      return Math.max(t0 + att, t1) + rel
    }
    const STAB = [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]]
    const stabEnv = (lvl, a, b) => (p, t0, t1) => {
      p.setValueAtTime(0.0001, t0)
      for (const [st, len] of STAB) {
        const tl = a + st * S16 * 1, te = tl + len * S16
        if (tl < b - 1e-6 && te > a) {
          const ts = ctxT(Math.max(tl, a)), tz = ctxT(Math.min(te, b))
          p.setValueAtTime(0.0001, ts); p.linearRampToValueAtTime(lvl, ts + 0.005)
          p.setValueAtTime(lvl * 0.85, Math.max(ts + 0.006, tz - 0.05)); p.linearRampToValueAtTime(0.0001, tz - 0.004)
        }
      }
      return t1 + 0.02
    }

    function pluck(s, t, midi, vel, rev, side) {
      const o = oscN('triangle', hz(midi)), o2 = oscN('square', hz(midi) * 1.003), g2 = gain(0.25)
      const lp = filt('lowpass', 4500, 5), g = gain(0), pn = pan(side || 0), extra = []
      lp.frequency.setValueAtTime(5200, t); lp.frequency.exponentialRampToValueAtTime(700, t + 0.18)
      perc(g, t, 0.16 * vel, 0.32, 0.002)
      o.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(g); g.connect(pn); pn.connect(s.duck)
      sendTo(s, pn, s.rev, rev, extra); sendTo(s, pn, s.dly, 0.18, extra)
      voice(s, [g2, lp, g, pn].concat(extra), [o, o2], t, t + 0.4)
    }

    // the vocal chop: two saws through formant bandpasses, vowel morphing over the note
    function chop(s, t, n, dur, opt) {
      const f = hz(n.midi), A = VOWELS[n.vowel], Bv = VOWELS[n.to || n.vowel]
      const o = oscN('sawtooth', f), o2 = oscN('sawtooth', f), lfo = oscN('sine', 5.2), lg = gain(9)
      o2.detune.value = 9
      if (opt.glide && opt.glide !== n.midi) { o.frequency.setValueAtTime(hz(opt.glide), t); o.frequency.exponentialRampToValueAtTime(f, t + 0.04); o2.frequency.setValueAtTime(hz(opt.glide), t); o2.frequency.exponentialRampToValueAtTime(f, t + 0.04) }
      lfo.connect(lg); lg.connect(o.detune); lg.connect(o2.detune)
      const mix = gain(1), f1 = filt('bandpass', A[0], 7), f2 = filt('bandpass', A[1], 10), g1 = gain(1), g2 = gain(0.8)
      const air = filt('highpass', 3200, 0.7), ga = gain(0.06)
      f1.frequency.setValueAtTime(A[0], t); f1.frequency.linearRampToValueAtTime(Bv[0], t + dur)
      f2.frequency.setValueAtTime(A[1], t); f2.frequency.linearRampToValueAtTime(Bv[1], t + dur)
      o.connect(mix); o2.connect(mix)
      mix.connect(f1); mix.connect(f2); mix.connect(air)
      f1.connect(g1); f2.connect(g2); air.connect(ga)
      const env = gain(0), pn = pan(opt.side || 0), extra = []
      g1.connect(env); g2.connect(env); ga.connect(env)
      const lvl = opt.level, rel = 0.05
      env.gain.setValueAtTime(0.0001, t); env.gain.linearRampToValueAtTime(lvl, t + 0.008)
      env.gain.setValueAtTime(lvl, t + 0.01); env.gain.linearRampToValueAtTime(lvl * 0.7, t + Math.max(0.02, dur - rel))
      env.gain.linearRampToValueAtTime(0.0001, t + dur)
      env.connect(pn); pn.connect(s.lead)
      sendTo(s, pn, s.rev, opt.rev, extra); sendTo(s, pn, s.dly, opt.echo == null ? 0.22 : opt.echo, extra)
      voice(s, [lg, mix, f1, f2, g1, g2, air, ga, env, pn].concat(extra), [o, o2, lfo], t, t + dur + 0.02)
    }

    // ----- sfx: edit-style hits, they go to s.fx / s.post, never through the duck or the tape -----
    // automate a param from a function of ctx time, starting late if the session began mid-effect
    function ramp(p, t0, t1, from, fn, n) {
      const a = Math.max(t0, from); if (t1 - a < 0.005) return
      n = n || 64; const c = new Float32Array(n)
      for (let i = 0; i < n; i++) c[i] = fn(a + (t1 - a) * i / (n - 1))
      p.value = c[0]; p.setValueCurveAtTime(c, a, t1 - a)
    }
    const noiseAt = (t, loop) => { const b = noiseSrc(null, loop); b.off = ((t * 7.31) % 1) * 1.5; return b } // a different slice of noise each time

    // reveal: 808 boom + beater knock + a tight two-layer snap, and everything musical ducks under it
    function impact(s, t, str, last) {
      const k = 0.45 + 0.55 * str, extra = []
      const dur = last ? 2.4 : 0.55 + 0.9 * str
      const o = oscN('sine', 200), drive = gain(1.8), ws = ctx.createWaveShaper(), g = gain(0)
      ws.curve = subCurve
      o.frequency.setValueAtTime(210, t); o.frequency.exponentialRampToValueAtTime(58, t + 0.055); o.frequency.exponentialRampToValueAtTime(41, t + dur)
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.62 * k, t + 0.003); g.gain.setTargetAtTime(0.0001, t + 0.09, dur / 4.5)
      o.connect(drive); drive.connect(ws); ws.connect(g); g.connect(s.post)
      voice(s, [drive, ws, g], [o], t, t + 0.09 + dur)
      const b = oscN('triangle', 1400), bg = gain(0) // the knock a phone speaker can actually play
      b.frequency.setValueAtTime(1500, t); b.frequency.exponentialRampToValueAtTime(130, t + 0.03)
      perc(bg, t, 0.42 * k, 0.045, 0.0006)
      b.connect(bg); bg.connect(s.post)
      voice(s, [bg], [b], t, t + 0.06)
      const n = noiseAt(t), bp = filt('bandpass', 1900, 0.9), ng = gain(0), hp = filt('highpass', 5200, 0.7), hg = gain(0)
      const p = ng.gain, v = 0.75 * k
      p.setValueAtTime(0.0001, t); p.linearRampToValueAtTime(v, t + 0.001); p.exponentialRampToValueAtTime(v * 0.2, t + 0.007)
      p.linearRampToValueAtTime(v * 0.85, t + 0.011); p.exponentialRampToValueAtTime(0.0001, t + 0.15 + 0.08 * str)
      perc(hg, t, 0.32 * k, 0.18 + (last ? 0.6 : 0.25 * str), 0.0005)
      n.connect(bp); bp.connect(ng); ng.connect(s.post); n.connect(hp); hp.connect(hg); hg.connect(s.post)
      sendTo(s, ng, s.rev, 0.55 * k, extra); sendTo(s, hg, s.rev, (last ? 0.9 : 0.4) * k, extra)
      voice(s, [bp, ng, hp, hg].concat(extra), [n], t, t + 0.9)
      const m = s.mus.gain // sidechain: the bed gets out of the way, then breathes back
      m.setTargetAtTime(1 - 0.7 * k, t, 0.003); m.setTargetAtTime(1, t + 0.07, 0.1 + 0.12 * str)
    }

    // half a bar before a big reveal: noise sweep + a pitch riser in the song's key, cut dead before the hit,
    // and the music pulls out for the last sixteenth so the hit lands in a hole
    function preRise(s, t0, t1) {
      const n = noiseAt(t0, true), bp = filt('bandpass', 500, 3), g = gain(0), extra = []
      bp.frequency.setValueAtTime(500, t0); bp.frequency.exponentialRampToValueAtTime(8500, t1)
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.55, t1 - 0.014); g.gain.linearRampToValueAtTime(0.0001, t1 - 0.003)
      const f0 = hz(48 + song.rootPc), a = oscN('sawtooth', f0), a2 = oscN('sawtooth', f0), lp = filt('lowpass', 900, 2.5), tg = gain(0)
      a2.detune.value = 16
      for (const o of [a, a2]) { o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(f0 * 4, t1) }
      lp.frequency.setValueAtTime(700, t0); lp.frequency.exponentialRampToValueAtTime(7000, t1)
      tg.gain.setValueAtTime(0.0001, t0); tg.gain.exponentialRampToValueAtTime(0.09, t1 - 0.014); tg.gain.linearRampToValueAtTime(0.0001, t1 - 0.003)
      n.connect(bp); bp.connect(g); g.connect(s.fx); a.connect(lp); a2.connect(lp); lp.connect(tg); tg.connect(s.fx)
      sendTo(s, g, s.rev, 0.3, extra)
      voice(s, [bp, g, lp, tg].concat(extra), [n, a, a2], t0, t1)
      s.mus.gain.setTargetAtTime(0.1, t1 - S16, 0.012)
    }

    // transition: a band of noise flying past, peaking exactly on the section start, panning across,
    // with a low air layer and a reverse-cymbal sheen that stops on the peak
    function whoosh(s, tp, len, lvl, from) {
      const t0 = tp - len, tail = 0.32, t1 = tp + tail, a = Math.max(t0, from)
      if (t1 - a < 0.05) return
      const env = x => x < tp ? Math.pow(clamp((x - t0) / len, 0, 1), 2.6) : Math.exp(-5 * (x - tp) / tail)
      const fr = x => x < tp ? 280 * Math.pow(22, Math.pow(clamp((x - t0) / len, 0, 1), 1.5)) : 6160 * (1 + 0.5 * (x - tp) / tail)
      const n = noiseAt(tp, true), bp = filt('bandpass', 300, 1.7), g = gain(0), lp = filt('lowpass', 200, 0.9), lg = gain(0), pn = pan(0), extra = []
      ramp(bp.frequency, t0, t1, a, fr); ramp(g.gain, t0, t1, a, x => lvl * env(x))
      ramp(lp.frequency, t0, t1, a, x => fr(x) / 5); ramp(lg.gain, t0, t1, a, x => 0.9 * lvl * env(x))
      if (pn.pan) ramp(pn.pan, t0, t1, a, x => -0.65 + 1.3 * clamp((x - t0) / (len + tail), 0, 1))
      n.connect(bp); bp.connect(g); g.connect(pn); n.connect(lp); lp.connect(lg); lg.connect(pn); pn.connect(s.fx)
      sendTo(s, pn, s.rev, 0.22, extra)
      voice(s, [bp, g, lp, lg, pn].concat(extra), [n], a, t1)
      const sd = Math.min(tp - a, B.swell.duration) // slow tempos: the sheen is never longer than its buffer
      if (sd > 0.05) swell(s, tp - sd, B.swell.duration - sd, sd, lvl * 0.3)
    }
    function swell(s, t, offset, dur, lvl) {
      const b = noiseSrc(B.swell), hp = filt('highpass', 2600, 0.7), g = gain(lvl), extra = []
      b.connect(hp); hp.connect(g); g.connect(s.fx); sendTo(s, g, s.rev, 0.4, extra)
      s.srcs.add(b); live++
      b.onended = () => { s.srcs.delete(b); live--; [b, hp, g].concat(extra).forEach(n => { try { n.disconnect() } catch (e) {} }) }
      b.start(t, offset, dur)
    }

    // tape stop into the outro: a growing delay bends the whole bed down to a halt (pitch falls 1 -> 0
    // linearly), the gate closes on the last half, then everything snaps back clean for the outro
    function tapeStop(s, t0, t1) {
      const T = t1 - t0, n = 64, c = new Float32Array(n)
      for (let i = 0; i < n; i++) { const u = T * i / (n - 1); c[i] = u * u / (2 * T) }
      const d = s.tapeD.delayTime
      d.setValueCurveAtTime(c, t0, T); d.setValueAtTime(0, t1 + 0.002)
      const g = s.tapeG.gain
      g.setValueAtTime(1, t0 + T * 0.45); g.linearRampToValueAtTime(0.0001, t1)
      g.setValueAtTime(0.0001, t1 + 0.002); g.linearRampToValueAtTime(1, t1 + 0.008)
    }
    function riser(s, t0, t1, frac) {
      if (t1 - t0 < 0.05) return
      const n = noiseSrc(null, true), bp = filt('bandpass', 400, 2.5), g = gain(0), extra = []
      const f0 = 350 * Math.pow(9000 / 350, frac), g0 = 0.002 + 0.2 * Math.pow(frac, 2)
      bp.frequency.setValueAtTime(f0, t0); bp.frequency.exponentialRampToValueAtTime(9000, t1)
      g.gain.setValueAtTime(g0, t0); g.gain.exponentialRampToValueAtTime(0.2, t1 - 0.01); g.gain.linearRampToValueAtTime(0, t1)
      n.connect(bp); bp.connect(g); g.connect(s.sfx); sendTo(s, g, s.rev, 0.5, extra)
      voice(s, [bp, g].concat(extra), [n], t0, t1)
    }
    function crackle(s, t0, t1) {
      if (t1 - t0 < 0.1) return
      const b = noiseSrc(B.crackle, true), hp = filt('highpass', 700, 0.5), lp = filt('lowpass', 9000), g = gain(0)
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.55, t0 + 0.4)
      g.gain.setValueAtTime(0.55, Math.max(t0 + 0.4, t1 - 1)); g.gain.linearRampToValueAtTime(0, t1)
      b.connect(hp); hp.connect(lp); lp.connect(g); g.connect(s.sfx)
      voice(s, [hp, lp, g], [b], t0, t1)
    }

    // ----- timeline -----
    const ctxT = tl => anchorCtx + (tl - anchorTl)
    function secAt(tl) { let i = 0; for (let j = 0; j < S.length; j++) if (S[j].at <= tl + 1e-6) i = j; return i }
    const LP = { intro: 520, build: 650, drop: 4200, break: 2200, outro: 5200 }

    function enter(s, si, tl) { // section starts (or the session starts inside it)
      const sec = S[si], t = ctxT(tl), m = sec.mode, end = Math.min(sec.end, total)
      const f = s.chordLP.frequency
      const frac = sec.end > sec.at ? clamp((tl - sec.at) / (sec.end - sec.at), 0, 1) : 0
      if (m === 'build') {
        f.setValueAtTime(LP.build * Math.pow(7500 / LP.build, frac), t); f.exponentialRampToValueAtTime(7500, ctxT(end))
        riser(s, t, ctxT(end), frac)
      } else if (m === 'outro') {
        f.setValueAtTime(LP.outro, t); f.exponentialRampToValueAtTime(900, ctxT(total))
      } else f.setValueAtTime(LP[m], t)
      if (m === 'intro') crackle(s, t, ctxT(end))
      s.revOut.gain.setTargetAtTime(m === 'break' ? 1.5 : m === 'outro' ? 1.2 : m === 'intro' ? 1 : 0.75, t, 0.15)
    }

    function segment(s, a, b) { // chords, pads and sub for [a, b)
      const si = secAt(a), sec = S[si], m = sec.mode
      const ch = song.chords[Math.floor(a / BAR + 1e-6) % 4]
      const t0 = ctxT(a), t1 = ctxT(b)
      if (m === 'intro') supersaw(s, ch.pad, t0, t1, { level: 0.5, rev: 0.6, env: padEnv(0.5, 0.7, 1.2) })
      else if (m === 'build') {
        const prog = clamp((a - sec.at) / Math.max(0.01, sec.end - sec.at), 0, 1)
        supersaw(s, ch.pad, t0, t1, { level: 0.55, rev: 0.5, env: padEnv(0.5 + 0.2 * prog, 0.3, 0.8) })
      } else if (m === 'drop') {
        supersaw(s, ch.pad.concat(ch.pad[0] + 12), t0, t1, { level: 0.8, wide: true, rev: 0.3, env: stabEnv(0.8, a, b) })
        sub(s, t0, t1, ch.bass, 0.62)
      } else if (m === 'break') {
        supersaw(s, ch.pad, t0, t1, { level: 0.6, rev: 1.1, env: padEnv(0.55, 0.35, 1.8) })
        sub(s, t0, t1, ch.bass, 0.3)
      } else if (m === 'outro') {
        if (a <= sec.at + 1e-6 || a === s.from) { // one big chord rings out to the end
          const end = ctxT(total)
          supersaw(s, song.tonic.slice(0, 5), t0, end, { level: 0.85, wide: true, rev: 1.2, env: (p, x, y) => {
            p.setValueAtTime(0.0001, x); p.linearRampToValueAtTime(0.85, x + 0.02); p.exponentialRampToValueAtTime(0.3, x + 1.5)
            p.exponentialRampToValueAtTime(0.0005, y); return y } })
          const subEnd = Math.min(end, t0 + 4)
          sub(s, t0, subEnd, song.tonic[5] - 12 < 28 ? song.tonic[5] : song.tonic[5] - 12, 0.5)
        }
      }
    }

    function step(s, n) {
      const tl = n * S16
      if (tl >= total - 1e-6) return
      const si = secAt(tl), sec = S[si], m = sec.mode
      const p = ((n % 16) + 16) % 16, rel = n - sec.step0
      const t = ctxT(tl), swing = (p % 2 ? 0.22 * S16 : 0)
      const ch = song.chords[Math.floor(n / 16) % 4]
      const left = sec.end - tl

      if (m === 'build') {
        const prog = clamp((tl - sec.at) / Math.max(0.01, sec.end - sec.at), 0, 1)
        if (p % 2 === 0 || prog > 0.5) hat(s, t + swing, (p % 4 === 2 ? 0.8 : 0.5) * (0.4 + 0.6 * prog), false, p % 4 === 2 ? 0.2 : -0.15)
        if (p % 2 === 0) pluck(s, t, ch.arp[[0, 2, 4, 1, 3, 4, 2, 1][(p / 2) % 8]] + 12, 0.7, 0.35, (p % 4 ? 0.3 : -0.3))
        if (left <= BAR + 1e-6 && sec.end < total) { // clap roll into the drop
          const every = left > BAR / 2 ? 4 : left > BAR / 4 ? 2 : 1
          if (p % every === 0) clap(s, t, 0.25 + 0.55 * (1 - left / BAR), 0.3)
        }
      } else if (m === 'drop') {
        const kicks = (Math.floor(n / 16) % 4 === 3) ? [0, 6, 10, 14] : [0, 6, 10]
        if (kicks.includes(p)) {
          kick(s, t, 1)
          const f = s.chordLP.frequency; f.setValueAtTime(1100, t); f.exponentialRampToValueAtTime(LP.drop, t + 0.22)
        }
        if (p === 4 || p === 12) clap(s, t, 0.9)
        hat(s, t + swing, p % 4 === 2 ? 0.9 : p % 2 ? 0.4 : 0.6, false, p % 2 ? 0.25 : -0.2)
        if (p % 4 === 2 && sec.ord > 0) hat(s, t, 0.5, true, 0.3)
        if (rel % 2 === 0) {
          const idx = (rel / 2) % 16, nt = song.motif[idx]
          if (nt) {
            const prev = song.motif[(idx + 15) % 16]
            chop(s, t, nt, nt.len * 2 * S16 * 0.92, { level: 0.5, rev: 0.25, glide: prev && prev.midi, side: 0 })
          }
          if (sec.ord > 0 && nt) pluck(s, t + 3 * S16, nt.midi + 12, 0.35, 0.3, 0.4)
        }
      } else if (m === 'break') {
        if (rel % 4 === 0) {
          const idx = (rel / 4) % 16, nt = song.motif[idx]
          if (nt) chop(s, t, nt, nt.len * 4 * S16 * 0.9, { level: 0.42, rev: 1.0, echo: 0.35, side: idx % 2 ? 0.25 : -0.25 })
        }
      } else if (m === 'outro') {
        if (rel % 2 === 0 && rel / 2 < 16) {
          const idx = rel / 2, nt = song.motif[idx]
          if (nt) chop(s, t, nt, nt.len * 2 * S16 * 0.92, { level: 0.42, rev: 0.8, echo: 0.3, glide: idx && song.motif[idx - 1] && song.motif[idx - 1].midi })
        }
      }
    }

    // ----- scheduler -----
    const LOOK = 0.15, TICK = 25
    function begin(fromT) {
      if (sess) killSession(sess, 0.02)
      const s = sess = makeSession()
      s.from = fromT
      anchorTl = fromT
      anchorCtx = ctx.currentTime + (offline ? 0 : 0.06)
      // build the list of one-off events from fromT on
      const ev = []
      const si0 = secAt(fromT)
      ev.push({ tl: fromT, o: 0, fn: () => enter(s, si0, fromT) })
      S.forEach((sec, i) => {
        if (sec.at > fromT + 1e-6 && sec.at < total) ev.push({ tl: sec.at, o: 0, fn: () => enter(s, i, sec.at) })
        const rv = sec.reveal
        if (rv != null && rv >= fromT - 1e-6 && rv < total) {
          ev.push({ tl: rv, o: 2, fn: () => impact(s, ctxT(rv), sec.strength, sec.mode === 'outro') })
          const rs = Math.max(rv - BAR / 2, sec.at + 0.05) // the riser stays inside its own section
          if (sec.strength >= 0.9 && rv - rs >= BAR / 4 - 1e-6 && rs >= fromT - 1e-6) ev.push({ tl: rs, o: 3, fn: () => preRise(s, ctxT(rs), ctxT(rv)) })
        }
        if (i > 0 && sec.at > 0.5 && sec.at > fromT + 0.1 && sec.at < total) {
          const len = Math.min(BAR / 2, sec.at - S[i - 1].at), st = sec.at - len, lv = 0.32 + 0.2 * (sec.strength || 0.5)
          const from = Math.max(st, fromT)
          ev.push({ tl: from, o: 3, fn: () => whoosh(s, ctxT(sec.at), len, lv, ctxT(from)) })
          if (sec.mode === 'outro' && S[i - 1].mode !== 'outro' && st >= fromT - 1e-6) ev.push({ tl: st, o: 3, fn: () => tapeStop(s, ctxT(st), ctxT(sec.at)) })
        }
      })
      // segment boundaries: bars and section starts
      const cuts = new Set([fromT])
      for (let b = Math.ceil(fromT / BAR - 1e-6) * BAR; b < total; b += BAR) if (b > fromT + 1e-6) cuts.add(+b.toFixed(6))
      S.forEach(sec => { if (sec.at > fromT + 1e-6 && sec.at < total) cuts.add(sec.at) })
      const cl = [...cuts].sort((a, b) => a - b)
      cl.forEach((a, i) => { const b = i + 1 < cl.length ? cl[i + 1] : total; ev.push({ tl: a, o: 1, fn: () => segment(s, a, b) }) })
      ev.sort((a, b) => a.tl - b.tl || a.o - b.o)
      s.ev = ev; s.ei = 0
      s.next = Math.ceil(fromT / S16 - 1e-6)
    }

    function pump() {
      const s = sess; if (!s || state !== 'playing') return
      const horizon = offline ? total + 1 : (ctx.currentTime + LOOK - anchorCtx) + anchorTl
      const late = (ctx.currentTime - 0.05 - anchorCtx) + anchorTl
      while (s.ei < s.ev.length && s.ev[s.ei].tl < horizon) { const e = s.ev[s.ei++]; try { e.fn() } catch (err) { console.error(err) } }
      while (s.next * S16 < horizon && s.next * S16 < total) {
        const n = s.next++
        if (!offline && n * S16 < late) continue // the tab stalled, skip rather than pile up
        try { step(s, n) } catch (err) { console.error(err) }
      }
      if (s.ei >= s.ev.length && s.next * S16 >= total) stopTimer() // nothing left to schedule
    }

    function startTimer() { stopTimer(); if (!offline) timer = setInterval(pump, TICK) }
    function stopTimer() { if (timer) clearInterval(timer); timer = null }

    function unlock() {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback' } catch (e) {} // ios: play through the silent switch
      try { const b = ctx.createBuffer(1, 1, ctx.sampleRate), src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); src.start(0) } catch (e) {}
    }

    function now() {
      if (state === 'idle') return 0
      if (state !== 'playing' || !ctx) return frozenTl
      return Math.max(anchorTl, anchorTl + (ctx.currentTime - anchorCtx))
    }

    const engine = {
      start(fromT) {
        fromT = clamp(+fromT || 0, 0, total)
        if (!init()) return
        if (!offline) { unlock(); if (ctx.state !== 'running' && ctx.resume) quiet(ctx.resume()) }
        if (suspendT) { clearTimeout(suspendT); suspendT = null }
        state = 'playing'
        begin(fromT)
        pump(); startTimer()
      },
      pause() {
        if (state !== 'playing') return
        frozenTl = now(); state = 'paused'; stopTimer()
        killSession(sess, 0.03); sess = null
        if (!offline) suspendT = setTimeout(() => { suspendT = null; if (state === 'paused' && ctx.suspend) quiet(ctx.suspend()) }, 80)
      },
      resume() {
        if (state !== 'paused') return
        if (suspendT) { clearTimeout(suspendT); suspendT = null }
        if (!offline && ctx.state !== 'running' && ctx.resume) quiet(ctx.resume())
        state = 'playing'
        begin(frozenTl); pump(); startTimer()
      },
      stop() {
        if (state === 'idle') return
        frozenTl = now(); state = 'stopped'; stopTimer()
        killSession(sess, 0.05); sess = null
      },
      now,
      setMuted(m) {
        muted = !!m
        if (muteG) muteG.gain.setTargetAtTime(muted ? 0 : 1, ctx.currentTime, 0.03)
      },
      stream() { if (!init()) return null; return streamDest ? streamDest.stream : null },
      level() {
        if (!analyser || state !== 'playing') { lvl *= 0.85; return lvl }
        if (analyser.getFloatTimeDomainData) analyser.getFloatTimeDomainData(fbuf)
        else { const b = new Uint8Array(fbuf.length); analyser.getByteTimeDomainData(b); for (let i = 0; i < b.length; i++) fbuf[i] = (b[i] - 128) / 128 }
        let p = 0
        for (let i = 0; i < fbuf.length; i++) p += fbuf[i] * fbuf[i]
        const db = 10 * Math.log10(p / fbuf.length + 1e-12)
        const v = clamp((db + 24) / 18, 0, 1)
        lvl += (v - lvl) * (v > lvl ? 0.6 : 0.15)
        return lvl
      },
      tick() {
        if (!ctx || state !== 'playing' || !sess) return
        const t = ctx.currentTime
        if (t - lastTick < 0.045) return
        // a dry edit snap: woody knock + a tight band of noise + a hair of click on top.
        // first word after a pause is the accent, the rest sit lower and wander a little in pitch and pan
        const accent = t - lastTick > 0.4
        lastTick = t
        const s = sess, at = t + 0.004, R = tickR
        const vel = (accent ? 1 : 0.62 + 0.25 * R()) * TICK_LVL, pf = 1 + (R() - 0.5) * 0.16
        const o = oscN('sine', 640 * pf), og = gain(0)
        o.frequency.setValueAtTime(660 * pf, at); o.frequency.exponentialRampToValueAtTime(230 * pf, at + 0.022)
        perc(og, at, 0.42 * vel, 0.035, 0.0006)
        const n = noiseSrc(); n.off = R() * 1.8
        const bp = filt('bandpass', 2300 * pf, 2.4), ng = gain(0), hp = filt('highpass', 5000), cg = gain(0)
        perc(ng, at, 1.1 * vel, 0.02, 0.0004)
        perc(cg, at, 0.35 * vel, 0.004, 0.0002)
        const pn = pan((R() - 0.5) * 0.35)
        o.connect(og); og.connect(pn); n.connect(bp); bp.connect(ng); ng.connect(pn); n.connect(hp); hp.connect(cg); cg.connect(pn)
        pn.connect(s.fx)
        voice(s, [og, bp, ng, hp, cg, pn], [o, n], at, at + 0.05)
      },
      get ended() { return now() >= total },
      get muted() { return muted },
      get voices() { return live }, // sources alive right now, for debugging
      info: { key: song.key, progression: song.progression, motif: song.motifText, bpm, total },
    }
    return engine
  }

  if (typeof window !== 'undefined') window.WrappedAudio = { create }
})()

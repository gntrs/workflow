import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextFeed, parseTime } from './lib/time.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = process.env.PORT === undefined || process.env.PORT === '' ? 4310 : Number(process.env.PORT);
const dataPath = path.resolve(root, process.env.DATA || 'data/db.json');

function load() {
  return JSON.parse(fs.readFileSync(dataPath, 'utf8'));
}

function save(db) {
  fs.writeFileSync(dataPath, JSON.stringify(db, null, 2) + '\n');
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', (c) => {
      text += c;
      if (text.length > 100000) reject(new Error('too big'));
    });
    req.on('end', () => {
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

function nextId(list, prefix) {
  let max = 0;
  for (const item of list) {
    const n = Number(String(item.id).replace(prefix, ''));
    if (n > max) max = n;
  }
  return prefix + (max + 1);
}

const isGrams = (g) => typeof g === 'number' && Number.isFinite(g) && g > 0 && g <= 500;
const isTimes = (t) => Array.isArray(t) && t.length > 0 && t.every((x) => typeof x === 'string' && parseTime(x));

function history(feeds) {
  const byDay = new Map();
  for (const f of feeds) {
    const date = f.at.slice(0, 10);
    if (!byDay.has(date)) byDay.set(date, []);
    byDay.get(date).push(f);
  }
  return [...byDay.keys()]
    .sort()
    .reverse()
    .map((date) => ({ date, feeds: byDay.get(date).sort((a, b) => b.at.localeCompare(a.at)) }));
}

const statics = {
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  if (m === 'GET' && (p === '/' || p === '/index.html')) {
    const { settings } = load();
    const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8')
      .replaceAll('{{household}}', escapeHtml(settings.household))
      .replaceAll('{{timezone}}', escapeHtml(settings.timezone));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  if (m === 'GET' && statics[p]) {
    const [file, type] = statics[p];
    res.writeHead(200, { 'content-type': type });
    return res.end(fs.readFileSync(path.join(root, 'public', file)));
  }

  if (m === 'GET' && p === '/api/next') {
    const db = load();
    return send(res, 200, nextFeed(db.schedules, db.settings.timezone));
  }

  if (m === 'POST' && p === '/api/feed') {
    const body = await readBody(req);
    const db = load();
    if (db.settings.device && db.settings.device.online === false) {
      return send(res, 503, { error: 'device offline' });
    }
    let grams = body.grams;
    if (grams === undefined) {
      const first = db.schedules.find((s) => s.enabled);
      grams = first ? first.grams : 20;
    }
    if (!isGrams(grams)) return send(res, 400, { error: 'grams must be a number between 1 and 500' });
    const feed = { id: nextId(db.feeds, 'f'), at: new Date().toISOString(), grams, source: 'manual' };
    db.feeds.push(feed);
    save(db);
    return send(res, 201, { feed });
  }

  if (m === 'GET' && p === '/api/history') {
    const db = load();
    return send(res, 200, { days: history(db.feeds) });
  }

  if (m === 'GET' && p === '/api/schedules') {
    return send(res, 200, { schedules: load().schedules });
  }

  if (m === 'POST' && p === '/api/schedules') {
    const body = await readBody(req);
    if (typeof body.name !== 'string' || !body.name.trim()) return send(res, 400, { error: 'name is required' });
    if (!isTimes(body.times)) return send(res, 400, { error: 'times must be a list of HH:MM' });
    if (!isGrams(body.grams)) return send(res, 400, { error: 'grams must be a number between 1 and 500' });
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled must be true or false' });
    const db = load();
    const schedule = {
      id: nextId(db.schedules, 's'),
      name: body.name.trim(),
      times: body.times,
      grams: body.grams,
      enabled: body.enabled !== false,
    };
    db.schedules.push(schedule);
    save(db);
    return send(res, 201, { schedule });
  }

  const sm = /^\/api\/schedules\/([^/]+)$/.exec(p);
  if (m === 'PATCH' && sm) {
    const body = await readBody(req);
    const db = load();
    const schedule = db.schedules.find((s) => s.id === decodeURIComponent(sm[1]));
    if (!schedule) return send(res, 404, { error: 'schedule not found' });
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled must be true or false' });
    if (body.times !== undefined && !isTimes(body.times)) return send(res, 400, { error: 'times must be a list of HH:MM' });
    if (body.grams !== undefined && !isGrams(body.grams)) return send(res, 400, { error: 'grams must be a number between 1 and 500' });
    for (const k of ['enabled', 'times', 'grams']) if (body[k] !== undefined) schedule[k] = body[k];
    save(db);
    return send(res, 200, { schedule });
  }

  send(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const bad = err.message === 'bad json' || err.message === 'too big';
    send(res, bad ? 400 : 500, { error: bad ? err.message : 'server error' });
    if (!bad) console.error(err);
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`feeder listening on http://127.0.0.1:${server.address().port}`);
});

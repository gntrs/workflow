import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// starts server.mjs on a free port (PORT=0) with a temp copy of the db.
// edit(db) can change the copy before the server starts.
export async function startServer(edit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feeder-test-'));
  const dataPath = path.join(dir, 'db.json');
  const db = JSON.parse(fs.readFileSync(path.join(root, 'data/db.json'), 'utf8'));
  if (edit) edit(db);
  fs.writeFileSync(dataPath, JSON.stringify(db, null, 2));

  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: '0', DATA: dataPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const base = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('server did not start: ' + out)), 5000);
    child.stdout.on('data', (c) => {
      out += c;
      const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${m[1]}`);
      }
    });
    child.stderr.on('data', (c) => { out += c; });
    child.on('exit', (code) => reject(new Error(`server exited ${code}: ${out}`)));
  });

  async function api(method, p, body) {
    const r = await fetch(base + p, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text };
  }

  function stop() {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { base, dataPath, api, stop };
}

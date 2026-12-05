import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer } from '../lib/test-server.mjs';

test('feed now while the device is offline is a 503', async () => {
  const srv = await startServer((db) => { db.settings.device.online = false; });
  try {
    const before = JSON.parse(fs.readFileSync(srv.dataPath, 'utf8')).feeds.length;
    const { status, json } = await srv.api('POST', '/api/feed', {});
    assert.equal(status, 503);
    assert.deepEqual(json, { error: 'device offline' });
    const after = JSON.parse(fs.readFileSync(srv.dataPath, 'utf8')).feeds.length;
    assert.equal(after, before);
  } finally {
    srv.stop();
  }
});

test('no enabled schedules means no next feed', async () => {
  const srv = await startServer((db) => { for (const s of db.schedules) s.enabled = false; });
  try {
    const { status, json } = await srv.api('GET', '/api/next');
    assert.equal(status, 200);
    assert.deepEqual(json, { at: null });
  } finally {
    srv.stop();
  }
});

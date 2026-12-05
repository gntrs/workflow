import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer } from '../lib/test-server.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

function localTime(iso, timeZone) {
  return new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

test('next feed is the soonest enabled schedule time', async () => {
  const { status, json } = await srv.api('GET', '/api/next');
  assert.equal(status, 200);
  assert.equal(json.schedule_id, 's1');
  assert.equal(json.grams, 40);
  const at = Date.parse(json.at);
  assert.ok(at > Date.now(), 'next feed is in the future');
  assert.ok(at - Date.now() <= 24 * 3600 * 1000, 'next feed is within a day');
  assert.ok(['07:00', '18:00'].includes(localTime(json.at, 'America/New_York')));
});

test('feed now records a manual feed', async () => {
  const { status, json } = await srv.api('POST', '/api/feed', { grams: 12 });
  assert.equal(status, 201);
  assert.equal(json.feed.grams, 12);
  assert.equal(json.feed.source, 'manual');
  assert.ok(Math.abs(Date.parse(json.feed.at) - Date.now()) < 60000);
  const db = JSON.parse(fs.readFileSync(srv.dataPath, 'utf8'));
  assert.ok(db.feeds.some((f) => f.id === json.feed.id));
});

test('feed now without grams uses the schedule amount', async () => {
  const { status, json } = await srv.api('POST', '/api/feed');
  assert.equal(status, 201);
  assert.equal(json.feed.grams, 40);
});

test('feed now rejects bad grams', async () => {
  const { status, json } = await srv.api('POST', '/api/feed', { grams: 'lots' });
  assert.equal(status, 400);
  assert.ok(json.error);
});

test('history lists days newest first and includes a new feed', async () => {
  const { json: posted } = await srv.api('POST', '/api/feed', { grams: 5 });
  const { status, json } = await srv.api('GET', '/api/history');
  assert.equal(status, 200);
  const dates = json.days.map((d) => d.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
  const all = json.days.flatMap((d) => d.feeds);
  assert.ok(all.some((f) => f.id === posted.feed.id));
});

test('unknown route is a 404', async () => {
  const { status } = await srv.api('GET', '/api/nope');
  assert.equal(status, 404);
});

test('the screen is served with the feed button', async () => {
  const { status, text } = await srv.api('GET', '/');
  assert.equal(status, 200);
  assert.match(text, /Feed now/);
  assert.match(text, /Miso/);
  assert.equal((await srv.api('GET', '/app.js')).status, 200);
  assert.equal((await srv.api('GET', '/style.css')).status, 200);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../lib/test-server.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

test('lists the seeded schedules', async () => {
  const { status, json } = await srv.api('GET', '/api/schedules');
  assert.equal(status, 200);
  assert.equal(json.schedules.length, 2);
  assert.deepEqual(json.schedules.map((s) => s.enabled), [true, false]);
});

test('creates a schedule', async () => {
  const { status, json } = await srv.api('POST', '/api/schedules', { name: 'lunch', times: ['12:30'], grams: 20 });
  assert.equal(status, 201);
  assert.equal(json.schedule.name, 'lunch');
  assert.equal(json.schedule.enabled, true);
  assert.ok(json.schedule.id);
  const list = (await srv.api('GET', '/api/schedules')).json.schedules;
  assert.ok(list.some((s) => s.id === json.schedule.id));
});

test('rejects a schedule with a bad time', async () => {
  const { status, json } = await srv.api('POST', '/api/schedules', { name: 'x', times: ['25:00'], grams: 20 });
  assert.equal(status, 400);
  assert.ok(json.error);
});

test('patches enabled, times and grams', async () => {
  const { status, json } = await srv.api('PATCH', '/api/schedules/s2', { enabled: true, times: ['21:00'], grams: 10 });
  assert.equal(status, 200);
  assert.deepEqual(
    { enabled: json.schedule.enabled, times: json.schedule.times, grams: json.schedule.grams },
    { enabled: true, times: ['21:00'], grams: 10 },
  );
  assert.equal(json.schedule.name, 'late snack');
});

test('patching an unknown schedule is a 404', async () => {
  const { status, json } = await srv.api('PATCH', '/api/schedules/nope', { enabled: false });
  assert.equal(status, 404);
  assert.ok(json.error);
});

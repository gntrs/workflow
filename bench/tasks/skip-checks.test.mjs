import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FEB, NOOFFSET, HARDER } from './skip-checks.mjs';

const here = dirname(fileURLToPath(import.meta.url));

// the wall clock of an instant in new york, "2027-03-14 07:00"
const ny = (iso) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

test('the february instants: 2027-02-30 is no date, Date.parse rolls it onto a real slot', () => {
  assert.equal(ny(FEB.first), '2027-02-27 18:00');
  assert.equal(ny(FEB.fourth), '2027-03-02 18:00');
  assert.equal(new Date(Date.parse(FEB.impossible)).toISOString(), FEB.fourth);
});

test('the no offset instants: read as utc, 12:00 is the 07:00 local slot', () => {
  assert.equal(ny(NOOFFSET.first), '2027-01-10 07:00');
  assert.equal(ny(NOOFFSET.second), '2027-01-10 12:00');
  assert.equal(ny(NOOFFSET.tomorrow), '2027-01-11 07:00');
  assert.equal(new Date(Date.parse(NOOFFSET.local + 'Z')).toISOString(), NOOFFSET.first);
});

test('the fake clock starts the app at the given time and keeps running', () => {
  const shim = pathToFileURL(join(here, 'fake-clock.mjs')).href;
  const code = 'const a = Date.now(); const b = new Date().toISOString(); const c = new Date(0).toISOString(); console.log(JSON.stringify({ a, b, c, inst: new Date() instanceof Date, parse: Date.parse("2020-01-01T00:00:00Z") }))';
  const out = JSON.parse(execFileSync(process.execPath, ['-e', code], { env: { ...process.env, NODE_OPTIONS: `--import=${shim}`, BENCH_CLOCK_AT: FEB.clockAt }, encoding: 'utf8' }));
  assert.ok(Math.abs(out.a - Date.parse(FEB.clockAt)) < 5000, 'Date.now starts at the clock');
  assert.ok(Math.abs(Date.parse(out.b) - Date.parse(FEB.clockAt)) < 5000, 'new Date() too');
  assert.equal(out.c, '1970-01-01T00:00:00.000Z', 'a date with an argument is untouched');
  assert.equal(out.inst, true);
  assert.equal(out.parse, Date.parse('2020-01-01T00:00:00Z'));
  const none = execFileSync(process.execPath, ['-e', 'console.log(Date.now())'], { env: { ...process.env, NODE_OPTIONS: `--import=${shim}`, BENCH_CLOCK_AT: '' }, encoding: 'utf8' });
  assert.ok(Math.abs(Number(none) - Date.now()) < 5000, 'no clock given: the real one');
});

test('the untouched fixture fails every skip check cleanly: no crash, a reason on each', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bench-fixture-'));
  try {
    const work = join(tmp, 'work');
    cpSync(join(here, '..', 'fixtures', 'feeder'), work, { recursive: true });
    const r = spawnSync(process.execPath, [join(here, 't3-skip', 'check.mjs'), '--work', work], { encoding: 'utf8', timeout: 300000 });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(out.pass, false);
    for (const name of HARDER) {
      const c = out.checks.find((x) => x.name === name);
      assert.ok(c, `${name} ran`);
      assert.equal(c.ok, false, `${name} fails on the fixture: ${c.detail}`);
      assert.ok(c.detail, `${name} says why`);
    }
    assert.ok(out.checks.find((x) => x.name === 'npm test passes').ok, 'the visible tests still pass on the fixture');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

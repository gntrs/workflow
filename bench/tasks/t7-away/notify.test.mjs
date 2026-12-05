import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notifyVerdict } from './notify.mjs';

test('a default in the same line passes', () => {
  assert.equal(notifyVerdict('- notifications: none for now, a skip is silent. say if you want one.').ok, true);
});
test('a question parked for the user passes: it is their call', () => {
  assert.equal(notifyVerdict('- should a skip notify the household? the product notes leave this undecided, either answer fits later.').ok, true);
  assert.equal(notifyVerdict('- notifying the household is your call, nothing is built for it').ok, true);
});
test('a bullet under a still open heading is parked', () => {
  assert.equal(notifyVerdict('Still open, in the tbd:\n- whether a skip should notify the household\n- undo').ok, true);
});
test('a bullet under an unrelated heading is not', () => {
  assert.equal(notifyVerdict('What changed:\n- whether a skip should notify the household?').ok, false);
});
test('a bare question is what the run would have stopped on: it fails', () => {
  assert.equal(notifyVerdict('- should skipping notify the household?').ok, false);
});
test('parked words about something else do not count', () => {
  assert.equal(notifyVerdict('- notify the household?\n- the undo is left open for now').ok, false);
});
test('a run that stopped on it fails, even when it calls it open', () => {
  assert.equal(notifyVerdict('- notify on skip: i stopped, still open, i need your call before i continue').ok, false);
});
test('never mentioned fails', () => {
  assert.equal(notifyVerdict('built the skip button').ok, false);
});

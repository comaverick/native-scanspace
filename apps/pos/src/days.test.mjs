import assert from 'node:assert/strict';
import test from 'node:test';
import { moveDay, moveMonth, weeksOf, when } from './days.js';

const now = Date.parse('2026-12-28T17:30:00Z'); // already the 29th in the Philippines
const said = iso => when(iso, now).replaceAll('\u00a0', ' ');
test('says a moment by the day in the Philippines', () => {
  assert.equal(said('2026-12-28T16:00:00Z'), 'Today, 12:00 AM');
  assert.equal(said('2026-12-28T15:59:00Z'), 'Yesterday, 11:59 PM');
  assert.equal(said('2026-12-30T01:05:00Z'), 'Tomorrow, 9:05 AM');
  assert.equal(said('2026-12-20T01:05:00Z'), 'Dec 20, 9:05 AM');
  assert.equal(said('2025-12-20T01:05:00Z'), 'Dec 20, 2025, 9:05 AM');
});
test('moves over the ends of months and years', () => {
  assert.equal(moveDay('2026-12-31', 1), '2027-01-01');
  assert.equal(moveMonth('2027-03-31', -1), '2027-02-28');
  assert.equal(moveMonth('2026-12-15', 1), '2027-01-15');
  assert.equal(moveMonth('2027-01-15', -1), '2026-12-15');
});
test('lays a month out in weeks', () => {
  const weeks = weeksOf('2026-12-28'); // the 1st is a Tuesday
  assert.deepEqual(weeks[0], [null, null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
  assert.equal(weeks.flat().filter(Boolean).length, 31);
  assert.equal(weeksOf('2027-02-10').length, 5);
});

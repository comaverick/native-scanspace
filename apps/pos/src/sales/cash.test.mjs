import assert from 'node:assert/strict';
import test from 'node:test';
import { isAmount, isPaid, likelyCash, toCash } from './cash.js';

test('the quick amounts cover the total, smallest first, none twice', () => {
  assert.deepEqual(likelyCash(438000), [438000, 440000, 450000, 500000]);
  assert.deepEqual(likelyCash(49500), [49500, 50000, 100000]);
  assert.deepEqual(likelyCash(100000), [100000]);
  assert.deepEqual(likelyCash(12345), [12345, 20000, 50000, 100000]);
});

test('an amount half typed is not paid until it covers the total', () => {
  assert.equal(isPaid('', 0), false);
  assert.equal(isPaid('.', 100), false);
  assert.equal(isPaid('495', 49500), true);
  assert.equal(isPaid('494.99', 49500), false);
  assert.equal(isPaid('4800016644443', 49500), false); // a barcode
  assert.equal(toCash('500.'), 500);
});

test('only an amount can be typed', () => {
  for (const text of ['', '5', '5.', '.5', '500.25']) assert.equal(isAmount(text), true, text);
  for (const text of ['5.255', '1.2.3', '-5', '5e3', 'abc']) assert.equal(isAmount(text), false, text);
});

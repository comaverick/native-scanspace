import assert from 'node:assert/strict';
import test from 'node:test';
import { quantityOf } from './quantity.js';

test('quantities read as English, and short units stay as typed', () => {
  const cases = [[1, 'piece', '1 piece'], [60, 'piece', '60 pieces'], [63, 'box', '63 boxes'], [0, 'can', '0 cans'], [2.5, 'kg', '2.5 kg'],
    [3, 'pcs', '3 pcs'], [4, 'sqm', '4 sqm'], [2, 'm', '2 m'], [2, 'foot', '2 feet'], [2, 'feet', '2 feet'], [5, 'pieces', '5 pieces']];
  for (const [count, unit, text] of cases) assert.equal(quantityOf(count, unit), text);
});

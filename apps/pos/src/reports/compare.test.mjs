import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byProduct, changeFrom } from './compare.js';

test('a change is measured against the period before', () => {
  assert.equal(changeFrom(1000, 1125), 13);
  assert.equal(changeFrom(1000, 250), -75);
  assert.equal(changeFrom(1000, 0), -100);
  assert.equal(changeFrom(0, 500), null);
  assert.equal(changeFrom(-200, 500), null); // more given back than sold
});

test('a product that is low at two branches is listed once, emptiest first', () => {
  const low = [{ id: 'drill', branchId: 'qc', available: 0 }, { id: 'sofa', branchId: 'bgc', available: 2 }, { id: 'drill', branchId: 'bgc', available: 5 }];
  assert.deepEqual(byProduct(low), [[low[0], low[2]], [low[1]]]);
  assert.deepEqual(byProduct([]), []);
});

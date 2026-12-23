import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scaleFor } from './scale.js';

test('a chart scale is round, starts at 0 and covers the highest day', () => {
  assert.deepEqual(scaleFor(3820), [0, 2000, 4000]);
  assert.deepEqual(scaleFor(6000), [0, 2000, 4000, 6000]);
  assert.deepEqual(scaleFor(0), [0, 1000]);
  assert.deepEqual(scaleFor(-50), [0, 1000]);
  for (const most of [0.5, 7, 99.99, 685, 12345.67, 1123625]) {
    const ticks = scaleFor(most);
    assert.ok(ticks.at(-1) >= most && ticks.length >= 3 && ticks.length <= 5, `${most}: ${ticks}`);
  }
});

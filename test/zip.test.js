import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, makeBatches } from '../public/zip.js';
test('crc32 matches the standard check value', () => assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926));
test('batches hold 50 photos, fewer when large', () => {
  const n = (count, size) => makeBatches(Array.from({ length: count }, () => ({ size }))).map((b) => b.length);
  assert.deepEqual(n(120, 25e6), [50, 50, 20]);
  assert.deepEqual(n(50, 25e6), [50]);
  assert.deepEqual(n(30, 120e6), [20, 10]);
  assert.deepEqual(n(0, 1), []);
});

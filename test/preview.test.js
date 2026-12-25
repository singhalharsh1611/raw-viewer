import test from 'node:test';
import assert from 'node:assert/strict';
import { reader, findPreview } from '../public/raw.js';
import { exposureLut } from '../public/exposure.js';
import { cr2, nef } from './fixtures.js';
const find = (buf) => findPreview(reader(async (o, l) => new Uint8Array(buf.subarray(o, o + l))));
for (const [name, make, orientation] of [['CR2', cr2, 6], ['NEF', nef, 8]]) {
  test(`${name}: finds the large JPEG, not the sensor data`, async () => {
    const buf = await make(), p = await find(buf);
    assert.deepEqual([p.w, p.h, p.orientation], [3000, 2000, orientation]);
    assert.deepEqual([...buf.subarray(p.off, p.off + 2)], [0xff, 0xd8]);
  });
}
test('dark photos are lifted, bright ones untouched', () => {
  const flat = (v) => new Uint8ClampedArray(40000).fill(v);
  const lut = exposureLut(flat(30));
  assert.ok(lut[30] > 60 && lut[0] === 0 && lut[255] === 255);
  assert.ok(lut.every((v, i) => !i || v >= lut[i - 1]));
  assert.equal(exposureLut(flat(150)), null);
});
test('damaged and non-raw files return null', async () => {
  assert.equal(await find(Buffer.from('hello world, not a raw')), null);
  assert.equal(await find(Buffer.from('II')), null);
  assert.equal(await find((await cr2()).subarray(0, 40)), null);
});

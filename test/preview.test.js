import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { reader, findPreview } from '../lib/raw.js';
import { render } from '../lib/preview.js';
import { cr2, nef, jpeg } from './fixtures.js';
const find = (buf) => findPreview(reader(async (o, l) => buf.subarray(o, o + l)));

for (const [name, make, orientation] of [['CR2', cr2, 6], ['NEF', nef, 8]]) {
  test(`${name}: finds the large JPEG, not the sensor data`, async () => {
    const buf = await make(), p = await find(buf);
    assert.deepEqual([p.w, p.h, p.orientation], [3000, 2000, orientation]);
    const m = await sharp(await render(buf.subarray(p.off, p.off + p.len), { angle: 90, auto: true })).metadata();
    assert.equal(m.height, 1600); // upright and full frame
    assert.ok(Math.abs(m.width / m.height - 2 / 3) < 0.01);
  });
}
test('dark photos are lifted, bright ones untouched', async () => {
  const mean = async (b) => (await sharp(b).stats()).channels[0].mean;
  const dark = await jpeg(400, 300), light = await jpeg(400, 300, { r: 150, g: 150, b: 150 });
  assert.ok(await mean(await render(dark, { auto: true })) > 1.5 * await mean(dark));
  assert.ok(Math.abs(await mean(await render(light, { auto: true })) - 150) < 3);
});
test('damaged and non-raw files return null', async () => {
  assert.equal(await find(Buffer.from('hello world, not a raw')), null);
  assert.equal(await find((await cr2()).subarray(0, 40)), null);
});

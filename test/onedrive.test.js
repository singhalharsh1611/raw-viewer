import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLDER_ID, parseOneDrive, rotationMark } from '../public/onedrive.js';
import { POST } from '../api/onedrive.js';
const share = 'cABCDEFG_-hijklmnopqrstuvwxyz0123456789', id = `onedrive!college-my!personal!some_person_college_in!${share}`;

test('OneDrive links: the short form and the address-bar form give the same folder', () => {
  const site = 'https://college-my.sharepoint.com';
  for (const l of [`${site}/:f:/g/personal/some_person_college_in/${share}?e=abc123`,
    `${site}/:f:/r/personal/some_person_college_in/_layouts/15/onedrive.aspx?id=%2Fpersonal%2Fx&share=${share}`,
    `${site}/personal/some_person_college_in/_layouts/15/onedrive.aspx?id=%2Fpersonal%2Fx&ga=1&share=${share.replaceAll('_', '%5F').replaceAll('-', '%2D')}`]) assert.equal(parseOneDrive(l).id, id);
  assert.equal(parseOneDrive(`https://college.sharepoint.com/:f:/s/Photos/${share}`).id, `onedrive!college!sites!Photos!${share}`);
  assert.ok(parseOneDrive(`${site}/personal/some_person_college_in/_layouts/15/onedrive.aspx?id=x`).error);
  assert.ok(parseOneDrive('https://1drv.ms/f/s!abc').error);
  for (const l of ['https://drive.google.com/drive/folders/1234567890abc', '1234567890abc', `https://sharepoint.com.evil.example/:f:/g/personal/a/${share}`]) assert.equal(parseOneDrive(l), null);
});
test('the helper only contacts sharepoint.com', async () => {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async (u) => { asked.push(new URL(u).hostname); return new Response(null, { status: 404 }); };
  try {
    for (const bad of [undefined, 5, 'x', `onedrive!evil.example/!personal!a!${share}`, `onedrive!a!personal!../b!${share}`, `onedrive!a@b!sites!c!${share}`, `${id}\n`]) {
      assert.equal((await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ id: bad }) }))).status, 400);
    }
    assert.deepEqual(asked, []);
    assert.equal((await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ id }) }))).status, 404);
    assert.deepEqual(asked, ['college-my.sharepoint.com']);
  } finally { globalThis.fetch = real; }
  assert.ok(FOLDER_ID.test(id));
});
test('rotation is read from the start of a raw', () => {
  const b = Buffer.alloc(40); b.write('MM'); b.writeUInt16BE(42, 2); b.writeUInt32BE(8, 4); b.writeUInt16BE(1, 8); b.writeUInt16BE(0x112, 10); b.writeUInt16BE(3, 12); b.writeUInt32BE(1, 14); b.writeUInt16BE(8, 18);
  assert.equal(rotationMark(new Uint8Array(b)), 8);
  assert.equal(rotationMark(new Uint8Array(20)), 1);
});

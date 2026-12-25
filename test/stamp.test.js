import test from 'node:test';
import assert from 'node:assert/strict';
import { stamp } from './stamp.js';
test('file fingerprints are up to date (run "npm run stamp")', () => assert.deepEqual(stamp(false), []));

import test from 'node:test';
import assert from 'node:assert/strict';
import { jobTimeoutMs } from './jobTimeout.js';

test('jobTimeoutMs: 長さに小数がある長い動画でも整数になる（158.6 秒の動画が始まる前に落ちた）', () => {
  const ms = jobTimeoutMs(3_600_000, 158.582676);
  assert.equal(ms, 11_893_701);
  assert.doesNotThrow(() => AbortSignal.timeout(ms));
});

test('jobTimeoutMs: 短い動画・長さの分からない動画は決まった時間のまま', () => {
  assert.equal(jobTimeoutMs(3_600_000, 30.5), 3_600_000);
  assert.equal(jobTimeoutMs(3_600_000, null), 3_600_000);
});

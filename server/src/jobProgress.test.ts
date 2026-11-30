import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE_WEIGHTS, claudeFraction, clearJobProgress, getJobProgress, overallPercent, parseProgressLine, setJobProgress,
} from './jobProgress.js';

test('重みの合計は 100', () => {
  assert.equal(STAGE_WEIGHTS.reduce((a, s) => a + s.weight, 0), 100);
});

test('段階の頭と中間、99 で頭打ち', () => {
  assert.equal(overallPercent('cv', 0), 0);
  assert.equal(overallPercent('cv', 0.5), 14);
  assert.equal(overallPercent('strips', 0), 28);
  assert.equal(overallPercent('report', 1), 99);
  assert.equal(overallPercent('cv', NaN), 0);
});

test('claude は画像を読み終えても段階の前半 25% まで', () => {
  assert.equal(claudeFraction(43, 43), 0.25);
  assert.equal(claudeFraction(0, 0), 0);
  assert.equal(overallPercent('claude', claudeFraction(43, 43)), 42);
});

test('逆戻りしない・消せる', () => {
  setJobProgress('t1', 'strips', 0.5);
  const a = getJobProgress('t1');
  setJobProgress('t1', 'cv', 0.9);
  assert.equal(getJobProgress('t1'), a);
  clearJobProgress('t1');
  assert.equal(getJobProgress('t1'), null);
});

test('PROGRESS 行の読み取り', () => {
  assert.equal(parseProgressLine('PROGRESS 30/120'), 0.25);
  assert.equal(parseProgressLine('PROGRESS 5/0'), null);
  assert.equal(parseProgressLine('seg 1.0-2.0'), null);
});

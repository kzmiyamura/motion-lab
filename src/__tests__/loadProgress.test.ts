import { describe, expect, it } from 'vitest';
import { aheadSec, etaSeconds, loadLabel, loadPercent } from '../engine/loadProgress';

const ranges = (...r: [number, number][]) => ({ length: r.length, start: (i: number) => r[i][0], end: (i: number) => r[i][1] });

describe('aheadSec', () => {
  it('再生位置を含む範囲の終わりまで', () => {
    expect(aheadSec(ranges([0, 6]), 2)).toBe(4);
    expect(aheadSec(ranges([0, 6], [10, 16]), 11)).toBe(5);
  });
  it('含む範囲が無ければ 0。頭が少し先（0.3 秒以内）なら含む扱い', () => {
    expect(aheadSec(ranges(), 0)).toBe(0);
    expect(aheadSec(ranges([0, 6]), 8)).toBe(0);
    expect(aheadSec(ranges([0.07, 6]), 0)).toBeCloseTo(5.93);
    expect(aheadSec(ranges([2, 6]), 0)).toBe(0);
  });
});

describe('loadPercent', () => {
  it('0〜99 に収める', () => {
    expect(loadPercent(0, 3)).toBe(0);
    expect(loadPercent(1.5, 3)).toBe(50);
    expect(loadPercent(30, 3)).toBe(99);
    expect(loadPercent(1, 0)).toBe(0);
  });
});

describe('etaSeconds', () => {
  it('標本が少ない・期間が短い・進んでいないうちは null', () => {
    expect(etaSeconds([{ t: 0, v: 0 }], 3)).toBeNull();
    expect(etaSeconds([{ t: 0, v: 0 }, { t: 500, v: 1 }], 3)).toBeNull();
    expect(etaSeconds([{ t: 0, v: 0 }, { t: 3000, v: 0 }], 3)).toBeNull();
  });
  it('速さから残りを出す（1 秒で 0.5 秒分進む → 残り 1.5 秒分は 3 秒）', () => {
    expect(etaSeconds([{ t: 0, v: 0 }, { t: 2000, v: 1 }], 2.5)).toBeCloseTo(3);
  });
  it('直近の窓だけ使う', () => {
    const s = [{ t: 0, v: 0 }, { t: 1000, v: 0 }, { t: 9000, v: 1 }, { t: 11000, v: 2 }];
    expect(etaSeconds(s, 3, 5000)).toBeCloseTo(2); // 窓は 9000〜11000 の 2 点: 2 秒で 1 進む（rate 0.5）、残り 1 → 2 秒
  });
  it('必要量に届いていれば 0', () => {
    expect(etaSeconds([{ t: 0, v: 1 }, { t: 2000, v: 4 }], 3)).toBe(0);
  });
});

describe('loadLabel', () => {
  it('% だけ・残り付き・上限', () => {
    expect(loadLabel(40, null)).toBe('読み込み中 40%');
    expect(loadLabel(40, 2.1)).toBe('読み込み中 40%・あと約3秒');
    expect(loadLabel(40, 0.2)).toBe('読み込み中 40%・あと約1秒');
    expect(loadLabel(40, 500)).toBe('読み込み中 40%');
  });
  it('% が取れないときは経過秒だけ', () => {
    expect(loadLabel(null, null, 5)).toBe('読み込み中…（5秒）');
    expect(loadLabel(null, null)).toBe('読み込み中…（0秒）');
  });
});

import { describe, expect, it } from 'vitest';
import {
  CONTROLS_MODE_KEY, abLoopStep, initialControlsMode, nextMiniRate, readControlsMode, saveControlsMode, shortTime,
} from '../engine/miniControls';

describe('nextMiniRate', () => {
  it('0.25→0.5→0.75→1→0.25 と回る', () => {
    expect(nextMiniRate(0.25)).toBe(0.5);
    expect(nextMiniRate(0.5)).toBe(0.75);
    expect(nextMiniRate(0.75)).toBe(1);
    expect(nextMiniRate(1)).toBe(0.25);
  });
  it('サイクルに無い速度（フルで選んだ値）からも次へ行く', () => {
    expect(nextMiniRate(0.1)).toBe(0.25);
    expect(nextMiniRate(0.9)).toBe(1);
    expect(nextMiniRate(1.5)).toBe(0.25);
    expect(nextMiniRate(2)).toBe(0.25);
  });
});

describe('abLoopStep', () => {
  it('1回目 A、2回目 B（ループ ON）、3回目 解除', () => {
    const s1 = abLoopStep({ a: null, b: null }, 3);
    expect(s1).toEqual({ a: 3, b: null, looping: false });
    const s2 = abLoopStep(s1, 8);
    expect(s2).toEqual({ a: 3, b: 8, looping: true });
    expect(abLoopStep(s2, 20)).toEqual({ a: null, b: null, looping: false });
  });
  it('B が A 以前なら B にせず新しい A にする', () => {
    expect(abLoopStep({ a: 5, b: null }, 5)).toEqual({ a: 5, b: null, looping: false });
    expect(abLoopStep({ a: 5, b: null }, 2)).toEqual({ a: 2, b: null, looping: false });
  });
});

describe('controls mode の保存', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
  it('覚えて読み戻せる。無い・変な値は null', () => {
    const st = mem();
    expect(readControlsMode(st)).toBeNull();
    saveControlsMode(st, 'full');
    expect(readControlsMode(st)).toBe('full');
    st.setItem(CONTROLS_MODE_KEY, 'huge');
    expect(readControlsMode(st)).toBeNull();
  });
  it('読めない（例外）ときはミニ、書けなくても落ちない', () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readControlsMode(broken)).toBe('mini');
    expect(() => saveControlsMode(broken, 'full')).not.toThrow();
    expect(readControlsMode(null)).toBeNull();
  });
  it('初期値: 覚えた選択を優先、無ければ PC=フル・携帯=ミニ', () => {
    expect(initialControlsMode(null, true)).toBe('full');
    expect(initialControlsMode(null, false)).toBe('mini');
    expect(initialControlsMode('mini', true)).toBe('mini');
    expect(initialControlsMode('full', false)).toBe('full');
  });
});

describe('shortTime', () => {
  it('m:ss', () => {
    expect(shortTime(0)).toBe('0:00');
    expect(shortTime(65.9)).toBe('1:05');
    expect(shortTime(NaN)).toBe('0:00');
  });
});

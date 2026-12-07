import { describe, expect, it } from 'vitest';
import { clipCaption, countText, flipCaption, isPlainStepText, isUncertainRow, shownAction } from '../engine/caption';
import { frameSpans, moveWindow, type FlipFrame, type FlipSource } from '../engine/flipView';
import { parseChoreoSheet, type SheetRow } from '../engine/choreoSheet';
import type { Timeline } from '../engine/practice';

const BEAT = 0.5;
const row = (over: Partial<SheetRow> = {}): SheetRow => ({
  index: 0, no: 1, start: 10, end: 14, time: '', counts: '1-8', name: 'ベーシック', startPos: null,
  steps: [{ count: '1-2-3', leader: '2で右足を後ろへ', follower: '2で左足を前へ' }, { count: '5-6-7', leader: '6で左足を前へ', follower: '6で右足を後ろへ' }],
  hold: null, turn: null, leaderTurn: null, pass: null, uncertain: false, diagram: null, ...over,
});
const frames: FlipFrame[] = [{ url: 'a', t: 10, count: 1 }, { url: 'b', t: 11, count: 3 }];

describe('当たり前の足運びは解説に出さない', () => {
  it('isPlainStepText: 前へ/後ろへだけの文は当たり前。技の動きは残す', () => {
    for (const t of ['6で前へ', '2で右足を後ろへ', '6で左足を前へ', 'ベーシック', 'その場']) expect(isPlainStepText(t)).toBe(true);
    for (const t of ['5で向き直り6で前へ・7で左へ開き始める', '手を持ち替える', '2で男の左側を通り3で½回る', '']) expect(isPlainStepText(t)).toBe(false);
  });

  it('ベーシックの行は動作が空（枠も出ない）。数字は残る', () => {
    const r = row({ move: 'basic' });
    expect(shownAction(r, 0, BEAT)).toBe('');
    const win = moveWindow(r, BEAT);
    const spans = frameSpans(frames, win, BEAT);
    const c = flipCaption(frames, spans, 1, r, win, BEAT);
    expect(c.action).toBe('');
    expect(c.count).toBe('3');
  });

  it('ベーシックでない行でも、前半が「6で前へ」だけなら空、本体の文は出る', () => {
    const r = row({ move: 'hand_change', steps: [{ count: '5-6-7', leader: '6で前へ', follower: '6で後ろへ' }, { count: '1-2-3', leader: '手を持ち替える', follower: '2で前へ' }] });
    expect(shownAction(r, 0, BEAT)).toBe('');
    expect(shownAction(r, 4 * BEAT, BEAT)).toBe('手を持ち替える');
  });

  it('clipCaption も同じ（flip あり・なし）', () => {
    const r = row({ move: 'basic' });
    const tl: Timeline = { beatSec: BEAT, phaseSec: 10, timing: 'on2', segs: [{ index: 0, no: 1, name: r.name, start: 10, end: 14 }] };
    const flips = new Map<number, FlipSource>([[0, { kind: 'flip', frames, strip: null }]]);
    expect(clipCaption(tl, 10.6, flips, [r]).action).toBe('');
    expect(clipCaption(tl, 10.6, undefined, [r]).action).toBe('');
    expect(clipCaption(tl, 10.6, undefined, [r]).count).toBe('2');
  });
});

describe('カウントの「?」', () => {
  it('uncertain か counts の「?」で付く（暫定の位相・自信が低い行）', () => {
    expect(countText('8', isUncertainRow(row({ uncertain: true })))).toBe('8?');
    expect(countText('8', isUncertainRow(row({ counts: '5-4?' })))).toBe('8?');
  });
  it('人が位相を確かめた動画（phaseConfirmed）は付けない', () => {
    expect(isUncertainRow(row({ uncertain: true, phaseConfirmed: true }))).toBe(false);
    expect(isUncertainRow(row({ counts: '5-4?', phaseConfirmed: true }))).toBe(false);
  });
  it('parseChoreoSheet: grid.phaseSource=manual なら provisional でも「?」なし・phaseConfirmed', () => {
    const json = (grid: object) => JSON.stringify({ routine: { timing: 'on2', bpm: 120, grid: { beatSec: 0.5, ...grid },
      moves: [{ move: 'basic', start: 1, counts: 8, startCount: 5, confidence: 0.2 }] } });
    const manual = parseChoreoSheet(json({ provisional: true, phaseSource: 'manual' }))!.rows[0];
    expect(manual).toMatchObject({ counts: '5-4', phaseConfirmed: true, move: 'basic' });
    const auto = parseChoreoSheet(json({ provisional: true }))!.rows[0];
    expect(auto.counts).toBe('5-4?');
    expect(auto.phaseConfirmed).toBeUndefined();
  });
});

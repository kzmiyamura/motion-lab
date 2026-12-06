import { describe, expect, it } from 'vitest';
import { CAPTION_KEY, clipCaption, fallbackLegLabel, flipCaption, isHeadlineTime, isUncertainRow, countText, loadCaptionsOn, saveCaptionsOn } from '../engine/caption';
import { frameSpans, moveWindow, type FlipFrame, type FlipSource } from '../engine/flipView';
import type { SheetRow } from '../engine/choreoSheet';
import type { Timeline } from '../engine/practice';

const row = (over: Partial<SheetRow> = {}): SheetRow => ({
  index: 0, no: 1, start: 10, end: 14, time: '', counts: '1-8', name: 'CBL＋インサイド×1½', startPos: null,
  steps: [], hold: null, turn: null, leaderTurn: null, pass: null, uncertain: false, diagram: null, ...over,
});
const BEAT = 0.5;
// 技 10〜14 秒（8 拍）。拍ごとのコマ + 2 拍目の「通過」
const frames: FlipFrame[] = [
  { url: 'a', t: 10, count: 1, label: '男 左足' },
  { url: 'b', t: 10.25, count: 1, half: true },
  { url: 'c', t: 10.5, count: 2, label: '通過', key: true },
  { url: 'd', t: 11, count: 3, label: '男 左足' },
];

describe('Aa の表示/非表示の記憶', () => {
  it('既定は表示。off を覚え、on に戻せる', () => {
    localStorage.removeItem(CAPTION_KEY);
    expect(loadCaptionsOn()).toBe(true);
    saveCaptionsOn(false);
    expect(loadCaptionsOn()).toBe(false);
    saveCaptionsOn(true);
    expect(loadCaptionsOn()).toBe(true);
  });
});

describe('fallbackLegLabel', () => {
  it('On2 の男: 1左 2右 3左 5右 6左 7右。4・8 と On1 は無し', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(n => fallbackLegLabel(n, 'on2'))).toEqual(
      ['男 左足', '男 右足', '男 左足', '', '男 右足', '男 左足', '男 右足', ''],
    );
    expect(fallbackLegLabel(1, 'on1')).toBe('');
  });
});

describe('isHeadlineTime / isUncertainRow / countText', () => {
  it('技の頭の 1 拍だけ見出し', () => {
    expect(isHeadlineTime(10, 10, BEAT)).toBe(true);
    expect(isHeadlineTime(10.49, 10, BEAT)).toBe(true);
    expect(isHeadlineTime(10.5, 10, BEAT)).toBe(false);
  });
  it('uncertain か「?」付きのカウントは自信が低い', () => {
    expect(isUncertainRow(row())).toBe(false);
    expect(isUncertainRow(row({ uncertain: true }))).toBe(true);
    expect(isUncertainRow(row({ counts: '1-8?' }))).toBe(true);
    expect(countText('2', true)).toBe('2?');
    expect(countText('', true)).toBe('');
    expect(countText('2&', false)).toBe('2&');
  });
});

describe('flipCaption', () => {
  const r = row();
  const win = moveWindow(r, BEAT);
  const spans = frameSpans(frames, win, BEAT);
  it('頭の 1 拍は技名つき、その後は数字と説明だけ', () => {
    expect(flipCaption(frames, spans, 0, r, win, BEAT)).toEqual({ headline: 'CBL＋インサイド×1½', count: '1', label: '男 左足', faint: false });
    expect(flipCaption(frames, spans, 1, r, win, BEAT).headline).toBe('CBL＋インサイド×1½'); // 1& もまだ頭の 1 拍
    expect(flipCaption(frames, spans, 1, r, win, BEAT).count).toBe('1&');
    expect(flipCaption(frames, spans, 2, r, win, BEAT)).toEqual({ headline: '', count: '2', label: '通過', faint: false });
  });
  it('自信が低い行は faint', () => {
    expect(flipCaption(frames, spans, 3, row({ uncertain: true }), win, BEAT).faint).toBe(true);
  });
});

describe('clipCaption', () => {
  const r = row();
  const tl: Timeline = { beatSec: BEAT, phaseSec: 10, timing: 'on2', segs: [{ index: 0, no: 1, name: r.name, start: 10, end: 14 }] };
  const flips = new Map<number, FlipSource>([[0, { kind: 'flip', frames, strip: null }]]);
  it('動画の時刻から めくりと同じ字（0.5 倍速でも時刻が同じなら同じ字）', () => {
    expect(clipCaption(tl, 10.1, flips, [r])).toEqual({ headline: r.name, count: '1', label: '男 左足', faint: false });
    expect(clipCaption(tl, 10.6, flips, [r])).toEqual({ headline: '', count: '2', label: '通過', faint: false });
    expect(clipCaption(tl, 11.2, flips, [r]).label).toBe('男 左足');
  });
  it('flip[] が無ければ拍の数字と On2 の足の表', () => {
    const c = clipCaption(tl, 11.6, undefined, [r]); // 11.6 = 4 拍目付近（10 + 3 拍 = 11.5）
    expect(c.count).toBe('4');
    expect(c.label).toBe('');
    expect(clipCaption(tl, 10.6, undefined, [r])).toMatchObject({ count: '2', label: '男 右足' });
  });
  it('技の外（カウントイン）は数字だけ', () => {
    const c = clipCaption(tl, 8.2, flips, [r]);
    expect(c.headline).toBe('');
    expect(c.label).toBe('');
    expect(c.count).not.toBe('');
  });
});

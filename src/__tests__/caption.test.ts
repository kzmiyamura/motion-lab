import { describe, expect, it } from 'vitest';
import {
  CAPTION_KEY, clipCaption, flipCaption, isHeadlineTime, isLegLabel, isUncertainRow, countText, leaderAction,
  loadCaptionsOn, saveCaptionsOn, spiralGeometry, spiralInfo, turnRange,
} from '../engine/caption';
import { frameSpans, moveWindow, type FlipFrame, type FlipSource } from '../engine/flipView';
import type { MoveDiagramData, SheetRow } from '../engine/choreoSheet';
import type { Timeline } from '../engine/practice';

const STEPS = [
  { count: '1-2-3', leader: '7-1で左へ開き左手を頭上へ上げ内へ回す', follower: '2で男の左側を通り左回り1½回' },
  { count: '5-6-7', leader: '5で向き直り6で前へ', follower: '5で着地' },
];
const diagram = (over: Partial<MoveDiagramData> = {}): MoveDiagramData => ({
  followerStart: 'right', followerEnd: 'left', pass: 'left',
  turn: { by: 'follower', direction: 'left', rotations: 1.5, kind: 'inside' }, hold: 'LR', caption: '', ...over,
});
const row = (over: Partial<SheetRow> = {}): SheetRow => ({
  index: 0, no: 1, start: 10, end: 14, time: '', counts: '1-8', name: 'CBL＋インサイド×1½', startPos: null,
  steps: STEPS, hold: null, turn: null, leaderTurn: null, pass: null, uncertain: false, diagram: diagram(), ...over,
});
const BEAT = 0.5;
// 技 10〜14 秒（8 拍）。拍ごとのコマ + 2 拍目の「回り始め」
const frames: FlipFrame[] = [
  { url: 'a', t: 10, count: 1, label: '男 左足' },
  { url: 'b', t: 10.25, count: 1, half: true },
  { url: 'c', t: 10.5, count: 2, label: '回り始め', key: true },
  { url: 'd', t: 11, count: 3, label: '男 左足' },
  { url: 'e', t: 12.5, count: 6, label: '通過', key: true },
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

describe('isHeadlineTime / isUncertainRow / countText / isLegLabel', () => {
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
  });
  it('足の説明と「&」は出さない。見どころの説明は残す', () => {
    expect(['男 右足', '男 左足を後ろ', '&'].every(isLegLabel)).toBe(true);
    expect(['通過', '回り始め', 'スタート（女は右）', ''].some(isLegLabel)).toBe(false);
  });
});

describe('leaderAction: 前半 4 拍は 1 行目、後半は 2 行目', () => {
  it('境目は 4 拍。steps が無ければ空', () => {
    expect(leaderAction(STEPS, 0, BEAT)).toBe(STEPS[0].leader);
    expect(leaderAction(STEPS, 3.9 * BEAT, BEAT)).toBe(STEPS[0].leader);
    expect(leaderAction(STEPS, 4 * BEAT, BEAT)).toBe(STEPS[1].leader);
    expect(leaderAction(STEPS, 7.9 * BEAT, BEAT)).toBe(STEPS[1].leader);
    expect(leaderAction([], 1, BEAT)).toBe('');
  });
});

describe('渦巻き（spiralInfo / turnRange / spiralGeometry）', () => {
  it('女のターン: 左回り・男の左手（LR）・女の位置は前半 Start・後半 End', () => {
    const a = spiralInfo(row(), 0, BEAT)!;
    expect(a).toMatchObject({ direction: 'left', side: 'right' });
    expect(a.label).toBe('男 左手で 女が左回り ×1½');
    expect(spiralInfo(row(), 5 * BEAT, BEAT)!.side).toBe('left');
  });
  it('手の対応: RR/RL=右手、LL=左手。つなぎが無ければ手は書かない', () => {
    expect(spiralInfo(row({ diagram: diagram({ hold: 'RR' }) }), 0, BEAT)!.label).toContain('男 右手で');
    expect(spiralInfo(row({ diagram: diagram({ hold: 'RL' }) }), 0, BEAT)!.label).toContain('男 右手で');
    expect(spiralInfo(row({ diagram: diagram({ hold: 'LL' }) }), 0, BEAT)!.label).toContain('男 左手で');
    expect(spiralInfo(row({ diagram: diagram({ hold: null }) }), 0, BEAT)!.label).toBe('女が左回り ×1½');
  });
  it('男が回る・両方・右回り・向き不明', () => {
    const t = (by: 'leader' | 'both' | 'follower', direction: 'left' | 'right' | null, rotations: number | null) =>
      row({ diagram: diagram({ turn: { by, direction, rotations, kind: null }, hold: null }) });
    expect(spiralInfo(t('leader', 'right', 1), 0, BEAT)).toMatchObject({ direction: 'right', side: 'left', label: '男が右回り ×1' });
    expect(spiralInfo(t('both', 'left', null), 0, BEAT)).toMatchObject({ side: 'center', label: '2人とも左回り' });
    expect(spiralInfo(t('follower', null, 1), 0, BEAT)).toBeNull();
    expect(spiralInfo(row({ diagram: null }), 0, BEAT)).toBeNull();
  });
  it('ターン区間: 印があればそのコマから約 3.5 拍、無ければ 2〜5 拍目。ターンの無い行は null', () => {
    const win = moveWindow(row(), BEAT);
    const spans = frameSpans(frames, win, BEAT);
    expect(turnRange(row(), frames, spans, win, BEAT)).toEqual([10.5, 10.5 + 3.5 * BEAT]);
    expect(turnRange(row(), null, null, win, BEAT)).toEqual([10.5, 12.5]);
    expect(turnRange(row({ diagram: null }), frames, spans, win, BEAT)).toBeNull();
  });
  it('渦巻きの向き: left は画面で反時計回り・right は時計回り（SVG は y が下向き）', () => {
    // 符号付き面積（SVG 座標）: 正 = 時計回りに巻いている
    const wind = (pts: [number, number][]) => pts.slice(1).reduce((s, p, i) => s + (pts[i][0] * p[1] - p[0] * pts[i][1]), 0);
    expect(wind(spiralGeometry('right').points)).toBeGreaterThan(0);
    expect(wind(spiralGeometry('left').points)).toBeLessThan(0);
    expect(spiralGeometry('left').head.split(' ').length).toBe(3);
  });
});

describe('flipCaption', () => {
  const r = row();
  const win = moveWindow(r, BEAT);
  const spans = frameSpans(frames, win, BEAT);
  it('頭の 1 拍は技名つき。動作は 1 行目。足の説明は出さず、数字は小さな添え物', () => {
    const c = flipCaption(frames, spans, 0, r, win, BEAT);
    expect(c).toMatchObject({ headline: r.name, action: STEPS[0].leader, count: '1', label: '', faint: false, spiral: null });
    expect(flipCaption(frames, spans, 1, r, win, BEAT).headline).toBe(r.name); // 1& もまだ頭の 1 拍
    expect(flipCaption(frames, spans, 1, r, win, BEAT).count).toBe('1&');
  });
  it('回り始めのコマで渦巻き、後半の通過のコマは 2 行目の動作で渦巻き無し', () => {
    const c = flipCaption(frames, spans, 2, r, win, BEAT);
    expect(c).toMatchObject({ headline: '', count: '2', label: '回り始め' });
    expect(c.spiral?.direction).toBe('left');
    const late = flipCaption(frames, spans, 4, r, win, BEAT);
    expect(late).toMatchObject({ label: '通過', action: STEPS[1].leader, spiral: null });
  });
  it('自信が低い行は faint、steps が無い行は動作が空', () => {
    expect(flipCaption(frames, spans, 3, row({ uncertain: true }), win, BEAT).faint).toBe(true);
    expect(flipCaption(frames, spans, 3, row({ steps: [] }), win, BEAT).action).toBe('');
  });
});

describe('clipCaption', () => {
  const r = row();
  const tl: Timeline = { beatSec: BEAT, phaseSec: 10, timing: 'on2', segs: [{ index: 0, no: 1, name: r.name, start: 10, end: 14 }] };
  const flips = new Map<number, FlipSource>([[0, { kind: 'flip', frames, strip: null }]]);
  it('動画の時刻から めくりと同じ字（0.5 倍速でも時刻が同じなら同じ字）', () => {
    expect(clipCaption(tl, 10.1, flips, [r])).toMatchObject({ headline: r.name, action: STEPS[0].leader, count: '1', spiral: null });
    const c = clipCaption(tl, 10.6, flips, [r]);
    expect(c).toMatchObject({ headline: '', count: '2', label: '回り始め' });
    expect(c.spiral?.label).toContain('左回り');
    expect(clipCaption(tl, 12.7, flips, [r])).toMatchObject({ action: STEPS[1].leader, label: '通過', spiral: null });
  });
  it('flip[] が無ければ拍の数字と動作・渦巻き（2〜5 拍目）', () => {
    const early = clipCaption(tl, 10.6, undefined, [r]);
    expect(early).toMatchObject({ count: '2', label: '', action: STEPS[0].leader });
    expect(early.spiral).not.toBeNull();
    const late = clipCaption(tl, 13.2, undefined, [r]);
    expect(late.action).toBe(STEPS[1].leader);
    expect(late.spiral).toBeNull();
  });
  it('技の外（カウントイン）は数字だけ', () => {
    const c = clipCaption(tl, 8.2, flips, [r]);
    expect(c).toMatchObject({ headline: '', action: '', label: '', spiral: null });
    expect(c.count).not.toBe('');
  });
});

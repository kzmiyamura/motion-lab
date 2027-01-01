import { describe, expect, it } from 'vitest';
import {
  CAPTION_KEY, clipCaption, flipCaption, isHeadlineTime, isLegLabel, isUncertainRow, countText, shownAction,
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
  title: '男の左手×女の右手で CBL', endHand: END, steps: STEPS, hold: null, turn: null, leaderTurn: null, pass: null, uncertain: false, diagram: diagram(), ...over,
});
const END = '終わり：右手同士';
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

describe('shownAction: 後半 4 拍に終わりの手の状態', () => {
  it('境目は 4 拍。手が変わらなければ空。細かい手の操作（steps）は出さない', () => {
    expect(shownAction(row(), 0, BEAT)).toBe('');
    expect(shownAction(row(), 3.9 * BEAT, BEAT)).toBe('');
    expect(shownAction(row(), 4 * BEAT, BEAT)).toBe(END);
    expect(shownAction(row(), 7.9 * BEAT, BEAT)).toBe(END);
    expect(shownAction(row({ endHand: null }), 7 * BEAT, BEAT)).toBe('');
  });
});

describe('渦巻き（spiralInfo / turnRange / spiralGeometry）', () => {
  it('コマに測った向きがあれば、そのコマで実際に回っている人だけに出す（1 行に 2 つのターン・2 人同時でもずれない）', () => {
    const win = { start: 0, end: 8 * BEAT };
    const frames: FlipFrame[] = [
      { url: 'a', t: 0, count: 1, spin: [] },
      { url: 'b', t: BEAT, count: 2, label: '男 右・女 左回り中', spin: [{ by: 'follower', dir: 'left', side: 'right' }, { by: 'leader', dir: 'right', side: 'left' }] },
      { url: 'c', t: 2 * BEAT, count: 3, label: '女が左へ通る', spin: [] },
    ];
    const spans = frameSpans(frames, win, BEAT);
    const at = (i: number) => flipCaption(frames, spans, i, row(), win, BEAT);
    expect(at(0).spiral).toBeNull();
    expect(at(1).spiral).toEqual({ direction: 'left', label: '女 左回り', side: 'right' });
    expect(at(1).spiralOther).toEqual({ direction: 'right', label: '男 右回り', side: 'left' });
    expect(at(1).label).toBe('');                         // 同じことを 2 回書かない
    expect(at(2)).toMatchObject({ spiral: null, label: '女が左へ通る' });
  });

  it('女のターン: 左回り・男の左手（LR）・女の位置は前半 Start・後半 End', () => {
    const a = spiralInfo(row(), 0, BEAT)!;
    expect(a).toMatchObject({ direction: 'left', side: 'right' });
    expect(a.label).toBe('男 左手で レフトターン1½回転');
    expect(spiralInfo(row(), 5 * BEAT, BEAT)!.side).toBe('left');
  });
  it('手の対応: RR/RL=右手、LL=左手。つなぎが無ければ手は書かない', () => {
    expect(spiralInfo(row({ diagram: diagram({ hold: 'RR' }) }), 0, BEAT)!.label).toContain('男 右手で');
    expect(spiralInfo(row({ diagram: diagram({ hold: 'RL' }) }), 0, BEAT)!.label).toContain('男 右手で');
    expect(spiralInfo(row({ diagram: diagram({ hold: 'LL' }) }), 0, BEAT)!.label).toContain('男 左手で');
    expect(spiralInfo(row({ diagram: diagram({ hold: null }) }), 0, BEAT)!.label).toBe('レフトターン1½回転');
  });
  it('男が回る・両方・右回り・向き不明', () => {
    const t = (by: 'leader' | 'both' | 'follower', direction: 'left' | 'right' | null, rotations: number | null) =>
      row({ diagram: diagram({ turn: { by, direction, rotations, kind: null }, hold: null }) });
    expect(spiralInfo(t('leader', 'right', 1), 0, BEAT)).toMatchObject({ direction: 'right', side: 'left', label: '男がライトターン1回転' });
    expect(spiralInfo(t('both', 'left', null), 0, BEAT)).toMatchObject({ side: 'center', label: '2人ともレフトターン' });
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
  it('頭の 1 拍は技名つき。足の説明は出さず、数字は小さな添え物', () => {
    const c = flipCaption(frames, spans, 0, r, win, BEAT);
    expect(c).toMatchObject({ headline: r.title, action: '', count: '1', label: '', faint: false, spiral: null });
    expect(flipCaption(frames, spans, 1, r, win, BEAT).headline).toBe(r.title); // 1& もまだ頭の 1 拍
    expect(flipCaption(frames, spans, 1, r, win, BEAT).count).toBe('1&');
  });
  it('回り始めのコマで渦巻き、後半の通過のコマは終わりの手で渦巻き無し', () => {
    const c = flipCaption(frames, spans, 2, r, win, BEAT);
    expect(c).toMatchObject({ headline: '', count: '2', label: '回り始め' });
    expect(c.spiral?.direction).toBe('left');
    const late = flipCaption(frames, spans, 4, r, win, BEAT);
    expect(late).toMatchObject({ label: '通過', action: END, spiral: null });
  });
  it('自信が低い行は faint、手が変わらない行は空', () => {
    expect(flipCaption(frames, spans, 3, row({ uncertain: true }), win, BEAT).faint).toBe(true);
    expect(flipCaption(frames, spans, 4, row({ endHand: null }), win, BEAT).action).toBe('');
  });
});

describe('clipCaption', () => {
  const r = row();
  const tl: Timeline = { beatSec: BEAT, phaseSec: 10, timing: 'on2', segs: [{ index: 0, no: 1, name: r.name, start: 10, end: 14 }] };
  const flips = new Map<number, FlipSource>([[0, { kind: 'flip', frames, strip: null }]]);
  it('動画の時刻から めくりと同じ字（0.5 倍速でも時刻が同じなら同じ字）', () => {
    expect(clipCaption(tl, 10.1, flips, [r])).toMatchObject({ headline: r.title, action: '', count: '1', spiral: null });
    const c = clipCaption(tl, 10.6, flips, [r]);
    expect(c).toMatchObject({ headline: '', count: '2', label: '回り始め' });
    expect(c.spiral?.label).toContain('レフトターン');
    expect(clipCaption(tl, 12.7, flips, [r])).toMatchObject({ action: END, label: '通過', spiral: null });
  });
  it('flip[] が無ければ拍の数字と動作・渦巻き（2〜5 拍目）', () => {
    const early = clipCaption(tl, 10.6, undefined, [r]);
    expect(early).toMatchObject({ count: '2', label: '', action: '' });
    expect(early.spiral).not.toBeNull();
    const late = clipCaption(tl, 13.2, undefined, [r]);
    expect(late.action).toBe(END);
    expect(late.spiral).toBeNull();
  });
  it('カウントの「1」が分からない動画は、技の中でも外でも数字を出さない（見どころと手は出す）', () => {
    const u = row({ countUnknown: true, counts: '' });
    for (const t of [8.2, 10.1, 10.6, 12.7]) {
      expect(clipCaption(tl, t, flips, [u]).count).toBe('');
      expect(clipCaption(tl, t, undefined, [u]).count).toBe('');
    }
    expect(clipCaption(tl, 12.7, flips, [u])).toMatchObject({ label: '通過', action: END });
  });
  it('技の外（カウントイン）は数字だけ', () => {
    const c = clipCaption(tl, 8.2, flips, [r]);
    expect(c).toMatchObject({ headline: '', action: '', label: '', spiral: null });
    expect(c.count).not.toBe('');
  });
});

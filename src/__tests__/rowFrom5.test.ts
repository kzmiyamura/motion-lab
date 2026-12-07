import { describe, expect, it } from 'vitest';
import { beatsInRange, buildTimeline, countAtTime, type Timeline } from '../engine/practice';
import { parseChoreoSheet, countsLabel } from '../engine/choreoSheet';
import { frameSpans, moveWindow, rowCounts, type FlipFrame } from '../engine/flipView';
import { spiralInfo, turnRange } from '../engine/caption';
import type { MoveDiagramData, SheetRow } from '../engine/choreoSheet';

const BEAT = 0.5;

describe('行が 5 から始まる（5-6-7-8-1-2-3-4）', () => {
  it('countsLabel: 1 始まりは従来どおり、5 始まりの 8 カウントは「5-4」', () => {
    expect(countsLabel(1, 8)).toBe('1-8');
    expect(countsLabel(1, 16, true)).toBe('1-16?');
    expect(countsLabel(5, 8)).toBe('5-4');
    expect(countsLabel(5, 8, true)).toBe('5-4?');
    expect(countsLabel(5, 16)).toBe('5-4（16）');
  });

  it('rowCounts は beats を優先（「5-4」の 4 をカウント数と読まない）', () => {
    expect(rowCounts({ counts: '5-4', beats: 8 })).toBe(8);
    expect(rowCounts({ counts: '1-16' })).toBe(16);
  });

  const tl = (sc?: number): Timeline => ({
    beatSec: BEAT, phaseSec: 0, timing: 'on2',
    segs: [
      { index: 0, no: 1, name: 'a', start: 10, end: 14, ...(sc ? { startCount: sc } : {}) },
      { index: 1, no: 2, name: 'b', start: 14, end: 18, ...(sc ? { startCount: sc } : {}) },
    ],
  });

  it('countAtTime: 技の頭が 5 なら 5,6,7,8,1,2,3,4 と進み、次の技でまた 5', () => {
    const t = tl(5);
    const at = (s: number) => countAtTime(t, s);
    expect([10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5].map(at)).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
    expect(at(14)).toBe(5);
    expect(at(10.2)).toBe(5);
  });

  it('従来（startCount 無し）は 1 始まりのまま', () => {
    expect([10, 10.5, 13.5].map(s => countAtTime(tl(), s))).toEqual([1, 2, 8]);
  });

  it('beatsInRange: 拍のカウントも 5 始まり。最初の技の前のカウントインは 1〜4 の続き', () => {
    const t = tl(5);
    const b = beatsInRange(t, 9, 11);
    expect(b.map(x => x.count)).toEqual([3, 4, 5, 6]);
  });

  it('buildTimeline: 行の startCount を Seg へ（1 は付けない）', () => {
    const row = (startCount: number | undefined, start: number): SheetRow => ({
      index: 0, no: 1, start, end: start + 4, time: '', counts: '5-4', startCount, name: 'x', startPos: null,
      steps: [], hold: null, turn: null, leaderTurn: null, pass: null, uncertain: false, diagram: null,
    });
    expect(buildTimeline([row(5, 1)], BEAT)!.segs[0].startCount).toBe(5);
    expect(buildTimeline([row(1, 1)], BEAT)!.segs[0].startCount).toBeUndefined();
  });

  it('frameSpans: 時刻の無いコマはカウント − 頭のカウント 拍目から', () => {
    const frames: FlipFrame[] = [5, 6, 1].map(c => ({ url: 'u', t: null, count: c }));
    const win = moveWindow({ start: 10, end: 14, counts: '5-4', beats: 8 }, BEAT);
    const sp = frameSpans(frames, win, BEAT, 5);
    expect(sp.map(s => s.start)).toEqual([10, 10.5, 12]);
  });

  it('buildChoreoSheet: moves[].startCount が行の counts / startCount / beats に出る', () => {
    const sheet = parseChoreoSheet(JSON.stringify({
      routine: { timing: 'on2', bpm: 120, grid: { beatSec: 0.5 },
        moves: [{ move: 'cbl', name: 'CBL', start: 3, counts: 8, startCount: 5 }, { move: 'basic', start: 7, counts: 8 }] },
    }));
    expect(sheet?.rows[0]).toMatchObject({ counts: '5-4', startCount: 5, beats: 8 });
    expect(sheet?.rows[1]).toMatchObject({ counts: '1-8', startCount: 1, beats: 8 });
  });
});

describe('渦巻き: 5 始まりの行', () => {
  const diagram: MoveDiagramData = {
    followerStart: 'right', followerEnd: 'left', pass: 'left',
    turn: { by: 'follower', direction: 'left', rotations: 1.5, kind: 'inside' }, hold: 'LR', caption: '',
  };
  const win = { start: 10, end: 14 };
  it('印が無ければカウント 2（5 拍目）から 4 拍', () => {
    expect(turnRange({ diagram, startCount: 5 }, null, null, win, BEAT)).toEqual([10 + 4.5 * 0 + 5 * BEAT, 10 + 9 * BEAT].map(x => Math.min(x, 14)) as [number, number]);
    expect(turnRange({ diagram }, null, null, win, BEAT)).toEqual([10.5, 12.5]);
  });
  it('女の位置: 通過（カウント 3）の前は Start 側・後は End 側', () => {
    expect(spiralInfo({ diagram, startCount: 5 }, 5 * BEAT, BEAT)!.side).toBe('right');
    expect(spiralInfo({ diagram, startCount: 5 }, 6 * BEAT, BEAT)!.side).toBe('left');
  });
});

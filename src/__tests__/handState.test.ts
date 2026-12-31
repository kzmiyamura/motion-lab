import { describe, expect, it } from 'vitest';
import { parseChoreoSheet } from '../engine/choreoSheet';
import { endHandLabel, handStates, holdAfterTurn, titleWithHand } from '../engine/handState';
import type { RoutineHold, RoutineMove } from '../engine/routineClip';

const mv = (holdStart: RoutineHold | null, holdEnd: RoutineHold | null, direction: 'left' | 'right' | null = 'right', rotations = 1, over: Partial<RoutineMove> = {}): RoutineMove => ({
  move: 'right_turn', holdStart, holdEnd, turn: { by: 'follower', direction, rotations }, ...over,
});
const row = (m: RoutineMove) => parseChoreoSheet(JSON.stringify({ routine: { moves: [{ start: 0, confidence: 0.9, evidence: 'seen', ...m }] } }))!.rows[0];

describe('手の状態とターン（ユーザーと決めた規則）', () => {
  it('クロス（右手が上）→ ライトターン 1 回 → クロス（左手が上）。逆はレフトターン', () => {
    expect(holdAfterTurn(mv('cross_R', null))).toBe('cross_L');
    expect(holdAfterTurn(mv('cross_L', null, 'left'))).toBe('cross_R');
  });
  it('両手・順手から 1 回まわると、どちら向きでも腕がねじれる', () => {
    expect(holdAfterTurn(mv('double', null))).toBe('twist');
    expect(holdAfterTurn(mv('double', null, 'left'))).toBe('twist');
  });
  it('ねじれを超える回転は over', () => {
    expect(holdAfterTurn(mv('double', null, 'right', 2))).toBe('over');
  });
  it('上の手・向き・回数が分からない、片手、CBL、男も回る行には規則を当てない', () => {
    expect(holdAfterTurn(mv('cross', null))).toBeNull();
    expect(holdAfterTurn(mv('cross_R', null, null))).toBeNull();
    expect(holdAfterTurn(mv('LR', null))).toBeNull();
    expect(holdAfterTurn(mv('cross_R', null, 'right', 1, { move: 'cbl_outside_turn' }))).toBeNull();
    expect(holdAfterTurn(mv('cross_R', null, 'right', 1, { leaderTurn: { direction: 'right', rotations: 1 } }))).toBeNull();
  });
});

describe('入り・終わりの手の状態', () => {
  it('規則どおりなら合っている、違えば conflict', () => {
    expect(handStates(mv('cross_R', 'cross_L')).conflict).toBe(false);
    expect(handStates(mv('cross_R', 'cross_R')).conflict).toBe(true);
    expect(handStates(mv('double', 'double', 'right', 2)).conflict).toBe(true);
  });
  it('終わりが読めていない・片手に変わった行は conflict にしない（終わりを作らない）', () => {
    expect(handStates(mv('cross_R', null))).toEqual({ start: 'cross_R', end: null, conflict: false });
    expect(handStates(mv('cross_R', 'LR')).conflict).toBe(false);
  });
  it('終わりが「クロス」としか読めていなければ規則で上の手まで決まる。入りが隠れていれば「両手クロス」のまま', () => {
    expect(handStates(mv('cross_R', 'cross')).end).toBe('cross_L');
    expect(handStates(mv('cross', 'cross'))).toEqual({ start: 'cross', end: 'cross', conflict: false });
  });
  it('知らない値は捨てる', () => {
    expect(handStates({ move: 'basic', holdStart: 'toString' as RoutineHold, holdEnd: 'x' as RoutineHold })).toEqual({ start: null, end: null, conflict: false });
  });
});

describe('書き方: 手の状態＋動き', () => {
  it('ユーザーに見せた例のとおり', () => {
    const r = row(mv('cross_R', 'cross_L'));
    expect(r.title).toBe('両手クロス（右手が上）で ライトターン');
    expect(r.endHand).toBe('終わり：両手クロス（左手が上）');
    expect(r.uncertain).toBe(false);
    expect(r.handNote).toBeNull();
  });
  it('規則に合わない行は「?」と注意', () => {
    const r = row(mv('cross_R', 'cross_R'));
    expect(r.uncertain).toBe(true);
    expect(r.handNote).toContain('合わない');
  });
  it('手が分からなければ技名だけ。技名に手が入っていれば重ねない', () => {
    expect(titleWithHand('CBL', 'cbl', null)).toBe('CBL');
    expect(titleWithHand('クローズドでベーシック', 'basic', 'closed')).toBe('クローズドでベーシック');
    expect(titleWithHand('組んだまま揺れる', 'other', 'closed')).toBe('組んだまま揺れる');
    expect(titleWithHand('クロスボディリード', 'cbl', 'LR')).toBe('男の左手×女の右手で クロスボディリード');
    expect(titleWithHand('ベーシック', 'basic', 'none')).toBe('手を離して ベーシック');
    expect(titleWithHand('シャイン', 'shine', 'none')).toBe('シャイン');
    expect(endHandLabel({ start: 'LR', end: 'LR', conflict: false })).toBeNull();
  });
});

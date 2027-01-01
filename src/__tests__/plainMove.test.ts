import { describe, expect, it } from 'vitest';
import { parseChoreoSheet } from '../engine/choreoSheet';
import { plainMove } from '../engine/plainMove';
import { spiralInfo } from '../engine/caption';

const base = { plainText: true, holdStart: 'RR', holdEnd: 'RR', turn: { by: 'follower', direction: 'right', rotations: 2, rotationsUnsure: true } } as const;

describe('plainMove', () => {
  it('自信の無い回数は「たぶん」、同じ手なら「最後も」', () => {
    expect(plainMove(base)).toEqual({ move: '女性が右に、たぶん2回転', hands: '右手どうしをつないで始め、最後も右手どうし' });
  });

  it('手が変わる・回数に自信がある', () => {
    const m = { ...base, holdStart: 'RL', turn: { by: 'leader', direction: 'left', rotations: 1.5 } } as const;
    expect(plainMove(m)).toEqual({ move: '男性が左に1回転半', hands: '男性の右手と女性の左手をつないで始め、最後は右手どうし' });
  });

  it('分からないところは分からないと書く', () => {
    const m = { plainText: true, turn: { by: undefined as never, direction: null } };
    expect(plainMove(m)).toEqual({
      move: 'どちらが回るかは分からないが、回る（回数は分からない）（向きは分からない）', hands: 'つないでいる手は分からない',
    });
  });

  it('印の無い行は今までの書き方のまま', () => {
    expect(plainMove({ ...base, plainText: undefined })).toBeNull();
    const row = { move: 'right_turn', start: 0, counts: 8, holdStart: 'RR', holdEnd: 'RR', confidence: 0.7, turn: base.turn };
    const s = parseChoreoSheet(JSON.stringify({ routine: { moves: [row, { ...row, start: 3, plainText: true }] } }))!;
    expect(s.rows[0]).toMatchObject({ name: 'ライトターン（2回転）', title: '右手同士で ライトターン（2回転）', hold: '右手同士' });
    expect(s.rows[0].plainHands).toBeUndefined();
    expect(s.rows[1]).toMatchObject({
      name: '女性が右に、たぶん2回転', title: '女性が右に、たぶん2回転', endHand: null, uncertain: false,
      hold: '右手どうしをつないで始め、最後も右手どうし', plainHands: '右手どうしをつないで始め、最後も右手どうし',
    });
    expect(s.rows[1].diagram?.caption).toBe('');
    expect(spiralInfo(s.rows[1], 0, 0.5)?.label).toBe('女性が右に、たぶん2回転');
    expect(spiralInfo(s.rows[0], 0, 0.5)?.label).toBe('男 右手で ライトターン2回転');
  });
});

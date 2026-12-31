import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MoveDiagram } from '../components/MoveDiagram';
import { diagramFor, parseChoreoSheet } from '../engine/choreoSheet';
import { effectiveSides, NO_PASS_MOVES, sidesConflictWithMove } from '../engine/noPass';
import { buildCardStates, partChips, type CardState, type MoveIn } from '../engine/sheetState';

const mv = (o: Partial<MoveIn>): MoveIn => ({ move: 'basic', evidence: 'seen', confidence: 0.6, ...o } as MoveIn);
const SWAPPED = { followerStart: 'right', followerEnd: 'left' } as const;

describe('NO_PASS_MOVES: 女が反対側へ抜けない技', () => {
  it('ベーシック・その場ターン・シャイン等は含み、CBL 系・コパは含まない', () => {
    for (const m of ['basic', 'shine', 'hand_change', 'dip', 'right_turn', 'left_turn', 'inside_turn', 'outside_turn']) {
      expect(NO_PASS_MOVES.has(m), m).toBe(true);
    }
    for (const m of ['cbl', 'cbl_inside_turn', 'cbl_outside_turn', 'reverse_cbl', 'copa', 'other']) {
      expect(NO_PASS_MOVES.has(m), m).toBe(false);
    }
  });

  it('effectiveSides: 食い違うときだけ終わりを始まりに揃える。元は変えない', () => {
    const s = { ...SWAPPED, swapAt: [] };
    expect(sidesConflictWithMove('basic', s)).toBe(true);
    expect(effectiveSides('basic', s)).toEqual({ followerStart: 'right', followerEnd: 'right', swapAt: [] });
    expect(s.followerEnd).toBe('left');
    expect(effectiveSides('cbl', s)).toBe(s);
    expect(sidesConflictWithMove('basic', { followerStart: 'left', followerEnd: 'left' })).toBe(false);
    expect(sidesConflictWithMove('basic', { followerStart: 'left', followerEnd: null })).toBe(false);
    expect(effectiveSides('basic', null)).toBeNull();
  });
});

describe('ベーシックで sides が食い違っても通過を出さない', () => {
  it('diagramFor: ベーシックは図なし（通過の矢印が出ない）。CBL は従来どおり', () => {
    expect(diagramFor({ move: 'basic', sides: SWAPPED } as never)).toBeNull();
    const cbl = diagramFor({ move: 'cbl', sides: SWAPPED } as never);
    expect(cbl).not.toBeNull();
    expect(cbl!.followerEnd).toBe('left');
  });

  it('ターンのその場技は図は出るが、終わりの側は始まりと同じで通過なし', () => {
    const d = diagramFor({ move: 'right_turn', sides: SWAPPED, turn: { by: 'follower', direction: 'right', rotations: 1 } } as never)!;
    expect(d.followerStart).toBe('right');
    expect(d.followerEnd).toBe('right');
    expect(d.caption).not.toContain('反対側');
  });

  it('parseChoreoSheet: 行の「反対側へ」チップも出ず、次の行の始まりの側は終わりの側から続く', () => {
    const json = JSON.stringify({
      leader: { side: 'left' },
      routine: {
        moves: [
          { start: 0, counts: 8, move: 'basic', sides: SWAPPED },
          { start: 3, counts: 8, move: 'basic' },
        ],
      },
    });
    const sheet = parseChoreoSheet(json)!;
    expect(sheet.rows[0].pass).toBeNull();
    expect(sheet.rows[0].diagram).toBeNull();
    expect(sheet.rows[1].startPos).toBe('立ち位置：男が左');   // 1 行目の終わり = 始まり（右）のまま
  });

  it('partChips: 通過のチップが出ない。明示の passSide は消さない', () => {
    expect(partChips(mv({ move: 'basic', sides: SWAPPED }))).toEqual([]);
    expect(partChips(mv({ move: 'basic', sides: SWAPPED, passSide: 'left' }))[0].label).toBe('男の左を通る');
  });

  it('buildCardStates: 終わりは同じ端（slotEnd=same）。食い違いは「立ち位置が食い違う（CV）」で残る', () => {
    const [a] = buildCardStates([mv({ move: 'basic', sides: SWAPPED, name: 'ベーシック ?' })]) as CardState[];
    expect(a.slotEnd).toBe('same');
    expect(a.warnings.map(w => w.label)).toEqual(['立ち位置が食い違う（CV）']);
    expect(a.warnings[0].kind).toBe('side');
    expect(a.warnings[0].detail).toContain('画面右→左');
  });

  it('次の行の始まりが CV の終わりと食い違っても「立ち位置が飛ぶ」を重ねて出さない', () => {
    const r = buildCardStates([
      mv({ move: 'basic', sides: SWAPPED }),
      mv({ move: 'basic', sides: { followerStart: 'right', followerEnd: 'right' } }),
    ]) as CardState[];
    expect(r[1].warnings).toEqual([]);
  });

  it('CBL では従来どおり通過になる（警告なし）', () => {
    const [c] = buildCardStates([mv({ move: 'cbl', passSide: 'left', sides: SWAPPED })]) as CardState[];
    expect(c.slotEnd).toBe('opposite');
    expect(c.warnings).toEqual([]);
  });
});

describe('MoveDiagram', () => {
  const data = (move: string, over = {}) => ({
    move, followerStart: 'right', followerEnd: 'left', pass: null, turn: null, hold: null, caption: '', ...over,
  }) as never;

  it('通過しない技では、立ち位置が食い違っても「反対側へ」の矢印を描かない', () => {
    render(<MoveDiagram data={data('basic')} />);
    expect(screen.getByTestId('move-diagram').textContent).not.toContain('反対側へ');
  });

  it('CBL では「反対側へ」の矢印が出る', () => {
    render(<MoveDiagram data={data('cbl')} />);
    expect(screen.getByTestId('move-diagram').textContent).toContain('反対側へ');
  });
});

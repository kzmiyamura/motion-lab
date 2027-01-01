import { describe, expect, it } from 'vitest';
import { spiralInfo } from '../engine/caption';
import { parseChoreoSheet, spellRotations, spokenName, storyLines } from '../engine/choreoSheet';

const row = { start: 1, counts: 8, move: 'cbl', name: 'CBL', holdStart: 'LR', holdEnd: 'LR', confidence: 0.3 };
const sheet = (m: object) => parseChoreoSheet(JSON.stringify({ routine: { moves: [m] } }))!.rows[0];

describe('誰が何をするかの文（story）', () => {
  it('ある行は文を出し、自信が低ければ「?」でなく「たぶん」', () => {
    const r = sheet({ ...row, story: { entry: 'オープンブレイクから', leader: '左に開いて道を空ける', follower: null } });
    expect(r.story).toEqual([{ label: '入り方', text: 'オープンブレイクから' }, { label: '男性', text: '左に開いて道を空ける' }]);
    expect(r.title!.startsWith('たぶん ')).toBe(true);
    expect(r.uncertain).toBe(false);
    expect(sheet({ ...row, confidence: 0.9, story: { leader: 'a' } }).title).not.toContain('たぶん');
  });
  it('オープンブレイクから入る行は、技名の頭に入り方が付く', () => {
    const r = sheet({ ...row, move: 'reverse_cbl', name: '逆CBL', confidence: 0.9, entryMove: 'open_break', story: { leader: 'a' } });
    expect(r.title).toBe('オープンブレイクからの逆CBL');
    const w = sheet({ ...row, move: 'other', name: '組んで右回りに1周', confidence: 0.9, entryMove: 'open_break', story: { leader: 'a' } });
    expect(w.title).toBe('オープンブレイクから、組んで右回りに1周');
  });
  it('組んでから通す行は、前の技から続く手ではなく「クローズドで」と書く', () => {
    const r = sheet({ ...row, confidence: 0.9, holdStart: 'LL', holdEnd: 'RR', entryMove: 'closed', story: { leader: 'a' } });
    expect(r.title).toBe('クローズドで CBL');
    expect(r.hold).toBe('左手同士 → 右手同士');
  });
  it('CBL の半回転を「＋インサイドターン」にしない。読んだ技名のまま、ふだんの言い方で書く', () => {
    const story = { leader: 'a' }, half = { by: 'follower', direction: 'left', rotations: 0.5 };
    const title = (m: object) => sheet({ ...row, confidence: 0.9, story, ...m }).title;
    expect(title({ move: 'reverse_cbl', name: '逆CBL＋男レフトターン', turn: half, entryMove: 'open_break' }))
      .toBe('オープンブレイクからの逆CBL＋男性のレフトターン');
    expect(title({ move: 'right_turn', name: 'レフト1回→ライト3回', holdStart: 'RR', turn: { by: 'follower', direction: 'right', rotations: 3 } }))
      .toBe('右手同士で レフトターン1回→ライトターン3回');
    expect(title({ name: 'CBL×2', holdStart: 'none', turn: half })).toBe('CBLを2回');
    expect(['CBL＋インサイド×1½', 'ライト2回→CBLインサイド', '左回りターン×2', '男がシャドー→レフト2回'].map(spokenName))
      .toEqual(['CBL＋インサイドターン（1回転半）', 'ライトターン2回→CBL＋インサイドターン', 'レフトターン（2回転）', '男がシャドー→レフトターン2回']);
  });
  it('回転数は「×2」でなく言葉で書く', () => {
    expect(['ライトターン×2', 'CBL＋インサイドターン×1½', 'ターン×½', 'CBL', 'CBL×2'].map(spellRotations))
      .toEqual(['ライトターン（2回転）', 'CBL＋インサイドターン（1回転半）', 'ターン（半回転）', 'CBL', 'CBLを2回']);
  });
  it('図でも、向きの違うターンが続く技は全部書く（最後の 1 つだけにしない）', () => {
    const d = sheet({ ...row, move: 'right_turn', name: 'レフト1回→ライト3回', confidence: 0.9, story: { leader: 'a' }, turn: { by: 'follower', direction: 'right', rotations: 3 } }).diagram!;
    expect(d.caption).toBe('女: レフトターン1回→ライトターン3回');
    expect(d.turn?.plain).toBe('レフトターン1回→ライトターン3回');
  });
  it('図でも、CBL で通り抜けるときの半回転はターンと呼ばない。1 回転半なら呼ぶ', () => {
    const turn = (rotations: number) => ({ by: 'follower', direction: 'left', rotations });
    const d = (m: object) => sheet({ ...row, confidence: 0.9, passSide: 'left', sides: { followerStart: 'right', followerEnd: 'left' }, ...m }).diagram!;
    expect(d({ turn: turn(0.5) })).toMatchObject({ turn: null, caption: '女が男の左側を通る（画面右→左）' });
    expect(d({ move: 'shadow', turn: turn(0.5) }).turn).toBeNull();
    expect(d({ move: 'cbl_inside_turn', turn: turn(1.5) }).caption).toContain('インサイドターン1½回転');
    expect(d({ move: 'left_turn', passSide: null, sides: null, turn: turn(0.5) }).turn).not.toBeNull();
    expect(d({ name: 'CBL×2', sides: { followerStart: 'right', followerEnd: 'right' }, turn: turn(0.5) }))
      .toMatchObject({ twice: true, caption: '女が男の左側を2回通る' });
  });
  it('測った並び方を言葉で添え、途中で手が替わる技では「どちらの手で」と書かない', () => {
    const r = sheet({
      ...row, confidence: 0.9, story: { leader: 'a' }, holdStart: 'RR', holdEnd: 'LL', sides: { followerStart: 'left', followerEnd: 'left' },
      facing: { start: 'face', end: 'shadow_m' }, turn: { by: 'follower', direction: 'left', rotations: 2 }, move: 'left_turn',
    });
    expect(r.startPos).toBe('立ち位置：男が右（向かい合う）');
    expect(r.endHand).toBe('終わり：左手同士（男性が前で同じ向き）');
    expect(r.diagram).toMatchObject({ hold: 'RR', handVaries: true });
    expect(spiralInfo(r, 0, 0.3)!.label).toBe('レフトターン2回転');
    expect(sheet({ ...row, sides: { followerStart: 'left' }, facing: { start: null, end: null } }).startPos).toBe('立ち位置：男が右');
  });
  it('流れで読んだ行には、技の型どおりの手順を並べない', () => {
    const steps = [{ count: '1-2', leader: '右手で送る', follower: null }];
    expect(sheet({ ...row, steps, stepsSource: 'template', story: { leader: 'a' } }).steps).toEqual([]);
    expect(sheet({ ...row, steps, stepsSource: 'template' }).steps).toHaveLength(1);
    expect(sheet({ ...row, steps, story: { leader: 'a' } }).steps).toHaveLength(1);
  });
  it('無い行（今までのレポート）は変わらない', () => {
    const r = sheet(row);
    expect(r.story).toBeUndefined();
    expect(r.title).not.toContain('たぶん');
    expect(r.uncertain).toBe(true);
    expect(storyLines({ leader: ' ', follower: 3 })).toEqual([]);
  });
});

/** 仕上げの読み（finalReader.ts）の答えの読み方と、本文の行への入れ方。claude は実行しない */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeFinal, parseFinal, tableParts, type TableIndex } from './finalReader.js';

const row = (n: number, more: object = {}) => ({
  row: n, name: '逆CBL→男性のレフトターン1回転半', move: 'reverse_cbl', entryMove: 'open_break', passSide: 'right', holdStart: 'double', holdEnd: 'RR',
  turn: null, leaderTurn: { direction: 'left', rotations: 1.5 }, story: { entry: '離れる', leader: '通す', follower: '' }, confidence: 0.9, facts: ['T1', 'P1'], changed: null, ...more,
});

test('parseFinal: 前後の文を捨て、行の番号の順に並べる', () => {
  const f = parseFinal('直しました。\n```json\n' + JSON.stringify({ title: ' 題 ', summary: '流れ', rows: [row(2), row(1)], unused: [{ id: 'T9', why: '陰' }, {}] }) + '\n```');
  assert.ok(f);
  assert.deepEqual(f.rows.map(r => r.row), [1, 2]);
  assert.equal(f.title, '題');
  assert.deepEqual(f.unused, [{ id: 'T9', why: '陰' }]);
  assert.deepEqual(f.rows[0].leaderTurn, { direction: 'left', rotations: 1.5 });
  assert.deepEqual(f.rows[0].story, { entry: '離れる', leader: '通す', follower: null });
});

test('parseFinal: 決まりに無い値は空に、回転数は半回転きざみに、名前や技の無い行・同じ番号の行は捨てる', () => {
  const f = parseFinal(JSON.stringify({ rows: [
    row(1, { holdStart: '両手', passSide: 'front', entryMove: 'jump', confidence: 3, turn: { by: 'woman', direction: 'right', rotations: 2.2 }, leaderTurn: { direction: 'up' } }),
    row(1), row(2, { name: ' ' }), row(3, { move: 'swing' }), null,
  ] }));
  assert.ok(f);
  assert.equal(f.rows.length, 1);
  const r = f.rows[0];
  assert.deepEqual([r.holdStart, r.passSide, r.entryMove, r.confidence, r.leaderTurn], [null, null, null, 1, null]);
  assert.deepEqual(r.turn, { by: 'follower', direction: 'right', rotations: 2 });
});

test('parseFinal: 読めない答え・使える行の無い答えは null（本文のまま続ける）', () => {
  assert.equal(parseFinal('分かりませんでした'), null);
  assert.equal(parseFinal('{"rows":[{"row":1}'), null);
  assert.equal(parseFinal('{"rows":[]}'), null);
});

test('mergeFinal: 本文の行を表の番号で置き換える。本文に無い行は足し、答えに無い行は本文のまま', () => {
  const index: TableIndex = { one: 0.2, rows: [
    { row: 1, one: -0.3, start: 0.1, doubts: [] }, { row: 2, one: 2.3, start: 2.31, doubts: ['x'] }, { row: 3, one: 4.9, start: null, doubts: [] }, { row: 4, one: 7.5, start: null, doubts: [] },
  ] };
  const main = { leader: { side: 'left' }, routine: { timing: 'on2', moves: [{ start: 9 }], rawMoves: [{ start: 0.1, name: 'A', style: ['x'], steps: [{}] }, { start: 2.31, name: 'B' }] } };
  const out = mergeFinal(main, parseFinal(JSON.stringify({ title: '題', rows: [row(1), row(3)] }))!, index) as unknown as
    { title: string; leader: object; routine: { checked: boolean; timing: string; rawMoves?: unknown; moves: Record<string, unknown>[] } };
  assert.deepEqual(out.routine.moves.map(m => [m.start, m.name]), [[0, '逆CBL→男性のレフトターン1回転半'], [2.31, 'B'], [4.9, '逆CBL→男性のレフトターン1回転半']]);
  assert.deepEqual(out.routine.moves[0].style, ['x']);
  assert.equal(out.routine.moves[0].steps, undefined);
  assert.equal(out.routine.moves[0].row, undefined);
  assert.equal(out.routine.checked, true);
  assert.equal(out.routine.rawMoves, undefined);   // 次の normalize_routine は仕上げた行から作る
  assert.deepEqual([out.title, out.leader, out.routine.timing], ['題', { side: 'left' }, 'on2']);
});

test('tableParts: 長い表は行のまとまりに分け、切れ目の前後の 1 行を参考として付ける', () => {
  const md = (n: number) => `横の間は 0.5 m。\n\n${Array.from({ length: n }, (_, k) => `## 行 ${k + 1}　1 = ${k} 秒\n\n写真: flow_0${k}.jpg`).join('\n\n')}\n`;
  assert.deepEqual(tableParts(md(3)), [md(3)]);
  const parts = tableParts(md(25), 10);
  assert.equal(parts.length, 3);
  assert.ok(parts.every(p => p.startsWith('横の間は 0.5 m。\n')));
  const own = parts.map(p => [...p.matchAll(/^## 行 (\d+)/gm)].map(m => Number(m[1])));
  assert.deepEqual(own.flat(), Array.from({ length: 25 }, (_, k) => k + 1));
  const refs = parts.map(p => [...p.matchAll(/^## 参考の行 (\d+)（答えに入れない）/gm)].map(m => Number(m[1])));
  assert.deepEqual(refs, [[own[1][0]], [own[0].at(-1), own[2][0]], [own[1].at(-1)]]);
});

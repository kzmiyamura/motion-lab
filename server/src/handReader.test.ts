/** 手のつなぎの読み取り（handReader.ts）の答えの読み方。claude は実行しない */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLimited } from './claudeAsk.js';
import { inParallel, splitEven } from './split.js';
import { joinHands, parseHands, type HandCell } from './handReader.js';

test('parseHands: 前後の文を捨て、時刻の順に並べる', () => {
  const r = parseHands('読みました。\n```json\n{"hands":[{"t":2,"links":["LR:waist"],"touch":[],"sure":0.9},{"t":1,"links":["RR:over"],"touch":["wL>shoulder"]}]}\n```');
  assert.deepEqual(r.map(h => h.t), [1, 2]);
  assert.deepEqual(r[0], { t: 1, links: ['RR:over'], touch: ['wL>shoulder'], sure: 0.5 });
});

test('parseHands: 決まりに無い書き方と、同じ手が 2 か所につながる答えを捨てる', () => {
  const [h] = parseHands(JSON.stringify({ hands: [
    { t: 1, links: ['LR:chest', 'LL:chest', 'RL:knee', 3], touch: ['wR>neck', 'mR>back', 'mR>waist', 'xR>back'], sure: 7 },
    { links: ['LR:chest'] },
  ] }));
  assert.deepEqual(h, { t: 1, links: ['LR:chest'], touch: ['mR>back'], sure: 1 });
});

test('parseHands: 読めない答えは空（骨格だけの手で作る）', () => {
  assert.deepEqual(parseHands('分かりませんでした'), []);
  assert.deepEqual(parseHands('{"hands":"none"}'), []);
  assert.deepEqual(parseHands('{"hands":[{"t":1}'), []);
});

test('splitEven / joinHands: 長い動画は分けて読み、参考に見せた前の 1 枚ぶんは捨ててつなぐ', () => {
  assert.deepEqual([12, 13, 18, 31].map(n => splitEven(Array(n).fill(0), 10).map(p => p.length)), [[12], [7, 6], [9, 9], [8, 8, 7, 8]]);
  const cell = (t: number, sure = 1): HandCell => ({ t, links: [], touch: [], sure });
  const got = joinHands([[cell(0), cell(1)], [cell(1, 0), cell(2), cell(3)], [cell(3, 0), cell(4)]], [0, 2, 4]);
  assert.deepEqual(got.map(h => [h.t, h.sure]), [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1]]);
});

test('inParallel: 同時に動かす本数を守り、並びを保ち、失敗した分だけ Error になる', async () => {
  let now = 0, most = 0;
  const job = (k: number) => async () => {
    most = Math.max(most, ++now);
    await new Promise(r => setTimeout(r, 5));
    now--;
    if (k === 2) throw new Error('x');
    return k;
  };
  const out = await inParallel([0, 1, 2, 3, 4].map(job), 2);
  assert.equal(most, 2);
  assert.deepEqual(out.map(v => (v instanceof Error ? 'NG' : v)), [0, 1, 'NG', 3, 4]);
});

test('isLimited: 利用枠切れは、答えが無いときだけ', () => {
  assert.ok(isLimited('Claude usage limit reached. Your limit will reset at 3pm', ''));
  assert.ok(isLimited('', 'API Error: overloaded'));
  assert.ok(!isLimited('{"hands":[]}', 'overloaded, retrying'));
  assert.ok(!isLimited('分からない', ''));
});

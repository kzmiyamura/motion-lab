/** 手のつなぎの読み取り（handReader.ts）の答えの読み方。claude は実行しない */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHands } from './handReader.js';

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

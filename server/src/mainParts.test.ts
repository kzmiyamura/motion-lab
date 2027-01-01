/** 長い動画の本文の読みを分けて、つなぎ直すところ（mainParts.ts）。claude は実行しない */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keepSheets, mainParts, mergeResults, partDir, partRecord, partSection, writeMerged } from './mainParts.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'parts-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const sheets = (n: number) => Array.from({ length: n }, (_, k) => ({ file: `flow_${String(k + 1).padStart(2, '0')}.jpg`, from: 1 + 5 * k, to: 5.8 + 5 * k }));
const index = (n: number) => {
  const f = path.join(dir, `index${n}.json`);
  writeFileSync(f, JSON.stringify({ count1Sec: 2, period8Sec: 2.5, sheets: sheets(n) }));
  return f;
};

test('mainParts: 短い動画は分けない。長い動画は受け持ちと、つながりを見る前の 1 枚を決める', () => {
  assert.deepEqual(mainParts(path.join(dir, 'none.json')), []);
  assert.deepEqual(mainParts(index(10)), []);
  const p = mainParts(index(12));
  assert.deepEqual(p.map(x => [x.k, x.n, x.sheets.length, x.before, x.from, x.to]), [[1, 2, 6, null, 1, 31], [2, 2, 6, 'flow_06.jpg', 31, 61.8]]);
  assert.equal(mainParts(index(31)).length, 4);
});

test('keepSheets / partSection: 受け持ちと参考の 1 枚だけを見せる', () => {
  const flow = path.join(dir, 'w', 'out', 'flow'), all = sheets(12).map(s => s.file);
  mkdirSync(flow, { recursive: true });
  for (const f of all) writeFileSync(path.join(flow, f), '');
  const p = mainParts(index(12))[1];
  keepSheets(path.join(dir, 'w'), p, all);
  assert.deepEqual(readdirSync(flow).sort(), all.slice(5));
  const s = partSection(p);
  assert.ok(s.includes('`flow_07.jpg`〜`flow_12.jpg`（31.0〜') && s.includes('`flow_06.jpg` は'));
  assert.ok(!partSection(mainParts(index(12))[0]).includes('参考'));
});

test('partRecord: 測った動きは受け持ちの行だけ。行に分かれていなければそのまま', () => {
  const md = ['横の間は 0.5 m。', ...[1, 16, 31, 46].map(t => `### 1 = ${(t + 1.3).toFixed(2)} 秒の行（${t.toFixed(1)}〜${(t + 2.5).toFixed(1)} 秒）\n\n- T${t}`)].join('\n\n') + '\n';
  const [a, b] = mainParts(index(12)).map(p => partRecord(md, p));
  assert.ok(a.startsWith('横の間は 0.5 m。') && b.startsWith('横の間は 0.5 m。'));
  assert.deepEqual([a, b].map(x => [...x.matchAll(/- T(\d+)/g)].map(m => m[1])), [['1', '16'], ['31', '46']]);
  assert.equal(partRecord('- T1\n', mainParts(index(12))[0]), '- T1\n');
});

test('mergeResults / writeMerged: 行と候補は受け持ちの時間のものだけをつなぎ、動画全体のことは最初のものを使う', () => {
  const p = mainParts(index(12)), r = (k: number, starts: number[]) => ({
    leader: { side: k ? 'right' : 'left' }, events: [{ t: 3 }, { t: 40 }], contestedResolutions: [{ from: 2 }, { from: 50 }], notes: `メモ${k}`,
    routine: { timing: 'on2', moves: starts.map(start => ({ start, by: k })) },
  });
  const merged = mergeResults(p, [r(0, [2, 30.9, 32]), r(1, [30.5, 32, 57])]) as ReturnType<typeof r> & { parts: number };
  assert.deepEqual(merged.routine.moves, [{ start: 2, by: 0 }, { start: 30.9, by: 0 }, { start: 32, by: 1 }, { start: 57, by: 1 }]);
  assert.deepEqual([merged.leader.side, merged.events, merged.contestedResolutions, merged.notes, merged.parts], ['left', [{ t: 3 }, { t: 40 }], [{ from: 2 }, { from: 50 }], 'メモ0\nメモ1', 2]);
  const job = path.join(dir, 'job');
  p.forEach((x, k) => {
    mkdirSync(path.join(partDir(job, x), 'out'), { recursive: true });
    writeFileSync(path.join(partDir(job, x), 'out', 'result.json'), JSON.stringify(r(k, [2 + 30 * k])));
    writeFileSync(path.join(partDir(job, x), 'out', 'report.md'), `# ${k}`);
  });
  const out = writeMerged(job, p);
  assert.equal(out.reportMd, '# 0');
  assert.deepEqual(JSON.parse(readFileSync(path.join(job, 'out', 'result.json'), 'utf-8')).routine.moves.map((m: { start: number }) => m.start), [2, 32]);
  assert.ok(existsSync(path.join(job, 'out', 'report.md')));
});

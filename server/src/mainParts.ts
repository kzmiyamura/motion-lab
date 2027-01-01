import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { splitEven } from './split.js';

/**
 * 長い動画の本文の読み取りを、続き写真のまとまりごとに分ける。
 * 1 回で全部を読ませると、時間も読む量も長さの分だけ増え、後ろほど粗くなる
 */
const SHEETS = 8;      // 1 回に読ませる続き写真の枚数（1 枚 = 8 カウント 2 つ = 約 5 秒。この 1.25 倍までは分けない）

type Sheet = { file: string; from: number; to: number };
export interface MainPart { k: number; n: number; sheets: string[]; before: string | null; from: number; to: number }
type Result = Record<string, unknown> & { routine?: Record<string, unknown> & { moves?: { start?: number }[] } };

/** out/flow/index.json から受け持ちを決める。分けなくてよい長さ・読めないときは空 */
export function mainParts(indexPath: string, size = SHEETS): MainPart[] {
  let sheets: Sheet[];
  try { sheets = (JSON.parse(readFileSync(indexPath, 'utf-8')) as { sheets?: Sheet[] }).sheets ?? []; } catch { return []; }
  const parts = splitEven(sheets, size);
  if (parts.length < 2) return [];
  return parts.map((p, k) => ({
    k: k + 1, n: parts.length, sheets: p.map(s => s.file), before: k ? parts[k - 1][parts[k - 1].length - 1].file : null,
    from: p[0].from, to: parts[k + 1]?.[0].from ?? p[p.length - 1].to + 1,
  }));
}

/** 作業場所に、受け持ちの写真（と、つながりを見るための前の 1 枚）だけを残す */
export function keepSheets(workDir: string, part: MainPart, all: string[]): void {
  const keep = new Set([...part.sheets, part.before]);
  for (const f of all) if (!keep.has(f)) rmSync(path.join(workDir, 'out', 'flow', f), { force: true });
}

/** 測った動きの記録から、受け持ちの行（と前の 1 行）だけを取り出す。行に分かれていない記録はそのまま */
export function partRecord(motion: string, part: MainPart): string {
  const [head, ...rows] = `\n${motion}`.split(/\n(?=### 1 = )/);
  if (!rows.length) return motion;
  const at = (r: string) => Number(/（(-?[\d.]+)〜/.exec(r)?.[1] ?? NaN);
  const mine = rows.filter(r => at(r) >= part.from - 0.6 && at(r) < part.to - 0.6);
  return [head.trim(), ...mine.map(r => r.trim())].filter(Boolean).join('\n\n');
}

/** 受け持ちだけを書かせる指示 */
export function partSection(part: MainPart): string {
  return [
    `## 受け持ち（この動画は長いので ${part.n} つに分けて読む。あなたは ${part.k} 番目）`,
    '',
    `- **行にするのは \`${part.sheets[0]}\`〜\`${part.sheets[part.sheets.length - 1]}\`（${part.from.toFixed(1)}〜${part.to.toFixed(1)} 秒）だけ**。ほかの時間は別の人が読む`,
    ...(part.before ? [`- \`${part.before}\` は、手・位置・向きが前からどうつながるかを見るための参考。行にしない`] : []),
    '- `routine.moves`・`events`・`contestedResolutions` には、この時間のものだけを書く。`report.md` の行も同じ（リーダーの見分け方は省かない）',
  ].join('\n');
}

/** 受け持ちごとの result.json を 1 つにつなぐ。リーダーなど動画全体のことは最初の受け持ちのものを使う */
export function mergeResults(parts: MainPart[], results: Result[]): Result {
  const mine = (t: unknown, k: number) => typeof t !== 'number' || ((k === 0 || t >= parts[k].from - 0.01) && (k + 1 >= parts.length || t < parts[k + 1].from - 0.01));
  const list = (r: Result, key: string) => (Array.isArray(r[key]) ? r[key] as Record<string, unknown>[] : []);
  const first = results[0];
  return {
    ...first,
    contestedResolutions: results.flatMap((r, k) => list(r, 'contestedResolutions').filter(c => mine(c.from, k))),
    events: results.flatMap((r, k) => list(r, 'events').filter(e => mine(e.t, k))),
    routine: { ...first.routine, moves: results.flatMap((r, k) => (r.routine?.moves ?? []).filter(m => mine(m.start, k))) },
    notes: results.map(r => r.notes).filter(Boolean).join('\n'),
    parts: parts.length,
  };
}

/** 受け持ちの成果物の置き場所（ジョブの作業フォルダと同じ形にして、回収の関数をそのまま使う） */
export const partDir = (jobDir: string, part: MainPart) => path.join(jobDir, 'out', 'parts', String(part.k));

/** 受け持ちごとの成果物を、いつもの out/result.json と out/report.md にまとめる。report.md は後で行から作り直すので、最初の受け持ちのものを置く */
export function writeMerged(jobDir: string, parts: MainPart[]): { reportMd: string; resultJson: string } {
  const read = (p: MainPart, f: string) => readFileSync(path.join(partDir(jobDir, p), 'out', f), 'utf-8');
  const resultJson = JSON.stringify(mergeResults(parts, parts.map(p => JSON.parse(read(p, 'result.json')) as Result)), null, 2);
  const reportMd = read(parts[0], 'report.md'), out = path.join(jobDir, 'out');
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'result.json'), resultJson, 'utf-8');
  writeFileSync(path.join(out, 'report.md'), reportMd, 'utf-8');
  return { reportMd, resultJson };
}

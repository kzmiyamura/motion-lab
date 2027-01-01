import { copyFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askClaude } from './claudeAsk.js';
import { ClaudeRateLimitError, makeWorkdir } from './claudeRunner.js';
import { inParallel, splitEven } from './split.js';

/**
 * 手のつなぎの読み取り。make_hand_sheets.py が作る手元の大きな写真（半拍ごと）を Claude に見せ、
 * どの手とどの手がつながっているか・相手の体に置いた手を、コマごとに答えさせる。
 * 骨格の手首だけで決めると、体の陰に入った瞬間に「離した」ことになるため（3D で手が離れる）
 */
const PROMPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prompts/hand-reading.md');

export type HandCell = { t: number; links: string[]; touch: string[]; sure: number };
type Sheet = { file: string; row: number; cells: { c: string; t: number }[] };

const LINK = /^([LR])([LR]):(low|waist|chest|shoulder|face|over|mneck|wneck|mback|wback)$/;
const TOUCH = /^([mw])([LR])>(back|shoulder|neck|chest|waist|arm)$/;

/** 答えの文字列から使える行だけを取り出す。同じ手が 2 か所につながっている答えは後ろを捨てる */
export function parseHands(text: string): HandCell[] {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return [];
  let rows: unknown;
  try { rows = (JSON.parse(text.slice(a, b + 1)) as { hands?: unknown }).hands; } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const out: HandCell[] = [];
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r.t !== 'number' || !Number.isFinite(r.t)) continue;
    const used = new Set<string>(), links: string[] = [], touch: string[] = [];
    for (const l of Array.isArray(r.links) ? r.links : []) {
      const m = typeof l === 'string' ? LINK.exec(l) : null;
      if (!m || used.has(`m${m[1]}`) || used.has(`w${m[2]}`)) continue;
      used.add(`m${m[1]}`); used.add(`w${m[2]}`); links.push(l as string);
    }
    for (const l of Array.isArray(r.touch) ? r.touch : []) {
      const m = typeof l === 'string' ? TOUCH.exec(l) : null;
      if (!m || used.has(m[1] + m[2])) continue;
      used.add(m[1] + m[2]); touch.push(l as string);
    }
    out.push({ t: r.t, links, touch, sure: typeof r.sure === 'number' ? Math.min(1, Math.max(0, r.sure)) : 0.5 });
  }
  return out.sort((x, y) => x.t - y.t);
}

/** 1 回に読ませる写真の枚数と、同時に読ませる本数（1 枚 = 4 カウント。全部を 1 回で読ませると、長い動画は終わらず後ろほど粗くなる） */
const SHEETS = 10, PARALLEL = 2;

/** sheetDir = make_hand_sheets.py の出力（<jobDir>/out/hands の hand_*.jpg と index.json） */
export async function readHands(sheetDir: string, signal: AbortSignal): Promise<{ hands: HandCell[]; raw: string }> {
  const sheets = (JSON.parse(readFileSync(path.join(sheetDir, 'index.json'), 'utf-8')) as { sheets: Sheet[] }).sheets;
  const parts = splitEven(sheets, SHEETS), base = readFileSync(PROMPT, 'utf-8'), outDir = path.dirname(path.resolve(sheetDir));
  const got = await inParallel(parts.map((part, k) => async () => {
    const before = k ? parts[k - 1][parts[k - 1].length - 1] : null;       // 手は前から続いているので、直前の 1 枚も見せる
    const show = before ? [before, ...part] : part, workDir = makeWorkdir('hands');
    for (const s of show) copyFileSync(path.join(sheetDir, s.file), path.join(workDir, s.file));
    const list = show.map(s => `- \`${s.file}\`: ${s.cells[0].t}〜${s.cells[s.cells.length - 1].t} 秒（${s.cells.length} コマ）`).join('\n');
    const note = before ? `\n最初の \`${before.file}\` は、手がどうつながって始まるかを見るための 1 枚。答えには入れない。\n` : '';
    return askClaude('hands', workDir, `${base}\n## 画像の一覧（${show.length} 枚）\n\n${list}\n${note}`, show.length + 20, outDir, signal);
  }), PARALLEL);
  const bad = got.filter((g): g is Error => g instanceof Error);
  const limited = bad.find(e => e instanceof ClaudeRateLimitError);
  if (limited || bad.length === got.length) throw limited ?? bad[0];
  for (const e of bad) console.warn(`[handReader] 一部を読めなかった: ${e.message.slice(-300)}`);
  return { hands: joinHands(got.map(g => (g instanceof Error ? [] : parseHands(g))), parts.map(p => p[0].cells[0].t)), raw: got.map(String).join('\n') };
}

/** 分けて読んだ答えをつなぐ。starts = それぞれの受け持ちの始まり（参考に見せた前の 1 枚ぶんは捨てる） */
export function joinHands(parts: HandCell[][], starts: number[]): HandCell[] {
  return parts.flatMap((p, k) => p.filter(h => (k === 0 || h.t >= starts[k] - 0.01) && (k + 1 >= parts.length || h.t < starts[k + 1] - 0.01)));
}

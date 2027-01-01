import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askClaude } from './claudeAsk.js';
import { ClaudeRateLimitError, makeWorkdir } from './claudeRunner.js';
import { inParallel, splitEven } from './split.js';

/**
 * 仕上げの読み: 測った動き（全コマの骨格）・手の読み取り（拡大写真）・本文（続き写真）を 8 カウントごとに 1 枚の表に並べ
 * （motion_facts.py table。規則で見つけた食い違いも添える）、食い違う所だけ写真で確かめて、行を書き直させる。
 * 写真を 1 枚ずつ見る読み取りは動きに弱く、測った動きとつないだ手を突き合わせて初めて「だれが・いつ・どちらへ」が合うため。
 * 補助の段なので、失敗したら本文の行のまま続ける
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROMPT = path.resolve(HERE, '../prompts/final-reading.md');
const FACTS = path.resolve(HERE, '../analysis/motion_facts.py');
type RunPython = (args: string[], signal: AbortSignal) => Promise<void>;

const MOVES = new Set(['basic', 'cbl', 'cbl_inside_turn', 'cbl_outside_turn', 'reverse_cbl', 'right_turn', 'left_turn', 'leader_turn', 'copa',
  'hand_change', 'wrap', 'hammerlock', 'shadow', 'dip', 'shine', 'other']);
const HOLDS = new Set(['LR', 'RR', 'RL', 'LL', 'double', 'cross_R', 'cross_L', 'cross', 'twist', 'closed', 'none']);
const ENTRIES = new Set(['open_break', 'closed', 'turn', 'other']);
const SIDES = new Set(['left', 'right', 'return']);

type Turn = { by?: 'follower' | 'leader' | 'both'; direction: 'left' | 'right'; rotations: number };
export type FinalRow = {
  row: number; name: string; move: string; entryMove: string | null; passSide: string | null; holdStart: string | null; holdEnd: string | null;
  turn: Turn | null; leaderTurn: Turn | null; story: { entry: string | null; leader: string | null; follower: string | null };
  confidence: number; facts: string[]; changed: string | null;
};
export type Final = { title: string | null; summary: string | null; rows: FinalRow[]; unused: { id: string; why: string }[] };
/** 表の索引（motion_facts.py table の .json）: row = 行の番号、one = その行の「1」の秒、start = 本文の行の start（無ければ null） */
export type TableIndex = { one: number | null; rows: { row: number; one: number; start: number | null; doubts: string[] }[] };

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const oneOf = (v: unknown, set: Set<string>): string | null => (typeof v === 'string' && set.has(v) ? v : null);

function turnOf(v: unknown, withBy: boolean): Turn | null {
  const t = v as { by?: unknown; direction?: unknown; rotations?: unknown } | null;
  if (!t || typeof t !== 'object' || (t.direction !== 'left' && t.direction !== 'right')) return null;
  const n = typeof t.rotations === 'number' && t.rotations > 0 ? Math.min(6, Math.max(0.5, Math.round(t.rotations * 2) / 2)) : 1;
  return { ...(withBy ? { by: t.by === 'leader' || t.by === 'both' ? t.by : 'follower' as const } : {}), direction: t.direction, rotations: n };
}

/** 答えの文字列 → 仕上げの行。JSON が読めない・行が 1 つも使えないときは null */
export function parseFinal(answer: string): Final | null {
  const a = answer.indexOf('{'), b = answer.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let d: Record<string, unknown>;
  try { d = JSON.parse(answer.slice(a, b + 1)) as Record<string, unknown>; } catch { return null; }
  const rows: FinalRow[] = [];
  for (const r of Array.isArray(d.rows) ? d.rows as Record<string, unknown>[] : []) {
    const name = text(r?.name), move = oneOf(r?.move, MOVES);
    if (!name || !move || typeof r.row !== 'number' || rows.some(x => x.row === r.row)) continue;
    const s = (r.story ?? {}) as Record<string, unknown>;
    rows.push({
      row: r.row, name, move, entryMove: oneOf(r.entryMove, ENTRIES), passSide: oneOf(r.passSide, SIDES),
      holdStart: oneOf(r.holdStart, HOLDS), holdEnd: oneOf(r.holdEnd, HOLDS), turn: turnOf(r.turn, true), leaderTurn: turnOf(r.leaderTurn, false),
      story: { entry: text(s.entry), leader: text(s.leader), follower: text(s.follower) },
      confidence: typeof r.confidence === 'number' ? Math.min(1, Math.max(0, r.confidence)) : 0.6,
      facts: Array.isArray(r.facts) ? r.facts.filter((x): x is string => typeof x === 'string') : [], changed: text(r.changed),
    });
  }
  if (!rows.length) return null;
  const unused = (Array.isArray(d.unused) ? d.unused as Record<string, unknown>[] : [])
    .flatMap(u => (text(u?.id) ? [{ id: text(u.id)!, why: text(u.why) ?? '' }] : []));
  return { title: text(d.title), summary: text(d.summary), rows: rows.sort((x, y) => x.row - y.row), unused };
}

type Move = Record<string, unknown> & { start?: number };
type Result = Record<string, unknown> & { routine?: Record<string, unknown> & { moves?: Move[]; rawMoves?: Move[] } };

/** 本文の result.json に仕上げの行を入れる。答えに無い行は本文のまま。行の頭は表の「1」（動画の頭より前なら 0） */
export function mergeFinal(result: Result, final: Final, index: TableIndex): Result {
  const before = result.routine?.rawMoves ?? result.routine?.moves ?? [];
  const moves = index.rows.flatMap(({ row, one, start }) => {
    const old = start === null ? undefined : before.find(m => m.start === start), now = final.rows.find(r => r.row === row);
    if (!now) return old ? [old] : [];
    const { row: _, confidence, ...rest } = now;
    return [{ counts: 8, evidence: 'seen', ...old, ...rest, steps: undefined, confidence, start: index.one === null ? one : Math.max(0, one) }];
  });
  const { rawMoves: _, ...routine } = result.routine ?? {};
  return { ...result, routine: { ...routine, moves, checked: true }, title: final.title ?? undefined, summaryText: final.summary ?? undefined, unusedFacts: final.unused };
}

/** 1 回に仕上げさせる行数と、同時に動かす本数（1 行 = 8 カウント = 約 2.6 秒） */
const ROWS = 12, PARALLEL = 2;

/** 表を行のまとまりに分ける。切れ目の前後の 1 行は、つながりを見るための参考として付ける */
export function tableParts(md: string, size = ROWS): string[] {
  const [head, ...rows] = `\n${md}`.split(/\n(?=## 行 \d)/);
  const parts = splitEven(rows, size), ref = (r: string) => r.replace(/^## 行 (\d+)/, '## 参考の行 $1（答えに入れない）');
  return parts.map((p, k) => [
    head.trim(),
    ...(k ? [ref(parts[k - 1][parts[k - 1].length - 1])] : []), ...p, ...(k + 1 < parts.length ? [ref(parts[k + 1][0])] : []),
  ].map(x => x.trim()).filter(Boolean).join('\n\n') + '\n');
}

/** 表と、そこに書いてある写真だけを置いた作業場所で Claude に読ませ、答えの文字列を返す */
function ask(outDir: string, md: string, signal: AbortSignal): Promise<string> {
  const workDir = makeWorkdir(`final-${path.basename(path.dirname(path.resolve(outDir)))}`);
  writeFileSync(path.join(workDir, 'table.md'), md, 'utf-8');
  const files = [...new Set(md.match(/\b(?:flow|hand)_\w+\.jpg/g) ?? [])];
  for (const f of files) {
    const src = path.join(outDir, f.startsWith('flow') ? 'flow' : 'hands', f);
    if (existsSync(src)) copyFileSync(src, path.join(workDir, f));
  }
  const prompt = `${readFileSync(PROMPT, 'utf-8')}\n## ファイル\n\n\`table.md\` と写真 ${files.length} 枚。全部このフォルダにある: ${workDir}\n`;
  return askClaude('final', workDir, prompt, files.length + 30, outDir, signal);
}

/** out/result.json の行を仕上げる。本文のままの行は out/check/result.main.json に残す。失敗したら何も変えずに false */
export async function finalReading(measurementsPath: string, runPython: RunPython, signal: AbortSignal): Promise<boolean> {
  const outDir = path.dirname(measurementsPath), dir = path.join(outDir, 'check'), resultPath = path.join(outDir, 'result.json');
  try {
    mkdirSync(dir, { recursive: true });
    const main = readFileSync(resultPath, 'utf-8'), table = path.join(dir, 'table.md');
    writeFileSync(path.join(dir, 'result.main.json'), main, 'utf-8');
    await runPython([FACTS, 'table', measurementsPath, resultPath, table], signal);
    const index = JSON.parse(readFileSync(path.join(dir, 'table.json'), 'utf-8')) as TableIndex;
    const parts = tableParts(readFileSync(table, 'utf-8'));
    const answers = await inParallel(parts.map(md => () => ask(outDir, md, signal)), PARALLEL);
    writeFileSync(path.join(dir, 'answer.txt'), answers.map(String).join('\n\n'), 'utf-8');
    const limited = answers.find(a => a instanceof ClaudeRateLimitError);
    if (limited) throw limited;
    const finals = answers.flatMap(a => (a instanceof Error ? [] : parseFinal(a) ?? []));
    if (!finals.length) throw answers.find((a): a is Error => a instanceof Error) ?? new Error('答えが読めない');
    // 分けて読んだときの題と要約は一部しか見ていないので、本文のものを残す
    const final: Final = parts.length === 1 ? finals[0] : { title: null, summary: null, rows: finals.flatMap(f => f.rows), unused: finals.flatMap(f => f.unused) };
    writeFileSync(resultPath, JSON.stringify(mergeFinal(JSON.parse(main) as Result, final, index), null, 2), 'utf-8');
    console.log(`[finalReader] rows=${final.rows.length}/${index.rows.length} 食い違い=${index.rows.reduce((n, r) => n + r.doubts.length, 0)} 直した行=${final.rows.filter(r => r.changed).length}`);
    return true;
  } catch (e) {
    if (signal.aborted || e instanceof ClaudeRateLimitError) throw e;
    console.warn(`[finalReader] skipped: ${e instanceof Error ? e.message.slice(-300) : e}`);
    return false;
  }
}

/** 仕上げた行（normalize の後）から report.md を書き直す。シートと本文が食い違わないように、行の文をそのまま使う */
export async function writeFinalReport(measurementsPath: string, runPython: RunPython, signal: AbortSignal): Promise<string | null> {
  const outDir = path.dirname(measurementsPath), report = path.join(outDir, 'report.md');
  try {
    mkdirSync(path.join(outDir, 'check'), { recursive: true });
    copyFileSync(report, path.join(outDir, 'check', 'report.main.md'));
    await runPython([FACTS, 'report', measurementsPath, path.join(outDir, 'result.json'), report], signal);
    return readFileSync(report, 'utf-8');
  } catch (e) {
    console.warn(`[finalReader] report skipped: ${e instanceof Error ? e.message.slice(-300) : e}`);
    return null;
  }
}

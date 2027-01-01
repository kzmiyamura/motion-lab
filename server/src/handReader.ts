import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClaudeArgs, claudeEnv, modelForStep, removeWorkdir, stageFlatDir } from './claudeRunner.js';
import { recordClaudeUsageFromStdout } from './claudeUsage.js';

/**
 * 手のつなぎの読み取り。make_hand_sheets.py が作る手元の大きな写真（半拍ごと）を Claude に見せ、
 * どの手とどの手がつながっているか・相手の体に置いた手を、コマごとに答えさせる。
 * 骨格の手首だけで決めると、体の陰に入った瞬間に「離した」ことになるため（3D で手が離れる）
 */
const PROMPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prompts/hand-reading.md');
const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';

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

/** sheetDir = make_hand_sheets.py の出力（<jobDir>/out/hands の hand_*.jpg と index.json） */
export function readHands(sheetDir: string, signal: AbortSignal): Promise<{ hands: HandCell[]; raw: string }> {
  const index = JSON.parse(readFileSync(path.join(sheetDir, 'index.json'), 'utf-8')) as { sheets: Sheet[] };
  const list = index.sheets.map(s => `- \`${s.file}\`: ${s.cells[0].t}〜${s.cells[s.cells.length - 1].t} 秒（${s.cells.length} コマ）`).join('\n');
  const prompt = `${readFileSync(PROMPT, 'utf-8')}\n## 画像の一覧（${index.sheets.length} 枚）\n\n${list}\n`;
  const workDir = stageFlatDir(sheetDir, 'hands');
  const model = modelForStep('hands'), outDir = path.dirname(path.resolve(sheetDir));
  return new Promise((resolve, reject) => {
    const proc = spawn(CLAUDE_BIN, buildClaudeArgs('hands', String(index.sheets.length + 20), model), {
      cwd: workDir, env: claudeEnv(), signal, shell: process.platform === 'win32',
    });
    let stdout = '', stderr = '';
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.stdin.on('error', () => { /* noop */ });
    proc.stdin.write(prompt);
    proc.stdin.end();
    proc.on('error', e => { removeWorkdir(workDir); reject(e); });
    proc.on('exit', code => {
      removeWorkdir(workDir);
      recordClaudeUsageFromStdout(outDir, path.basename(path.dirname(outDir)), 'hands', stdout, model);
      let text = '';
      try { text = (JSON.parse(stdout) as { result?: string }).result ?? ''; } catch { /* 途中で切れた */ }
      if (code !== 0 && !text) return reject(new Error(`手の読み取りに失敗 (${code}): ${stderr.slice(-300)}`));
      resolve({ hands: parseHands(text), raw: text });
    });
  });
}

import { spawn } from 'node:child_process';
import { buildClaudeArgs, claudeEnv, modelForStep, removeWorkdir } from './claudeRunner.js';
import { recordClaudeUsageFromStdout } from './claudeUsage.js';
import path from 'node:path';

/** 写真を読んで答えを書くだけの Claude（手の読み取り・仕上げ）の共通部分 */
const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';

/** workDir（見せる写真だけを置いた場所。終わったら消す）で 1 回読ませ、答えの文字列を返す。outDir = ジョブの out（使用量を書く） */
export function askClaude(kind: 'hands' | 'final', workDir: string, prompt: string, maxTurns: number, outDir: string, signal: AbortSignal): Promise<string> {
  const model = modelForStep(kind);
  return new Promise((resolve, reject) => {
    const proc = spawn(CLAUDE_BIN, buildClaudeArgs(kind, String(maxTurns), model), {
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
      recordClaudeUsageFromStdout(outDir, path.basename(path.dirname(path.resolve(outDir))), kind, stdout, model);
      let answer = '';
      try { answer = (JSON.parse(stdout) as { result?: string }).result ?? ''; } catch { /* 途中で切れた */ }
      if (code !== 0 && !answer) return reject(new Error(`読み取りに失敗 (${kind}, ${code}): ${stderr.slice(-300)}`));
      resolve(answer);
    });
  });
}

/** size 個くらいずつに、なるべく同じ長さで分ける（size の 1.25 倍までは分けない） */
export function splitEven<T>(list: T[], size: number): T[][] {
  const n = list.length <= size * 1.25 ? 1 : Math.ceil(list.length / size);
  return Array.from({ length: n }, (_, k) => list.slice(Math.round((k * list.length) / n), Math.round(((k + 1) * list.length) / n)));
}

/** 長い動画は分けて同時に読ませる。limit 本まで同時に動かし、失敗した分は Error のまま返す */
export async function inParallel<T>(jobs: (() => Promise<T>)[], limit: number): Promise<(T | Error)[]> {
  const out: (T | Error)[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      try { out[i] = await jobs[i](); } catch (e) { out[i] = e instanceof Error ? e : new Error(String(e)); }
    }
  }));
  return out;
}

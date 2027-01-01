import { spawn } from 'node:child_process';
import { buildClaudeArgs, claudeEnv, ClaudeRateLimitError, modelForStep, removeWorkdir } from './claudeRunner.js';
import { recordClaudeUsageFromStdout } from './claudeUsage.js';
import path from 'node:path';

/** 写真を読んで答えを書くだけの Claude（手の読み取り・仕上げ）の共通部分 */
const CLAUDE_BIN = process.env.CLAUDE_BIN ?? 'claude';
const LIMIT = /rate limit|usage limit|hit your limit|limit reached|overloaded/i;

/** 利用枠を使い切って答えが返らなかったか（答えの JSON があれば、途中で何か出ていても使う） */
export const isLimited = (answer: string, stderr: string) => !answer.includes('{') && LIMIT.test(`${answer}\n${stderr}`);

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
      if (isLimited(answer, stderr)) return reject(new ClaudeRateLimitError(`レート制限を検知しました (${kind})。${(answer || stderr).slice(-300)}`));
      if (code !== 0 && !answer) return reject(new Error(`読み取りに失敗 (${kind}, ${code}): ${stderr.slice(-300)}`));
      resolve(answer);
    });
  });
}

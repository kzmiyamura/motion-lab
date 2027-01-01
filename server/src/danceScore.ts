import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeRateLimitError } from './claudeRunner.js';
import { readHands } from './handReader.js';

/**
 * 3D の段: 動画の 2 人をそのまま 3D のキャラクターに踊らせる譜面 out/dance.json を作る。
 *   1. 手元の大きな写真（dance_stage.py sheets）
 *   2. 手のつなぎを Claude に読ませる（handReader.ts）。本体の読み取りと同時に走らせて、待ち時間を増やさない
 *   3. 骨格の測定と合わせて譜面にする（dance_stage.py score）
 * 補助的な段なので、失敗してもジョブは止めない。手が読めなければ骨格だけの手で作る
 */
const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../analysis/dance_stage.py');
type RunPython = (args: string[], signal: AbortSignal) => Promise<void>;
const why = (e: unknown) => (e instanceof Error ? e.message.slice(-300) : String(e));

/** 1 と 2。本体の読み取りの前に呼び、返ってきた Promise を後で待つ。失敗しても止めない（利用枠切れだけは投げて、ジョブごと後でやり直す） */
export async function startHandReading(videoPath: string, measurementsPath: string, runPython: RunPython, signal: AbortSignal): Promise<boolean> {
  const dir = path.join(path.dirname(measurementsPath), 'hands');
  try {
    if (!existsSync(path.join(path.dirname(measurementsPath), 'foot.npz'))) return false;
    rmSync(dir, { recursive: true, force: true });
    await runPython([STAGE, 'sheets', videoPath, measurementsPath], signal);
    const r = await readHands(dir, signal);
    if (!r.hands.length) throw new Error('答えが読めない');
    writeFileSync(path.join(dir, 'hands.json'), JSON.stringify({ hands: r.hands }), 'utf-8');
    return true;
  } catch (e) {
    if (e instanceof ClaudeRateLimitError) throw e;
    console.warn(`[danceScore] hands skipped: ${why(e)}`);
    return false;
  }
}

/** 3。手の読み取りが終わってから呼ぶ */
export async function writeDanceScore(measurementsPath: string, runPython: RunPython, signal: AbortSignal): Promise<boolean> {
  try {
    if (!existsSync(path.join(path.dirname(measurementsPath), 'foot.npz'))) return false;
    await runPython([STAGE, 'score', measurementsPath], signal);
    return true;
  } catch (e) {
    console.warn(`[danceScore] skipped: ${why(e)}`);
    return false;
  }
}

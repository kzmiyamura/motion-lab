/**
 * 解析ジョブの進捗（%）。メモリだけで持ち、ディスクには書かない（再起動で消える = running は recover で queued に戻るので問題ない）。
 *
 * 段階の重みは、実際に流れたジョブの各段階の秒数から決めた（直近4本 e9b6c3b7 / 9739c1e2 / 31068380 / 689acc5e の平均、合計約 950 秒）:
 *   cv（リーダー確認の Claude + 骨格抽出 + ビート）約 264 秒 / strips 約 70 / debug 動画 約 16 /
 *   claude main 約 207 / make_move_frames 約 347 / report（正規化 + 場面画像 + 保存）約 46
 * 段階の中の進み具合: cv は analyze_pair.py の処理済みコマ数、claude は読んだ画像の枚数。
 * claude は画像をすべて読み終わるのが段階の 20〜30%（実測 4 本）なので、画像の読了を段階の前半 25% に割り当て、残りは段階が終わるまで待つ。
 * 逆戻りはさせない（同じジョブの % は単調増加）。
 */

export type JobStage = 'cv' | 'strips' | 'debug' | 'claude' | 'moveFrames' | 'report';

/** 順番と重み（合計 100） */
export const STAGE_WEIGHTS: readonly { stage: JobStage; weight: number }[] = [
  { stage: 'cv', weight: 28 },
  { stage: 'strips', weight: 7 },
  { stage: 'debug', weight: 2 },
  { stage: 'claude', weight: 22 },
  { stage: 'moveFrames', weight: 36 },
  { stage: 'report', weight: 5 },
];

/** claude 段階のうち、画像を読み終えるまでに割り当てる割合 */
export const CLAUDE_IMAGE_SHARE = 0.25;

/** 段階の開始位置（%）と、その段階の幅 */
export function stageSpan(stage: JobStage): { start: number; width: number } {
  let start = 0;
  for (const s of STAGE_WEIGHTS) {
    if (s.stage === stage) return { start, width: s.weight };
    start += s.weight;
  }
  throw new Error(`unknown stage: ${stage}`);
}

/** 段階 + 段階の中の進み具合（0〜1）から全体の % を出す。常に 0〜99 の整数（100 は done のときだけ） */
export function overallPercent(stage: JobStage, frac: number): number {
  const { start, width } = stageSpan(stage);
  const f = Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
  return Math.min(99, Math.floor(start + width * f));
}

/** claude 段階の中の進み（読んだ画像 / 全画像）。全画像が 0 のときは 0 */
export function claudeFraction(imagesRead: number, imageTotal: number): number {
  if (!(imageTotal > 0)) return 0;
  return CLAUDE_IMAGE_SHARE * Math.max(0, Math.min(1, imagesRead / imageTotal));
}

const progress = new Map<string, number>();

/** 段階に入った（段階内 0%）／段階の中で進んだ。逆戻りはしない */
export function setJobProgress(jobId: string, stage: JobStage, frac = 0): void {
  const pct = overallPercent(stage, frac);
  if (pct > (progress.get(jobId) ?? -1)) progress.set(jobId, pct);
}

export function getJobProgress(jobId: string): number | null {
  return progress.get(jobId) ?? null;
}

export function clearJobProgress(jobId: string): void {
  progress.delete(jobId);
}

/** analyze_pair.py が stderr に書く進捗行 "PROGRESS 120/900" を読む。違う行は null */
export function parseProgressLine(line: string): number | null {
  const m = /^PROGRESS (\d+)\/(\d+)\s*$/.exec(line);
  if (!m || !(Number(m[2]) > 0)) return null;
  return Math.max(0, Math.min(1, Number(m[1]) / Number(m[2])));
}

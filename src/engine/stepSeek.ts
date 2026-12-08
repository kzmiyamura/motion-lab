/**
 * コマ送りの目標位置。連打でシークがまだ終わっていないうちは el.currentTime が古いままなので、
 * シーク中は「前回の目標位置」に刻みを足していく（押した回数ぶん進む）。
 * シークしていないときは今の再生位置から始める。0 〜 duration に収める。
 */
export function nextStepTarget(opts: {
  /** el.seeking */
  seeking: boolean;
  /** 前回の目標位置（無ければ null） */
  target: number | null;
  /** el.currentTime */
  current: number;
  dir: 1 | -1;
  /** 1 コマの秒数 */
  size: number;
  /** el.duration（不明・無限は無視） */
  duration: number;
}): number {
  const base = opts.seeking && opts.target !== null ? opts.target : opts.current;
  const max = Number.isFinite(opts.duration) && opts.duration > 0 ? opts.duration : Infinity;
  return Math.min(max, Math.max(0, base + opts.dir * opts.size));
}

/** YouTube のように seeking が取れない相手向け: 直近 windowMs 以内の目標位置があればそれを基準にする */
export function nextStepTargetByTime(opts: {
  now: number;
  last: { t: number; at: number } | null;
  current: number;
  dir: 1 | -1;
  size: number;
  duration: number;
  windowMs?: number;
}): number {
  const recent = opts.last !== null && opts.now - opts.last.at < (opts.windowMs ?? 300);
  return nextStepTarget({
    seeking: recent, target: opts.last ? opts.last.t : null,
    current: opts.current, dir: opts.dir, size: opts.size, duration: opts.duration,
  });
}

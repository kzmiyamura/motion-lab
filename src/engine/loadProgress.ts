/**
 * 動画を開いてから再生が始まるまで（と、途中でバッファが切れたとき）の「読み込み中 N%・あと約N秒」の計算。
 * DOM にも hls.js にも依存しない純粋な関数だけ（FilePlayer 側が値を集めて渡す）。
 *
 * 分母 = 再生を始めるのに要る分 = 先読み REQUIRED_SEC 秒（hls.js では読み込み中のセグメントが長ければその長さ。
 *        セグメントは全部届いてからでないと再生に使えないため）。
 * 分子 = いま再生位置から先にある先読み秒数（video.buffered）＋ hls.js が読み込み中のセグメントの届いた割合 × その長さ。
 */

/** 再生を始めるのに要る先読み（秒） */
export const REQUIRED_SEC = 3;

export interface BufferedLike {
  length: number;
  start(i: number): number;
  end(i: number): number;
}

/** 再生位置 t を含むバッファ範囲の終わりまでの秒数。含む範囲が無ければ 0（範囲の頭が t より少し先でも 0.3 秒までは含むとみなす） */
export function aheadSec(buffered: BufferedLike, t: number): number {
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= t + 0.3 && buffered.end(i) > t) return buffered.end(i) - Math.max(t, buffered.start(i));
  }
  return 0;
}

/** 読み込みの進み（秒換算）と必要量から 0〜99 の整数。100 は再生開始（表示を消す）のときだけ */
export function loadPercent(progressSec: number, needSec: number): number {
  if (!(needSec > 0)) return 0;
  return Math.max(0, Math.min(99, Math.floor((progressSec / needSec) * 100)));
}

export interface Sample { t: number; v: number }

/** 直近 windowMs の標本から、必要量に届くまでの残り秒数（目安）。速さが取れないうちは null */
export function etaSeconds(samples: Sample[], needSec: number, windowMs = 5000, minSpanMs = 1500): number | null {
  if (samples.length < 2) return null;
  const last = samples[samples.length - 1];
  const recent = samples.filter(s => last.t - s.t <= windowMs);
  const first = recent[0];
  const span = last.t - first.t;
  if (span < minSpanMs) return null;
  const rate = (last.v - first.v) / (span / 1000); // 秒換算で 1 秒あたりどれだけ進むか
  if (!(rate > 0.01)) return null;
  const remain = needSec - last.v;
  return remain <= 0 ? 0 : remain / rate;
}

/** 「読み込み中 40%・あと約3秒」。残りが取れなければ % だけ。1 秒未満は「あと約1秒」、99 秒超は出さない */
export function loadLabel(percent: number | null, eta: number | null, elapsedSec = 0): string {
  // % が取れない（内蔵 HLS で先読みがまだ無い）間は、仮の % を出さず経過秒だけ
  if (percent === null) return `読み込み中…（${elapsedSec}秒）`;
  const base = `読み込み中 ${percent}%`;
  if (eta === null || eta > 99) return base;
  return `${base}・あと約${Math.max(1, Math.ceil(eta))}秒`;
}

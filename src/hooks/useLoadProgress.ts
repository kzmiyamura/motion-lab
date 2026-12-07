import { useEffect, useState, type RefObject } from 'react';
import Hls from 'hls.js';
import type { Fragment } from 'hls.js';
import { REQUIRED_SEC, aheadSec, etaSeconds, loadPercent, type Sample } from '../engine/loadProgress';

export interface LoadProgress {
  /** null = 内蔵 HLS で先読みがまだ取れない（% は出さず経過秒だけ） */
  percent: number | null;
  /** この待ちが始まってからの経過秒 */
  elapsed: number;
  /** 残り秒数の目安。速さが取れないうちは null */
  eta: number | null;
}

const POLL_MS = 250;

/**
 * 動画を開いてから再生が始まるまで、および再生中にバッファが切れて待つ間の読み込み進捗を返す（出さないときは null）。
 * - hls.js（PC・Android・iOS 17.1 以降の Safari）: 読み込み中のセグメントの届いた割合（frag.stats.loaded / total）も進みに足す。
 *   セグメントは丸ごと届くまで再生に使えないので、分母は「3 秒先読み」と「そのセグメントの長さ」の大きい方。
 * - 内蔵 HLS（hls.js が動かない古い iOS）: hls.js を通らないので video.buffered だけで見る。
 *   iOS は再生を押すまで中身を読まない（preload=metadata）ため、読み込みが止まっている間（networkState が LOADING でない）
 *   に出すと 0% のまま止まって見える。なので内蔵 HLS では「再生中（paused でない）」か「読み込み中（LOADING）」のときだけ出す。
 *   hls.js が動く環境では内蔵 HLS があっても hls.js を使う（FilePlayer の shouldUseHlsJs）ので、この経路は古い iOS だけ。
 *   内蔵 HLS はセグメントの途中経過が取れないため、% は先読みが増えたときに動く（セグメント単位でジャンプする）。
 */
export function useLoadProgress(
  videoRef: RefObject<HTMLVideoElement | null>,
  hlsRef: RefObject<Hls | null>,
  enabled: boolean,
  resetKey: unknown,
): LoadProgress | null {
  const [state, setState] = useState<LoadProgress | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!enabled || !video) { setState(null); return; }

    let samples: Sample[] = [];
    let maxPercent = 0;
    let startedAt: number | null = null; // この待ちが始まった時刻（表示を出し始めた時）
    let loadingFrag: Fragment | null = null;
    const hls = hlsRef.current;
    const onLoading = (_e: unknown, d: { frag: Fragment }) => { loadingFrag = d.frag; };
    const onBuffered = () => { loadingFrag = null; };
    hls?.on(Hls.Events.FRAG_LOADING as never, onLoading as never);
    hls?.on(Hls.Events.FRAG_BUFFERED as never, onBuffered as never);

    const tick = () => {
      // readyState 3 = HAVE_FUTURE_DATA: 少なくとも次のコマまでは再生できる。それ未満が「待ち」
      const waiting = video.readyState < 3 && !video.ended && !video.error;
      const native = !hls;
      // 内蔵 HLS は、止まっていて読み込みも走っていない（networkState が LOADING でない）間は出さない（iOS の再生前）
      if (!waiting || (native && video.paused && video.networkState !== 2)) {
        if (samples.length || startedAt !== null) { samples = []; maxPercent = 0; startedAt = null; }
        setState(prev => (prev === null ? prev : null));
        return;
      }
      const now = performance.now();
      if (startedAt === null) startedAt = now;
      const ahead = aheadSec(video.buffered, video.currentTime);
      // 内蔵 HLS は先読みが取れるまで途中経過が分からない。仮の % は出さず、経過秒だけ出す
      if (native && ahead <= 0 && maxPercent === 0) {
        const elapsed = Math.floor((now - startedAt) / 1000);
        setState(prev => (prev && prev.percent === null && prev.elapsed === elapsed ? prev : { percent: null, eta: null, elapsed }));
        return;
      }
      let need = REQUIRED_SEC;
      let progress = ahead;
      if (loadingFrag) {
        const st = loadingFrag.stats;
        const frac = st && st.total > 0 ? Math.min(1, st.loaded / st.total) : 0;
        need = Math.max(REQUIRED_SEC, loadingFrag.duration || 0);
        progress += frac * (loadingFrag.duration || 0);
      }
      samples.push({ t: now, v: progress });
      if (samples.length > 40) samples.shift();
      maxPercent = Math.max(maxPercent, loadPercent(progress, need)); // 待っている間は戻さない
      const eta = etaSeconds(samples, need);
      const next: LoadProgress = { percent: maxPercent, eta: eta === null ? null : Math.round(eta * 10) / 10, elapsed: Math.floor((now - startedAt) / 1000) };
      setState(prev => (prev && prev.percent === next.percent && prev.eta === next.eta ? prev : next));
    };

    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => {
      clearInterval(timer);
      hls?.off(Hls.Events.FRAG_LOADING as never, onLoading as never);
      hls?.off(Hls.Events.FRAG_BUFFERED as never, onBuffered as never);
    };
  }, [videoRef, hlsRef, enabled, resetKey]);

  return state;
}

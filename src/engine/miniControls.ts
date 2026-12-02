/**
 * FilePlayer の「ミニ」コントロールバー用の純粋な関数（状態は FilePlayer のものを共有する。ここは判断だけ）。
 */

/** ミニの速度ボタンが回る値（タップごとに次へ） */
export const MINI_RATES = [0.25, 0.5, 0.75, 1] as const;

/** 現在の速度より大きい最初の MINI_RATES。無ければ（1 以上・MINI_RATES に無い値）先頭に戻る */
export function nextMiniRate(current: number): (typeof MINI_RATES)[number] {
  return MINI_RATES.find(r => r > current + 1e-9) ?? MINI_RATES[0];
}

export interface AbLoop { a: number | null; b: number | null; looping: boolean }

/**
 * A-B ループの 1 ボタン: 1 回目 A、2 回目 B（このときループ ON）、3 回目 解除。
 * B が A 以前の時刻なら B にはせず、その時刻を新しい A にする（区間が負・0 になるのを防ぐ）
 */
export function abLoopStep(cur: { a: number | null; b: number | null }, t: number): AbLoop {
  if (cur.a === null) return { a: t, b: null, looping: false };
  if (cur.b === null) {
    return t > cur.a ? { a: cur.a, b: t, looping: true } : { a: t, b: null, looping: false };
  }
  return { a: null, b: null, looping: false };
}

export type ControlsMode = 'mini' | 'full';
export const CONTROLS_MODE_KEY = 'motionlab.filePlayer.controlsMode';

interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** 覚えた選択。まだ無い・変な値は null（幅で決める）。localStorage が読めない（例外）ときは ミニ */
export function readControlsMode(storage: StorageLike | null): ControlsMode | null {
  try {
    const v = storage?.getItem(CONTROLS_MODE_KEY);
    return v === 'mini' || v === 'full' ? v : null;
  } catch {
    return 'mini';
  }
}

export function saveControlsMode(storage: StorageLike | null, mode: ControlsMode): void {
  try { storage?.setItem(CONTROLS_MODE_KEY, mode); } catch { /* 覚えられなくても動く */ }
}

/** 最初の表示: 覚えた選択 → なければ PC 幅はフル、携帯幅はミニ */
export function initialControlsMode(stored: ControlsMode | null, wide: boolean): ControlsMode {
  return stored ?? (wide ? 'full' : 'mini');
}

/** 「1:05 / 3:20」用ではなく、短い時刻 m:ss（ミニのシークバーの両脇） */
export function shortTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

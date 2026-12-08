import { useCallback, useEffect, useRef, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';

/** 押し続けて連続に入るまでの時間（ms） */
export const STEP_HOLD_MS = 350;
/** 連続のとき、次の 1 コマを出すまでの最短間隔（ms）。seeked が取れない相手のときの間隔でもある */
export const STEP_REPEAT_MS = 80;

export interface StepRepeatOptions {
  /** 連続に入るまでの押し続け時間（ms） */
  holdMs?: number;
  /** 連続の間隔（ms）。settle が無いときは固定の間隔。YouTube のように seekTo が遅い相手は大きめに */
  intervalMs?: number;
  /**
   * 1 コマ動かしたあと、シークが終わったら cb を呼ぶ（HTML video は seeked を待つ）。戻り値で取り消せる。
   * 無いときは intervalMs の setTimeout で代用する（シークを積み上げないための間隔）。
   */
  settle?: (cb: () => void) => () => void;
  /** ボタンの touch-action。既定は manipulation（ダブルタップ拡大を避ける）。オーバーレイは none */
  touchAction?: 'manipulation' | 'none';
}

/** 長押しで文字選択・長押しメニュー・タップのハイライトが出ないようにする、全ボタン共通のスタイル */
export function stepButtonStyle(touchAction: 'manipulation' | 'none' = 'manipulation'): CSSProperties {
  return {
    touchAction,
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTouchCallout: 'none',
    WebkitTapHighlightColor: 'transparent',
  };
}

export interface StepButtonProps {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  style: CSSProperties;
}

/**
 * コマ送り／コマ戻しボタンの押し方をそろえる。`bind(dir)` の戻り値をボタンに展開して使う。
 * - 押した瞬間に 1 コマ動かす。350ms 押し続けたら連続に入る（少し長めのタップで 2 コマ進まない）。
 * - 連続は、前のシークが終わってから次の 1 コマを出す（シークを積み上げない）。
 * - pointerdown で setPointerCapture し、指が少しずれても長押しが切れない。pointerup / pointercancel で止める。
 * - 長押しの文字選択・メニューを出さない（contextmenu を止め、user-select / touch-callout を切る）。
 * - アンマウントでタイマーを止める。
 */
export function useStepRepeat(step: (dir: 1 | -1) => void, opts: StepRepeatOptions = {}) {
  const { holdMs = STEP_HOLD_MS, intervalMs = STEP_REPEAT_MS, touchAction = 'manipulation' } = opts;
  // 最新の関数・設定を ref に置く（ハンドラの identity を変えず、押している最中に props が変わっても追従する）
  const stepRef = useRef(step);
  const settleRef = useRef(opts.settle);
  const intervalRef = useRef(intervalMs);
  useEffect(() => { stepRef.current = step; settleRef.current = opts.settle; intervalRef.current = intervalMs; });

  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelNext = useRef<(() => void) | null>(null);
  const runId = useRef(0);

  const stop = useCallback(() => {
    runId.current++;
    if (holdTimer.current !== null) { clearTimeout(holdTimer.current); holdTimer.current = null; }
    if (cancelNext.current) { cancelNext.current(); cancelNext.current = null; }
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback((dir: 1 | -1) => {
    stop();
    const id = runId.current;
    stepRef.current(dir);
    const loop = () => {
      if (id !== runId.current) return;
      stepRef.current(dir);
      const settle = settleRef.current;
      if (settle) {
        cancelNext.current = settle(() => { cancelNext.current = null; loop(); });
      } else {
        const t = setTimeout(() => { cancelNext.current = null; loop(); }, intervalRef.current);
        cancelNext.current = () => clearTimeout(t);
      }
    };
    holdTimer.current = setTimeout(() => { holdTimer.current = null; loop(); }, holdMs);
  }, [stop, holdMs]);

  const bind = useCallback((dir: 1 | -1): StepButtonProps => ({
    onPointerDown: e => {
      // 主ボタン（マウスの左・指・ペン）だけ。右クリックなどでは動かさない
      if (e.button !== undefined && e.button > 0) return;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* 取れなくても動く */ }
      start(dir);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onContextMenu: e => e.preventDefault(),
    style: stepButtonStyle(touchAction),
  }), [start, stop, touchAction]);

  return { bind, stop };
}

import { useCallback, useRef, type MouseEvent, type PointerEvent, type TouchEvent } from 'react';

/**
 * iOS WebKit の「content change observer」対策。タップ直後に画面の見える状態が変わり続ける（めくりのパラパラ再生など）と、
 * WebKit は最初のタップを hover 扱いにして click を出さないことがある。そこで、指（touch / pen）のタップは
 * pointerup の時点で処理を実行し、その直後に来る click は無視する（二重に動かさない）。
 * マウスとキーボード（click.detail === 0 を含む）は今までどおり click で動く。
 *
 * 使い方: const tap = useTapActivate();  <button {...tap(() => go(1))}>
 * 状態は 1 つの指の分だけ共有する（同時に 2 本で別のボタンを押すことは考えない）。
 */

/** タップとみなす指の移動量の上限（px） */
export const TAP_SLOP_PX = 10;
/** pointerup で処理した後、これだけの間に同じ要素へ来る click は、その続きとして捨てる（ms） */
export const TAP_CLICK_SUPPRESS_MS = 800;

type Down = { id: number; el: EventTarget; x: number; y: number };
type Done = { el: EventTarget; at: number };

export type TapProps = {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: PointerEvent<HTMLElement>) => void;
  onTouchEnd: (e: TouchEvent<HTMLElement>) => void;
  onClick: (e: MouseEvent<HTMLElement>) => void;
};

const isFinger = (e: PointerEvent<HTMLElement>) => e.pointerType === 'touch' || e.pointerType === 'pen';
const isDisabled = (el: HTMLElement) => (el as HTMLButtonElement).disabled === true;

export function useTapActivate(): (fn: () => void) => TapProps {
  const down = useRef<Down | null>(null);
  const done = useRef<Done | null>(null);
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  return useCallback((fn: () => void): TapProps => ({
    onPointerDown: e => {
      if (!isFinger(e)) return;
      down.current = { id: e.pointerId, el: e.currentTarget, x: e.clientX, y: e.clientY };
    },
    onPointerUp: e => {
      const d = down.current;
      down.current = null;
      if (!isFinger(e) || !d || d.id !== e.pointerId || d.el !== e.currentTarget) return;
      if (isDisabled(e.currentTarget)) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP_PX) return;
      done.current = { el: e.currentTarget, at: now() };
      fn();
    },
    onPointerCancel: () => { down.current = null; },
    // pointerup で処理済みなら、後に続く click（と、処理で画面が替わった後の下の要素への click）を出させない
    onTouchEnd: e => {
      const c = done.current;
      if (c && c.el === e.currentTarget && now() - c.at < TAP_CLICK_SUPPRESS_MS && e.cancelable) e.preventDefault();
    },
    onClick: e => {
      if (e.detail !== 0) {
        const c = done.current;
        if (c && c.el === e.currentTarget && now() - c.at < TAP_CLICK_SUPPRESS_MS) {
          done.current = null;   // pointerup で処理済みの click。捨てる
          return;
        }
      }
      done.current = null;
      fn();
    },
  }), []);
}

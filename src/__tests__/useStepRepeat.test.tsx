import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useStepRepeat, type StepRepeatOptions } from '../hooks/useStepRepeat';
import { nextStepTarget, nextStepTargetByTime } from '../engine/stepSeek';

function Btn({ step, opts }: { step: (d: 1 | -1) => void; opts?: StepRepeatOptions }) {
  const { bind } = useStepRepeat(step, opts);
  return <button data-testid="b" {...bind(1)}>›</button>;
}

const down = () => fireEvent.pointerDown(screen.getByTestId('b'), { pointerId: 1 });
const up = () => fireEvent.pointerUp(screen.getByTestId('b'), { pointerId: 1 });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useStepRepeat', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('タップ 1 回で 1 コマ（少し長めのタップでも 2 コマにならない）', async () => {
    const step = vi.fn();
    render(<Btn step={step} />);
    down();
    expect(step).toHaveBeenCalledTimes(1);
    await wait(300);
    up();
    await wait(1000);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('連打は押した回数ぶん効く', async () => {
    const step = vi.fn();
    render(<Btn step={step} />);
    for (let i = 0; i < 5; i++) { down(); await wait(60); up(); await wait(30); }
    expect(step).toHaveBeenCalledTimes(5);
  });

  it('350ms 押し続けると連続になり、離すと止まる', async () => {
    const step = vi.fn();
    render(<Btn step={step} />);
    down();
    await wait(340);
    expect(step).toHaveBeenCalledTimes(1);
    await wait(20);                       // 350ms を超えた → 連続に入る
    expect(step.mock.calls.length).toBe(2);
    await wait(240);                      // 80ms 間隔で 3 回
    expect(step.mock.calls.length).toBe(5);
    up();
    const n = step.mock.calls.length;
    await wait(1000);
    expect(step.mock.calls.length).toBe(n);
  });

  it('連続は settle（シーク完了）を待って次を出す。積み上げない', async () => {
    const step = vi.fn();
    let release: (() => void) | null = null;
    const settle = vi.fn((cb: () => void) => { release = cb; return () => { release = null; }; });
    render(<Btn step={step} opts={{ settle }} />);
    down();
    await wait(350);
    expect(step).toHaveBeenCalledTimes(2);        // 押した瞬間 + 連続の 1 コマ目
    await wait(2000);
    expect(step).toHaveBeenCalledTimes(2);        // seeked が来ない間は増えない
    act(() => { release?.(); });
    expect(step).toHaveBeenCalledTimes(3);
    up();
    expect(release).toBeNull();                   // 離したら待ちを取り消す
  });

  it('pointercancel でも止まり、指が外へ出ても（pointerleave）止まらない', async () => {
    const step = vi.fn();
    render(<Btn step={step} />);
    down();
    fireEvent.pointerLeave(screen.getByTestId('b'));
    await wait(400);
    expect(step.mock.calls.length).toBe(2);
    fireEvent.pointerCancel(screen.getByTestId('b'));
    await wait(1000);
    expect(step.mock.calls.length).toBe(2);
  });

  it('contextmenu を止める。アンマウントでタイマーも止まる', async () => {
    const step = vi.fn();
    const { unmount } = render(<Btn step={step} />);
    const ok = fireEvent.contextMenu(screen.getByTestId('b'));
    expect(ok).toBe(false);                       // preventDefault された
    expect(screen.getByTestId('b').style.getPropertyValue('-webkit-touch-callout') || screen.getByTestId('b').style.userSelect).toBeTruthy();
    down();
    unmount();
    await wait(2000);
    expect(step).toHaveBeenCalledTimes(1);
  });
});

describe('nextStepTarget: 連打で押した回数ぶん進む', () => {
  const size = 1 / 30;
  it('シーク中の連打 3 回は、古い currentTime ではなく目標位置に足して 3 コマ進む', () => {
    // currentTime は 10 のまま（Safari でシークが終わっていない）
    let target: number | null = null;
    for (let i = 0; i < 3; i++) {
      target = nextStepTarget({ seeking: i > 0, target, current: 10, dir: 1, size, duration: 60 });
    }
    expect(target).toBeCloseTo(10 + 3 * size, 6);
  });
  it('シークしていなければ今の位置から。0〜duration に収める', () => {
    expect(nextStepTarget({ seeking: false, target: 99, current: 5, dir: -1, size, duration: 60 })).toBeCloseTo(5 - size, 6);
    expect(nextStepTarget({ seeking: true, target: 0.01, current: 5, dir: -1, size, duration: 60 })).toBe(0);
    expect(nextStepTarget({ seeking: true, target: 59.99, current: 5, dir: 1, size, duration: 60 })).toBe(60);
    expect(nextStepTarget({ seeking: false, target: null, current: 5, dir: 1, size, duration: NaN })).toBeCloseTo(5 + size, 6);
  });
  it('YouTube（seeking なし）: 直近 300ms 以内の目標に足し、離れたら今の位置から', () => {
    const a = nextStepTargetByTime({ now: 1000, last: null, current: 10, dir: 1, size, duration: 60 });
    const b = nextStepTargetByTime({ now: 1100, last: { t: a, at: 1000 }, current: 10, dir: 1, size, duration: 60 });
    expect(b).toBeCloseTo(10 + 2 * size, 6);
    const c = nextStepTargetByTime({ now: 2000, last: { t: b, at: 1100 }, current: 12, dir: 1, size, duration: 60 });
    expect(c).toBeCloseTo(12 + size, 6);
  });
});

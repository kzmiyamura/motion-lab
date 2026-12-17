import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelLocalDelete, flushLocalDeletes, idsToDeleteNow, isLocalDeleteScheduled,
  loadDeferredDeletes, scheduleLocalDelete,
} from '../engine/deferredLocalDelete';

beforeEach(() => localStorage.clear());

describe('削除予約の保存・読み出し', () => {
  it('予約すると読み出せる。同じ id は 1 件', () => {
    scheduleLocalDelete(3);
    scheduleLocalDelete(3);
    scheduleLocalDelete(5);
    expect(loadDeferredDeletes()).toEqual([3, 5]);
    expect(isLocalDeleteScheduled(3)).toBe(true);
  });

  it('取り消せる', () => {
    scheduleLocalDelete(3);
    cancelLocalDelete(3);
    expect(loadDeferredDeletes()).toEqual([]);
    expect(isLocalDeleteScheduled(3)).toBe(false);
  });

  it('壊れた保存値は空として扱う', () => {
    localStorage.setItem('motionlab-deferred-local-delete', '{oops');
    expect(loadDeferredDeletes()).toEqual([]);
    localStorage.setItem('motionlab-deferred-local-delete', '["a",2,null]');
    expect(loadDeferredDeletes()).toEqual([2]);
  });
});

describe('実行の判断', () => {
  it('再生中の id は今回の対象から外す', () => {
    expect(idsToDeleteNow([1, 2, 3], 2)).toEqual([1, 3]);
    expect(idsToDeleteNow([1, 2], null)).toEqual([1, 2]);
  });

  it('再生中のコピーは消さず、予約に残る', async () => {
    scheduleLocalDelete(1);
    scheduleLocalDelete(2);
    const del = vi.fn().mockResolvedValue(undefined);
    const done = await flushLocalDeletes(del, 2);
    expect(done).toEqual([1]);
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith(1);
    expect(loadDeferredDeletes()).toEqual([2]);
  });

  it('動画を閉じた後（再生中なし）は全部消して、予約は空になる', async () => {
    scheduleLocalDelete(1);
    scheduleLocalDelete(2);
    const del = vi.fn().mockResolvedValue(undefined);
    await flushLocalDeletes(del, null);
    expect(del).toHaveBeenCalledTimes(2);
    expect(loadDeferredDeletes()).toEqual([]);
  });

  it('削除に失敗した id は予約に残る（次回また試す）', async () => {
    scheduleLocalDelete(1);
    scheduleLocalDelete(2);
    const del = vi.fn().mockImplementation(async (id: number) => { if (id === 1) throw new Error('x'); });
    const done = await flushLocalDeletes(del, null);
    expect(done).toEqual([2]);
    expect(loadDeferredDeletes()).toEqual([1]);
  });

  it('予約が無ければ何もしない', async () => {
    const del = vi.fn();
    expect(await flushLocalDeletes(del, null)).toEqual([]);
    expect(del).not.toHaveBeenCalled();
  });
});

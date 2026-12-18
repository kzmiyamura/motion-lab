import { describe, expect, it, vi } from 'vitest';
import { HEAL_FLAG, healIfUnstyled, stylesApplied, type HealDeps } from '../engine/styleGuard';

function deps(applied: boolean, flag: string | null = null): HealDeps & { store: Map<string, string> } {
  const store = new Map<string, string>();
  if (flag) store.set(HEAL_FLAG, flag);
  return {
    store,
    applied: () => applied,
    session: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, v); },
      removeItem: k => { store.delete(k); },
    },
    unregisterAll: vi.fn().mockResolvedValue(undefined),
    clearCaches: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn(),
  };
}

describe('スタイル当たり判定', () => {
  it(':root の --color-bg が空なら当たっていない', () => {
    const el = document.createElement('div');
    expect(stylesApplied(el, (() => ({ getPropertyValue: () => '' })) as unknown as typeof getComputedStyle)).toBe(false);
    expect(stylesApplied(el, (() => ({ getPropertyValue: () => ' #080814' })) as unknown as typeof getComputedStyle)).toBe(true);
  });
});

describe('自己修復', () => {
  it('当たっていれば何もしない（フラグも消す）', async () => {
    const d = deps(true, '1');
    expect(await healIfUnstyled(d)).toBe(false);
    expect(d.reload).not.toHaveBeenCalled();
    expect(d.store.has(HEAL_FLAG)).toBe(false);
  });

  it('当たっていなければ SW 解除・キャッシュ全削除・1 回だけ再読み込み', async () => {
    const d = deps(false);
    expect(await healIfUnstyled(d)).toBe(true);
    expect(d.unregisterAll).toHaveBeenCalledTimes(1);
    expect(d.clearCaches).toHaveBeenCalledTimes(1);
    expect(d.reload).toHaveBeenCalledTimes(1);
    expect(d.store.get(HEAL_FLAG)).toBe('1');
  });

  it('すでに 1 回やっていたら、また当たっていなくてもやらない（無限ループ防止）', async () => {
    const d = deps(false, '1');
    expect(await healIfUnstyled(d)).toBe(false);
    expect(d.reload).not.toHaveBeenCalled();
    expect(d.clearCaches).not.toHaveBeenCalled();
  });

  it('SW 解除やキャッシュ削除が失敗しても、再読み込みまで進む', async () => {
    const d = deps(false);
    d.unregisterAll = vi.fn().mockRejectedValue(new Error('x'));
    d.clearCaches = vi.fn().mockRejectedValue(new Error('y'));
    expect(await healIfUnstyled(d)).toBe(true);
    expect(d.reload).toHaveBeenCalledTimes(1);
  });

  it('sessionStorage が使えないときは、ループが怖いので何もしない', async () => {
    const d = deps(false);
    d.session = { getItem: () => { throw new Error('x'); }, setItem: vi.fn(), removeItem: vi.fn() };
    expect(await healIfUnstyled(d)).toBe(false);
    expect(d.reload).not.toHaveBeenCalled();
  });
});

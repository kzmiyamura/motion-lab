/**
 * スタイルが当たっていない（CSS の URL に HTML が入って汚染された等）ときの自己修復。
 *
 * 判定: :root の CSS 変数 --color-bg が空なら、index.css が当たっていない。
 * 修復: Service Worker を解除し、Cache Storage を全削除して 1 回だけ再読み込みする。
 * localStorage / IndexedDB は触らない（練習データ・動画コピーを守る）。
 * 無限ループ防止: sessionStorage のフラグで、1 セッションにつき 1 回まで。
 */
export const HEAL_FLAG = 'motionlab-style-heal-done';

export function stylesApplied(root: Element = document.documentElement, getStyle: typeof getComputedStyle = getComputedStyle): boolean {
  return getStyle(root).getPropertyValue('--color-bg').trim() !== '';
}

export interface HealDeps {
  applied: () => boolean;
  session: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  unregisterAll: () => Promise<void>;
  clearCaches: () => Promise<void>;
  reload: () => void;
}

/** 修復したら true。スタイルが当たっている・すでに 1 回やった場合は false。 */
export async function healIfUnstyled(d: HealDeps): Promise<boolean> {
  if (d.applied()) { try { d.session.removeItem(HEAL_FLAG); } catch { /* 無視 */ } return false; }
  try {
    if (d.session.getItem(HEAL_FLAG)) return false;   // 1 回やっても直らない: ループしない
    d.session.setItem(HEAL_FLAG, '1');
  } catch { return false; }                            // フラグを持てないなら、ループが怖いのでやらない
  try { await d.unregisterAll(); } catch { /* 続行 */ }
  try { await d.clearCaches(); } catch { /* 続行 */ }
  d.reload();
  return true;
}

export function browserHealDeps(): HealDeps {
  return {
    applied: () => stylesApplied(),
    session: sessionStorage,
    unregisterAll: async () => {
      const regs = await navigator.serviceWorker?.getRegistrations?.() ?? [];
      await Promise.all(regs.map(r => r.unregister()));
    },
    clearCaches: async () => {
      if (typeof caches === 'undefined') return;
      await Promise.all((await caches.keys()).map(k => caches.delete(k)));
    },
    reload: () => window.location.reload(),
  };
}

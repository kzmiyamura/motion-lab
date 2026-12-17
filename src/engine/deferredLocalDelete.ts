/**
 * アプリ内（IndexedDB）の動画コピーの「削除予約」。
 *
 * 再生中の動画は IndexedDB の Blob から作った blob URL なので、その場で deleteFile すると
 * iOS Safari では再生中の URL が無効になり、動画が真っ黒になる。
 * そのため「消す」は予約だけして、実際の削除は動画を閉じたとき（別の動画を開く・画面を離れる）か
 * 次回起動時に行う。予約は localStorage に id の配列で持ち、取り消せる。
 */
const KEY = 'motionlab-deferred-local-delete';

export function loadDeferredDeletes(): number[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const a = JSON.parse(raw) as unknown;
    if (!Array.isArray(a)) return [];
    return [...new Set(a.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)))];
  } catch {
    return [];
  }
}

function save(ids: number[]): void {
  try {
    if (ids.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(ids));
  } catch { /* 保存できなくても再生は続ける */ }
}

/** 予約する（同じ id は 1 件）。 */
export function scheduleLocalDelete(id: number): void {
  const ids = loadDeferredDeletes();
  if (!ids.includes(id)) save([...ids, id]);
}

/** 予約を取り消す。 */
export function cancelLocalDelete(id: number): void {
  save(loadDeferredDeletes().filter(x => x !== id));
}

export function isLocalDeleteScheduled(id: number): boolean {
  return loadDeferredDeletes().includes(id);
}

/** 今回実行してよい id（再生中のものは除く）。 */
export function idsToDeleteNow(pending: number[], playingId: number | null): number[] {
  return pending.filter(id => id !== playingId);
}

/**
 * 予約を実行する。`playingId` は今まさに再生しているコピー（残す）。
 * 削除に失敗した id は予約に残す（次回また試す）。実際に消した id を返す。
 */
export async function flushLocalDeletes(
  del: (id: number) => Promise<void>,
  playingId: number | null = null,
): Promise<number[]> {
  const targets = idsToDeleteNow(loadDeferredDeletes(), playingId);
  const done: number[] = [];
  for (const id of targets) {
    try { await del(id); done.push(id); } catch { /* 残して次回 */ }
  }
  if (done.length > 0) save(loadDeferredDeletes().filter(x => !done.includes(x)));
  return done;
}

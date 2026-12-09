/**
 * 未完了のアップロードの記録（再読み込み・アプリを開き直したあとに「続きを送る」ボタンで再開するため）。
 * ファイル本体は端末内の IndexedDB（localFileStore）にあるので、ここには id と uploadId だけを持つ。
 * 勝手に送り始めない: 記録を見て、ボタンを出すだけ。
 */
const KEY = 'motionlab-home-pending-upload';
/** サーバーが未完了セッションを掃除する期限と同じ */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PendingUpload {
  /** localFileStore（IndexedDB）上のファイル id */
  storedId: number;
  uploadId: string;
  name: string;
  size: number;
  /** 記録した時刻（ms） */
  at: number;
}

export function loadPendingUpload(now = Date.now()): PendingUpload | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingUpload>;
    if (typeof p.storedId !== 'number' || typeof p.uploadId !== 'string' || typeof p.name !== 'string'
      || typeof p.size !== 'number' || typeof p.at !== 'number') return null;
    if (now - p.at > MAX_AGE_MS) { localStorage.removeItem(KEY); return null; }
    return p as PendingUpload;
  } catch {
    return null;
  }
}

export function savePendingUpload(p: Omit<PendingUpload, 'at'>, now = Date.now()): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...p, at: now })); } catch { /* 保存できなくても送信は続ける */ }
}

export function clearPendingUpload(): void {
  try { localStorage.removeItem(KEY); } catch { /* 無視 */ }
}

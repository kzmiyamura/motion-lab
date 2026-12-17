/**
 * 写真アプリの元動画を、iOS のショートカット経由で消すためのボタンまわり（純関数）。
 * アプリ（Web）からは写真を消せないので、ユーザーが作ったショートカットを x-callback-url で呼ぶ。
 * 対象は「いちばん新しい動画」。確認はショートカット側（iPhone）が出す。
 */
export const PHOTO_DELETE_SHORTCUT = 'MotionLab 元動画を消す';
/** 保存完了からこれより経っていたら、対象がずれていないかの注意を強調する */
export const PHOTO_STALE_MS = 10 * 60 * 1000;
const SETUP_DONE_KEY = 'motionlab-photo-shortcut-setup-done';

export function isIosUserAgent(ua: string, maxTouchPoints = 0): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

/** ボタンを出す条件: iOS で、ThinkCentre 保存が完了しているとき */
export function shouldShowPhotoDelete(o: { isIos: boolean; uploadDone: boolean }): boolean {
  return o.isIos && o.uploadDone;
}

/** run-shortcut の URL。成功・キャンセルとも今のアプリに戻す */
export function buildShortcutUrl(appUrl: string, name = PHOTO_DELETE_SHORTCUT): string {
  const back = encodeURIComponent(appUrl);
  return `shortcuts://x-callback-url/run-shortcut?name=${encodeURIComponent(name)}&x-success=${back}&x-cancel=${back}`;
}

export function isPhotoTargetStale(savedAt: number | null, now: number): boolean {
  return savedAt != null && now - savedAt > PHOTO_STALE_MS;
}

export const PHOTO_SETUP_STEPS: readonly string[] = [
  `ショートカット App → 右上「＋」→ 名前を「${PHOTO_DELETE_SHORTCUT}」にする`,
  'アクション「写真を検索」を追加 → フィルタ「メディアの種類 が ビデオ」、並べ替え「作成日」「新しい順」、制限を ON にして 1 件',
  'アクション「写真を削除」を追加（入力は前の「写真」）',
  '完了。初回実行時の写真へのアクセス許可は「許可」',
];

export const PHOTO_NOTE = 'いちばん新しい動画が対象です。消す前に iPhone がサムネイル付きで確認するので、送った動画か見てから削除してください。削除した動画は写真アプリの「最近削除した項目」に 30 日残ります。';
export const PHOTO_STALE_NOTE = '保存から時間が経っています。そのあとに別の動画を撮っていると、そちらが対象になります。サムネイルをよく見て、送った動画か確かめてください。';

export function loadPhotoSetupDone(): boolean {
  try { return localStorage.getItem(SETUP_DONE_KEY) === '1'; } catch { return false; }
}
export function savePhotoSetupDone(done: boolean): void {
  try { if (done) localStorage.setItem(SETUP_DONE_KEY, '1'); else localStorage.removeItem(SETUP_DONE_KEY); } catch { /* 無視 */ }
}

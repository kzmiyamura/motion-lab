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

/** 戻り先 URL に付ける、ショートカットの結果を伝えるクエリ名 */
export const PHOTO_RESULT_PARAM = 'photoShortcut';
export type PhotoShortcutResult = 'error' | 'cancel';

/** URL からショートカットの結果クエリを取り除く（無ければそのまま） */
export function stripPhotoResult(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete(PHOTO_RESULT_PARAM);
    return u.toString();
  } catch { return url; }
}

/** URL（または `?photoShortcut=…` の search）から結果を読む */
export function readPhotoResult(urlOrSearch: string): PhotoShortcutResult | null {
  const q = urlOrSearch.includes('?') ? urlOrSearch.slice(urlOrSearch.indexOf('?')) : urlOrSearch;
  const v = new URLSearchParams(q.split('#')[0]).get(PHOTO_RESULT_PARAM);
  return v === 'error' || v === 'cancel' ? v : null;
}

function withResult(appUrl: string, result: PhotoShortcutResult): string {
  try {
    const u = new URL(stripPhotoResult(appUrl));
    u.searchParams.set(PHOTO_RESULT_PARAM, result);
    return u.toString();
  } catch { return appUrl; }
}

/**
 * run-shortcut の URL。成功は今のアプリ、キャンセルは ?photoShortcut=cancel、
 * 失敗（ショートカットが見つからない等）は ?photoShortcut=error を付けて戻す。
 */
export function buildShortcutUrl(appUrl: string, name = PHOTO_DELETE_SHORTCUT): string {
  const enc = encodeURIComponent;
  const ok = enc(stripPhotoResult(appUrl));
  return `shortcuts://x-callback-url/run-shortcut?name=${enc(name)}`
    + `&x-success=${ok}&x-cancel=${enc(withResult(appUrl, 'cancel'))}&x-error=${enc(withResult(appUrl, 'error'))}`;
}

export const PHOTO_ERROR_MESSAGE = 'ショートカットが見つかりませんでした。名前が一字一句同じか確認してください。';

/** 名前をコピーする。成功したかを返す（clipboard が無い・拒否されたら false） */
export async function copyShortcutName(
  clip: Pick<Clipboard, 'writeText'> | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined,
): Promise<boolean> {
  try {
    if (!clip) return false;
    await clip.writeText(PHOTO_DELETE_SHORTCUT);
    return true;
  } catch { return false; }
}

export function isPhotoTargetStale(savedAt: number | null, now: number): boolean {
  return savedAt != null && now - savedAt > PHOTO_STALE_MS;
}

export const PHOTO_SETUP_STEPS: readonly string[] = [
  `ショートカット App → 下の「ショートカット」タブ →「すべてのショートカット」→ 右上の「＋」→ 名前を「${PHOTO_DELETE_SHORTCUT}」にする（「MotionLab」と「元動画を消す」の間は半角スペース。下の「名前をコピー」で貼り付けると確実です）`,
  'アクション「最新のビデオを取得」を追加（件数は 1 のまま）',
  'アクション「写真を削除」を追加（入力は前の「写真」）（似た名前の『写真アルバムから削除』『ファイルを削除』は別物で、動画は消えません）',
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

/** ショートカットが見つからず戻ってきたとき（?photoShortcut=error）は Files タブから始める。それ以外は fallback */
export function initialTabForPhotoResult<T extends string>(search: string, fallback: T): T | 'files' {
  return readPhotoResult(search) === 'error' ? 'files' : fallback;
}

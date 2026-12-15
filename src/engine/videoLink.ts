/**
 * Home の動画の「みんなの練習」⭐（DB・全員共有）・「自分の練習」☆（この端末だけ）と、動画への直接リンク（?video=<id>）の判断部分。DOM に触るのは shareVideoLink だけ。
 */

/** 共有するリンクの土台（本番 URL。LAN や localhost から押しても相手が開ける URL にする） */
export const SHARE_BASE_URL = 'https://motion-lab-apa.pages.dev';

export function videoShareUrl(id: string, base: string = SHARE_BASE_URL): string {
  return `${base}/?video=${encodeURIComponent(id)}`;
}

/** location.search から ?video の値。無い・空は null */
export function parseVideoParam(search: string): string | null {
  const v = new URLSearchParams(search).get('video')?.trim();
  return v ? v : null;
}

/** URL（パス＋検索＋ハッシュ）から video パラメータだけを消した文字列。他のパラメータ（bpm など）は残す */
export function withoutVideoParam(pathname: string, search: string, hash: string): string {
  const p = new URLSearchParams(search);
  p.delete('video');
  const q = p.toString();
  return `${pathname}${q ? `?${q}` : ''}${hash}`;
}

/** pinnedAt が付いた動画を、付けた順（古い順）に並べる。付いていないものは含めない */
export function pinnedInOrder<T extends { pinnedAt?: string | null }>(videos: T[]): T[] {
  return videos
    .filter((v): v is T & { pinnedAt: string } => !!v.pinnedAt)
    .sort((a, b) => a.pinnedAt.localeCompare(b.pinnedAt));
}

// ── ☆ 自分の練習（この端末だけ。サーバー・DB には送らない） ──

/** localStorage のキー。値は { [videoId]: 付けた日時(ISO) } の JSON */
export const PERSONAL_PINS_KEY = 'motionlab.personalPins';

export type PersonalPins = Record<string, string>;

/** localStorage の文字列を読む。壊れている・形が違う・日時が読めないものは捨てる（例外は出さない） */
export function parsePersonalPins(raw: string | null | undefined): PersonalPins {
  if (!raw) return {};
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return {}; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out: PersonalPins = {};
  for (const [id, at] of Object.entries(data as Record<string, unknown>)) {
    if (id && typeof at === 'string' && !Number.isNaN(new Date(at).getTime())) out[id] = at;
  }
  return out;
}

/** 付ける／外すを入れ替えた新しい pins（元は変えない）。付けた日時は now */
export function togglePersonalPin(pins: PersonalPins, id: string, now: string): PersonalPins {
  if (id in pins) {
    const { [id]: _removed, ...rest } = pins;
    return rest;
  }
  return { ...pins, [id]: now };
}

/** 一覧にある動画だけを、付けた順（古い順。同時刻は一覧の順）に返す。一覧に無い id は出さない */
export function personalPinnedInOrder<T extends { id: string }>(videos: T[], pins: PersonalPins): T[] {
  return videos
    .map((v, i) => ({ v, i }))
    .filter(({ v }) => v.id in pins)
    .sort((a, b) => pins[a.v.id].localeCompare(pins[b.v.id]) || a.i - b.i)
    .map(({ v }) => v);
}

/**
 * 一覧に無い（削除済みの）動画の id を pins から掃除する。変わらなければ同じオブジェクトを返す。
 * 一覧が空のときは掃除しない（取得に失敗しただけかもしれない）
 */
export function prunePersonalPins<T extends { id: string }>(pins: PersonalPins, videos: T[]): PersonalPins {
  if (videos.length === 0) return pins;
  const ids = new Set(videos.map(v => v.id));
  const keep = Object.entries(pins).filter(([id]) => ids.has(id));
  return keep.length === Object.keys(pins).length ? pins : Object.fromEntries(keep);
}

/** 別タブの変更（storage イベント）が自分のキーのものか。key が null は clear()（全消去）なので対象 */
export function isPersonalPinsStorageEvent(key: string | null): boolean {
  return key === null || key === PERSONAL_PINS_KEY;
}

interface PinsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadPersonalPins(storage?: PinsStorage | null): PersonalPins {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    return s ? parsePersonalPins(s.getItem(PERSONAL_PINS_KEY)) : {};
  } catch { return {}; }
}

/** 保存できなかった（プライベートモード・容量）ときは false。画面の状態は保ったままにする */
export function savePersonalPins(pins: PersonalPins, storage?: PinsStorage | null): boolean {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!s) return false;
    s.setItem(PERSONAL_PINS_KEY, JSON.stringify(pins));
    return true;
  } catch { return false; }
}

/** 「12/5 から」。日付が読めなければ空文字 */
export function pinnedSinceLabel(pinnedAt: string | null | undefined): string {
  if (!pinnedAt) return '';
  const d = new Date(pinnedAt);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()} から`;
}

export type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed';

interface ShareEnv {
  share?: (data: { title?: string; url: string }) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
}

/**
 * navigator.share が使えれば共有シートへ、使えなければクリップボードへコピー。
 * 共有シートを閉じた（AbortError）ときは cancelled（コピーにはフォールバックしない）
 */
export async function shareVideoLink(url: string, title: string, env?: ShareEnv): Promise<ShareResult> {
  const e: ShareEnv = env ?? {
    share: typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? d => navigator.share(d) : undefined,
    writeText: typeof navigator !== 'undefined' && navigator.clipboard?.writeText ? t => navigator.clipboard.writeText(t) : undefined,
  };
  if (e.share) {
    try {
      await e.share({ title, url });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return 'cancelled';
      // それ以外の失敗（権限など）はコピーにフォールバック
    }
  }
  if (e.writeText) {
    try {
      await e.writeText(url);
      return 'copied';
    } catch { /* 失敗 */ }
  }
  return 'failed';
}

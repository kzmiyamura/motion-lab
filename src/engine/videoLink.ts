/**
 * Home の動画の「今日の練習」⭐ と、動画への直接リンク（?video=<id>）の判断部分。DOM に触るのは shareVideoLink だけ。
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

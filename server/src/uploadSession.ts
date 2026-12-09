/**
 * 分割アップロードのセッション（meta.json）まわりの純粋な処理。routes/uploads.ts から使う。
 * videos.ts などを import しないので、単体でテストできる。
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** 新しいアップロードの 1 チャンクの大きさ。電波が悪くても（50KB/s で 80 秒）1 チャンクが長く掛かりすぎず、切れても無駄が小さい */
export const CHUNK_SIZE = 4 * 1024 * 1024;
/** chunkSize を持たない古い meta（受信中のものを壊さない）の 1 チャンク */
export const LEGACY_CHUNK_SIZE = 50 * 1024 * 1024;
/** 未完了セッションを再開の対象にする期間（掃除の期限と同じ） */
export const RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface UploadMeta {
  filename: string;
  title: string;
  size: number;
  folderId: string | null;
  totalChunks: number;
  createdAt: number;
  /** このセッションの 1 チャンクの大きさ。古い meta には無い（= 50MB） */
  chunkSize?: number;
  /** クライアントが付けるファイルの指紋（先頭・末尾・サイズの SHA-256）。無い場合もある */
  fingerprint?: string;
}

export function chunkSizeOf(meta: Pick<UploadMeta, 'chunkSize'>): number {
  return meta.chunkSize && meta.chunkSize > 0 ? meta.chunkSize : LEGACY_CHUNK_SIZE;
}

/** index 番目のチャンクの期待バイト数（最後だけ端数） */
export function expectedChunkBytes(meta: Pick<UploadMeta, 'chunkSize' | 'size' | 'totalChunks'>, index: number): number {
  const cs = chunkSizeOf(meta);
  return index === meta.totalChunks - 1 ? meta.size - cs * index : cs;
}

/** 同じファイルの続きか。fingerprint が両方にあればそれで、どちらかに無ければ filename で見る（size は常に一致が必要） */
export function sameUpload(meta: UploadMeta, req: { filename: string; size: number; fingerprint?: string }): boolean {
  if (meta.size !== req.size) return false;
  if (meta.fingerprint && req.fingerprint) return meta.fingerprint === req.fingerprint;
  return meta.filename === req.filename;
}

/** 受信済み（書き込み完了）のチャンク数 */
export async function countParts(dir: string): Promise<number> {
  const names = await readdir(dir).catch(() => [] as string[]);
  return names.filter(n => /^\d+\.part$/.test(n)).length;
}

/**
 * 古い（chunkSize の無い = 50MB の）セッションで、まだ 1 チャンクも受信していないもの。
 * 続きが無いので再開の対象にせず、新しい 4MB のセッションに移らせる（受信済みがあるものは 50MB のまま再開する）。
 */
export async function isEmptyLegacySession(dir: string, meta: Pick<UploadMeta, 'chunkSize'>): Promise<boolean> {
  return !meta.chunkSize && (await countParts(dir)) === 0;
}

/** 24 時間以内の未完了セッションから、同じファイルのものを探す（複数あれば更新が新しい方） */
export async function findResumable(
  tmpDir: string,
  req: { filename: string; size: number; fingerprint?: string },
  now = Date.now(),
): Promise<{ uploadId: string; meta: UploadMeta } | null> {
  const names = await readdir(tmpDir).catch(() => [] as string[]);
  let best: { uploadId: string; meta: UploadMeta; mtime: number } | null = null;
  for (const name of names) {
    if (!/^[0-9a-f-]{36}$/.test(name)) continue;
    const dir = path.join(tmpDir, name);
    const st = await stat(dir).catch(() => null);
    if (!st || now - st.mtimeMs > RESUME_WINDOW_MS) continue;
    let meta: UploadMeta;
    try {
      meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')) as UploadMeta;
    } catch {
      continue;
    }
    if (!sameUpload(meta, req)) continue;
    if (await isEmptyLegacySession(dir, meta)) continue;
    if (!best || st.mtimeMs > best.mtime) best = { uploadId: name, meta, mtime: st.mtimeMs };
  }
  return best ? { uploadId: best.uploadId, meta: best.meta } : null;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  CHUNK_SIZE, LEGACY_CHUNK_SIZE, chunkSizeOf, expectedChunkBytes, findResumable, isEmptyLegacySession, sameUpload, type UploadMeta,
} from './uploadSession.js';

const MB = 1024 * 1024;
const meta = (over: Partial<UploadMeta> = {}): UploadMeta => ({
  filename: 'a.mp4', title: 'a', size: 120 * MB, folderId: null, totalChunks: 3, createdAt: 0, ...over,
});

test('新しいセッションは 4MB。chunkSize の無い古い meta は 50MB として扱う', () => {
  assert.equal(CHUNK_SIZE, 4 * MB);
  assert.equal(chunkSizeOf(meta()), LEGACY_CHUNK_SIZE);
  assert.equal(chunkSizeOf(meta({ chunkSize: CHUNK_SIZE })), 4 * MB);
});

test('expectedChunkBytes: 古い meta（50MB × 3）は今まで通り。最後だけ端数', () => {
  const old = meta({ size: 120 * MB, totalChunks: 3 });
  assert.equal(expectedChunkBytes(old, 0), 50 * MB);
  assert.equal(expectedChunkBytes(old, 1), 50 * MB);
  assert.equal(expectedChunkBytes(old, 2), 20 * MB);
  const neu = meta({ size: 10 * MB, totalChunks: 3, chunkSize: 4 * MB });
  assert.equal(expectedChunkBytes(neu, 0), 4 * MB);
  assert.equal(expectedChunkBytes(neu, 2), 2 * MB);
});

test('sameUpload: size が違えば別。fingerprint が両方にあればそれで、どちらかに無ければ filename で見る', () => {
  const req = { filename: 'a.mp4', size: 120 * MB, fingerprint: 'fp1' };
  assert.equal(sameUpload(meta({ fingerprint: 'fp1' }), req), true);
  assert.equal(sameUpload(meta({ fingerprint: 'fp1', filename: 'IMG_1.mov' }), req), true);   // 写真から選び直して名前が変わっても
  assert.equal(sameUpload(meta({ fingerprint: 'fp2' }), req), false);
  assert.equal(sameUpload(meta({ size: 121 * MB, fingerprint: 'fp1' }), req), false);
  assert.equal(sameUpload(meta(), req), true);                                                // 古い meta（fingerprint 無し）: filename + size
  assert.equal(sameUpload(meta({ filename: 'b.mp4' }), req), false);
  assert.equal(sameUpload(meta(), { filename: 'a.mp4', size: 120 * MB }), true);              // どちらにも無い
});

async function session(root: string, id: string, m: UploadMeta, ageMs = 0): Promise<void> {
  const dir = path.join(root, id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(m));
  if (ageMs) {
    const t = new Date(Date.now() - ageMs);
    await utimes(dir, t, t);
  }
}

test('findResumable: 同じ fingerprint の未完了セッションが返る。size 違い・期限切れ・別ファイルは新規扱い', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'uploads-'));
  try {
    const A = '11111111-1111-1111-1111-111111111111';
    const B = '22222222-2222-2222-2222-222222222222';
    const OLD = '33333333-3333-3333-3333-333333333333';
    await session(root, A, meta({ fingerprint: 'fpA', chunkSize: CHUNK_SIZE }));
    await session(root, B, meta({ fingerprint: 'fpB', filename: 'b.mp4', size: 10 * MB, chunkSize: CHUNK_SIZE }));
    await session(root, OLD, meta({ fingerprint: 'fpOld', filename: 'o.mp4', size: 5 * MB }), 25 * 3600 * 1000);

    const hit = await findResumable(root, { filename: 'IMG_9.mov', size: 120 * MB, fingerprint: 'fpA' });
    assert.equal(hit?.uploadId, A);
    assert.equal(chunkSizeOf(hit!.meta), CHUNK_SIZE);

    assert.equal(await findResumable(root, { filename: 'a.mp4', size: 121 * MB, fingerprint: 'fpA' }), null);   // size 違い → 新規
    assert.equal(await findResumable(root, { filename: 'a.mp4', size: 120 * MB, fingerprint: 'other' }), null);   // 別の指紋 → 新規
    assert.equal(await findResumable(root, { filename: 'o.mp4', size: 5 * MB, fingerprint: 'fpOld' }), null);     // 24 時間超 → 新規
    assert.equal(await findResumable(path.join(root, 'nothing'), { filename: 'a.mp4', size: 1 }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('findResumable: 受信済みのある古い 50MB セッション（fingerprint 無し）は filename + size で見つかり、50MB のまま返る', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'uploads-'));
  try {
    const OLD = '44444444-4444-4444-4444-444444444444';
    await session(root, OLD, meta());
    await writeFile(path.join(root, OLD, '0.part'), 'x');
    const hit = await findResumable(root, { filename: 'a.mp4', size: 120 * MB, fingerprint: 'fpNew' });
    assert.equal(hit?.uploadId, OLD);
    assert.equal(chunkSizeOf(hit!.meta), 50 * MB);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('受信 0 件の古い 50MB セッションは再開の対象にしない（新しい 4MB のセッションに移る）。GET は 404 にする判定になる', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'uploads-'));
  try {
    const EMPTY = '55555555-5555-5555-5555-555555555555';
    const HAS = '66666666-6666-6666-6666-666666666666';
    await session(root, EMPTY, meta({ filename: 'e.mp4' }));
    await session(root, HAS, meta({ filename: 'h.mp4' }));
    await writeFile(path.join(root, HAS, '0.part'), 'x');
    await writeFile(path.join(root, HAS, '1.part.abc.tmp'), 'x');           // 書き込み途中の .tmp は受信済みに数えない

    assert.equal(await findResumable(root, { filename: 'e.mp4', size: 120 * MB }), null);
    assert.equal(await findResumable(root, { filename: 'e.mp4', size: 120 * MB, fingerprint: 'fp' }), null);
    assert.equal((await findResumable(root, { filename: 'h.mp4', size: 120 * MB }))?.uploadId, HAS);

    // GET /api/uploads/:id が 404 を返す条件
    assert.equal(await isEmptyLegacySession(path.join(root, EMPTY), meta()), true);
    assert.equal(await isEmptyLegacySession(path.join(root, HAS), meta()), false);
    // 新しいセッション（chunkSize あり）は 0 件でも対象（同じファイルの再開に使う）
    assert.equal(await isEmptyLegacySession(path.join(root, EMPTY), meta({ chunkSize: CHUNK_SIZE })), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

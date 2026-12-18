import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PHOTO_DELETE_SHORTCUT, PHOTO_SETUP_STEPS, PHOTO_STALE_MS, buildShortcutUrl, copyShortcutName,
  initialTabForPhotoResult, isIosUserAgent,
  isPhotoTargetStale, loadPhotoSetupDone, readPhotoResult, savePhotoSetupDone, shouldShowPhotoDelete,
  stripPhotoResult,
} from '../engine/photoShortcut';

beforeEach(() => localStorage.clear());

describe('写真の元動画を消すショートカット', () => {
  it('URL: 名前・戻り先をエンコードし、成功もキャンセルも今のアプリへ戻す', () => {
    const u = buildShortcutUrl('https://motion-lab-apa.pages.dev/?tab=file#x');
    expect(u.startsWith('shortcuts://x-callback-url/run-shortcut?name=')).toBe(true);
    expect(u).toContain(`name=${encodeURIComponent(PHOTO_DELETE_SHORTCUT)}`);
    const back = encodeURIComponent('https://motion-lab-apa.pages.dev/?tab=file#x');
    expect(u).toContain(`&x-success=${back}&`);
    expect(u).not.toContain(' ');
  });

  it('URL: x-cancel は ?photoShortcut=cancel、x-error は ?photoShortcut=error を付けて戻す。x-success は今のまま', () => {
    const u = buildShortcutUrl('https://motion-lab-apa.pages.dev/?tab=file#x');
    const param = (k: string) => new URL(u.replace('shortcuts://', 'https://')).searchParams.get(k)!;
    expect(param('x-success')).toBe('https://motion-lab-apa.pages.dev/?tab=file#x');
    expect(param('x-cancel')).toBe('https://motion-lab-apa.pages.dev/?tab=file&photoShortcut=cancel#x');
    expect(param('x-error')).toBe('https://motion-lab-apa.pages.dev/?tab=file&photoShortcut=error#x');
  });

  it('URL: すでに結果クエリが付いた URL から作っても、付きっぱなし・二重にならない', () => {
    const u = buildShortcutUrl('https://a.example/?photoShortcut=error&x=1');
    const param = (k: string) => new URL(u.replace('shortcuts://', 'https://')).searchParams.get(k)!;
    expect(param('x-success')).toBe('https://a.example/?x=1');
    expect(param('x-error')).toBe('https://a.example/?x=1&photoShortcut=error');
  });

  it('結果クエリを読む・取り除く', () => {
    expect(readPhotoResult('?photoShortcut=error')).toBe('error');
    expect(readPhotoResult('?a=1&photoShortcut=cancel')).toBe('cancel');
    expect(readPhotoResult('?photoShortcut=zzz')).toBeNull();
    expect(readPhotoResult('')).toBeNull();
    expect(stripPhotoResult('https://a.example/p?photoShortcut=error&b=2#h')).toBe('https://a.example/p?b=2#h');
    expect(stripPhotoResult('https://a.example/p#h')).toBe('https://a.example/p#h');
  });

  it('名前の半角スペース（全角ではない）と、手順の明記', () => {
    expect(PHOTO_DELETE_SHORTCUT).toContain('MotionLab 元');
    expect(PHOTO_DELETE_SHORTCUT).not.toContain('　');
    expect(PHOTO_SETUP_STEPS[0]).toContain('半角スペース');
  });

  it('名前をコピー: clipboard に名前を書く。使えない・拒否なら false', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    expect(await copyShortcutName({ writeText })).toBe(true);
    expect(writeText).toHaveBeenCalledWith(PHOTO_DELETE_SHORTCUT);
    expect(await copyShortcutName({ writeText: vi.fn().mockRejectedValue(new Error('x')) })).toBe(false);
    expect(await copyShortcutName(undefined)).toBe(false);
  });

  it('表示条件: iOS かつ保存完了のときだけ', () => {
    expect(shouldShowPhotoDelete({ isIos: true, uploadDone: true })).toBe(true);
    expect(shouldShowPhotoDelete({ isIos: false, uploadDone: true })).toBe(false);
    expect(shouldShowPhotoDelete({ isIos: true, uploadDone: false })).toBe(false);
  });

  it('iOS 判定（iPhone / iPad、デスクトップ表記の iPad）', () => {
    expect(isIosUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(true);
    expect(isIosUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isIosUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isIosUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(false);
  });

  it('保存から 10 分を超えたら「ずれるかも」の注意を強調', () => {
    expect(isPhotoTargetStale(1000, 1000 + PHOTO_STALE_MS)).toBe(false);
    expect(isPhotoTargetStale(1000, 1001 + PHOTO_STALE_MS)).toBe(true);
    expect(isPhotoTargetStale(null, 99999999)).toBe(false);
  });

  it('設定済みの印を覚える', () => {
    expect(loadPhotoSetupDone()).toBe(false);
    savePhotoSetupDone(true);
    expect(loadPhotoSetupDone()).toBe(true);
    savePhotoSetupDone(false);
    expect(loadPhotoSetupDone()).toBe(false);
  });

  it('手順は 4 つで、ショートカット名を含む', () => {
    expect(PHOTO_SETUP_STEPS).toHaveLength(4);
    expect(PHOTO_SETUP_STEPS[0]).toContain(PHOTO_DELETE_SHORTCUT);
  });

  it('手順の文言: ショートカットタブ → すべてのショートカット → 右上＋、最新のビデオを取得 → 写真を削除', () => {
    expect(PHOTO_SETUP_STEPS[0]).toContain('下の「ショートカット」タブ →「すべてのショートカット」→ 右上の「＋」');
    expect(PHOTO_SETUP_STEPS[1]).toContain('最新のビデオを取得');
    expect(PHOTO_SETUP_STEPS[1]).toContain('件数は 1 のまま');
    expect(PHOTO_SETUP_STEPS.join('')).not.toContain('写真を検索');
    expect(PHOTO_SETUP_STEPS[2]).toContain('写真を削除');
    expect(PHOTO_SETUP_STEPS[2]).toContain('（似た名前の『写真アルバムから削除』『ファイルを削除』は別物で、動画は消えません）');
  });

  it('error で戻ったときだけ Files タブから始める', () => {
    expect(initialTabForPhotoResult('?photoShortcut=error', 'youtube')).toBe('files');
    expect(initialTabForPhotoResult('?photoShortcut=cancel', 'youtube')).toBe('youtube');
    expect(initialTabForPhotoResult('', 'youtube')).toBe('youtube');
    expect(initialTabForPhotoResult('?v=abc&photoShortcut=error', 'rhythm')).toBe('files');
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import {
  PHOTO_DELETE_SHORTCUT, PHOTO_SETUP_STEPS, PHOTO_STALE_MS, buildShortcutUrl, isIosUserAgent,
  isPhotoTargetStale, loadPhotoSetupDone, savePhotoSetupDone, shouldShowPhotoDelete,
} from '../engine/photoShortcut';

beforeEach(() => localStorage.clear());

describe('写真の元動画を消すショートカット', () => {
  it('URL: 名前・戻り先をエンコードし、成功もキャンセルも今のアプリへ戻す', () => {
    const u = buildShortcutUrl('https://motion-lab-apa.pages.dev/?tab=file#x');
    expect(u.startsWith('shortcuts://x-callback-url/run-shortcut?name=')).toBe(true);
    expect(u).toContain(`name=${encodeURIComponent(PHOTO_DELETE_SHORTCUT)}`);
    const back = encodeURIComponent('https://motion-lab-apa.pages.dev/?tab=file#x');
    expect(u).toContain(`&x-success=${back}`);
    expect(u).toContain(`&x-cancel=${back}`);
    expect(u).not.toContain(' ');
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
});

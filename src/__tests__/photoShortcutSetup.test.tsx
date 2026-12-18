import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PhotoShortcutSetup } from '../components/PhotoShortcutSetup';
import { PHOTO_DELETE_SHORTCUT, PHOTO_ERROR_MESSAGE, loadPhotoSetupDone } from '../engine/photoShortcut';

beforeEach(() => localStorage.clear());

describe('PhotoShortcutSetup', () => {
  it('error のとき、見つからなかった旨を上に出す。通常は出さない', () => {
    const { rerender } = render(<PhotoShortcutSetup error />);
    expect(screen.getByRole('alert')).toHaveTextContent(PHOTO_ERROR_MESSAGE);
    rerender(<PhotoShortcutSetup error={false} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('「名前をコピー」で名前が clipboard に入り、「コピーしました」が出る', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<PhotoShortcutSetup error={false} />);
    fireEvent.click(screen.getByRole('button', { name: '名前をコピー' }));
    expect(await screen.findByText(/コピーしました/)).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(PHOTO_DELETE_SHORTCUT);
  });

  it('clipboard が使えないときは、手で入力するよう案内する', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    render(<PhotoShortcutSetup error={false} />);
    fireEvent.click(screen.getByRole('button', { name: '名前をコピー' }));
    expect(await screen.findByText(/コピーできませんでした/)).toBeInTheDocument();
  });

  it('「作った → iPhone から消す」で設定済みを保存し、onRan を呼ぶ', () => {
    const onRan = vi.fn();
    render(<PhotoShortcutSetup error={false} onRan={onRan} />);
    // jsdom は location.href への代入でナビゲートしようとして警告を出すだけ（例外にはしない）
    try { fireEvent.click(screen.getByRole('button', { name: /作った/ })); } catch { /* 無視 */ }
    expect(loadPhotoSetupDone()).toBe(true);
    expect(onRan).toHaveBeenCalledTimes(1);
  });
});

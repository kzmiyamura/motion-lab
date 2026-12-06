import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MiniControlBar } from '../components/MiniControlBar';

const base = { currentTime: 5, duration: 60, onSeek: () => {}, playing: false, onTogglePlay: () => {}, onFull: () => {} };

describe('MiniControlBar（タブ共通）', () => {
  it('渡した機能のボタンだけ出す（無いものは出さない）', () => {
    render(<MiniControlBar {...base} />);
    expect(screen.getByLabelText('再生')).toBeTruthy();
    expect(screen.getByLabelText('フルのコントロールに切替')).toBeTruthy();
    expect(screen.queryByLabelText(/コマ送り/)).toBeNull();
    expect(screen.queryByLabelText(/速度/)).toBeNull();
    expect(screen.queryByLabelText(/A-B/)).toBeNull();
    expect(screen.queryByLabelText('ミラー反転')).toBeNull();
  });

  it('速度はタップで次の値（0.5→0.75）、A-B の表示は状態に追従、フルで onFull', () => {
    const onRate = vi.fn(); const onFull = vi.fn(); const onTap = vi.fn();
    const { rerender } = render(
      <MiniControlBar {...base} rate={0.5} onRate={onRate} onFull={onFull}
        ab={{ a: null, b: null, looping: false, onTap }} onStep={() => {}} mirror={{ on: false, onToggle: () => {} }} />,
    );
    fireEvent.click(screen.getByLabelText(/速度 0.5倍/));
    expect(onRate).toHaveBeenCalledWith(0.75);
    expect(screen.getByLabelText(/A-B ループ/).textContent).toBe('A-B');
    fireEvent.click(screen.getByLabelText(/A-B ループ/));
    expect(onTap).toHaveBeenCalled();
    rerender(<MiniControlBar {...base} ab={{ a: 3, b: null, looping: false, onTap }} onFull={onFull} />);
    expect(screen.getByLabelText(/A-B ループ/).textContent).toBe('A→?');
    rerender(<MiniControlBar {...base} ab={{ a: 3, b: 9, looping: true, onTap }} onFull={onFull} />);
    expect(screen.getByLabelText(/A-B ループ/).textContent).toBe('A→B');
    fireEvent.click(screen.getByLabelText('フルのコントロールに切替'));
    expect(onFull).toHaveBeenCalled();
  });

  it('シークで onSeek に秒数が渡る', () => {
    const onSeek = vi.fn();
    render(<MiniControlBar {...base} onSeek={onSeek} />);
    fireEvent.change(screen.getByLabelText('シーク'), { target: { value: '12.5' } });
    expect(onSeek).toHaveBeenCalledWith(12.5);
  });
});

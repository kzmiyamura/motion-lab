import { useState } from 'react';
import { initialControlsMode, readControlsMode, saveControlsMode, type ControlsMode } from '../engine/miniControls';
import { useWideScreen } from './useWideScreen';

function browserStorage(): Storage | null {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

/**
 * コントロールの「ミニ / フル」。選んだほうを localStorage に覚える（読めなければミニ）。
 * 覚えが無いときの初期値は 携帯幅（900px 未満。縦横とも）= ミニ、PC 幅 = フル。
 * 記憶は全タブ共通（FilePlayer・YouTube・Studio・3D で同じキー）。
 */
export function useControlsMode(): [ControlsMode, (m: ControlsMode) => void] {
  const wide = useWideScreen();
  const [mode, setMode] = useState<ControlsMode>(() => initialControlsMode(readControlsMode(browserStorage()), wide));
  const choose = (m: ControlsMode) => { setMode(m); saveControlsMode(browserStorage(), m); };
  return [mode, choose];
}

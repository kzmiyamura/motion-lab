import { useEffect, useRef, type ReactNode } from 'react';
import { nextMiniRate, shortTime } from '../engine/miniControls';
import styles from './MiniControlBar.module.css';

/**
 * 「ミニ」コントロールバー（FilePlayer・YouTube・Studio・3D で共通）。
 * 1 行目: 現在時刻 / シークバー / 長さ。2 行目: ⏯・⏮⏭（長押しでコマ）・速度（タップで 0.25→0.5→0.75→1）・
 * A-B ループ（1 ボタン）・↔ 反転・「フル」。携帯の横向きは 1 行にまとまる。
 * 状態・処理は呼び出し側（各タブ）のものをそのまま使う。ここは見た目と操作の受け口だけ（ロジックは複製しない）。
 * そのタブに無い機能（onStep / onRate / ab / mirror を渡さない）はボタンを出さない。
 */
export type MiniControlBarProps = {
  currentTime: number;
  duration: number;
  onSeek: (t: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  /** コマ送り（長押しで連続）。無ければ ⏮⏭ を出さない */
  onStep?: (dir: 1 | -1) => void;
  /** 速度。onRate があるとき、タップで nextMiniRate に切り替える */
  rate?: number;
  onRate?: (r: number) => void;
  /** A-B ループの 1 ボタン（状態は呼び出し側が持つ。1 回目 A・2 回目 B・3 回目 解除） */
  ab?: { a: number | null; b: number | null; looping: boolean; onTap: () => void };
  mirror?: { on: boolean; onToggle: () => void };
  /** 「フル」へ切り替え */
  onFull: () => void;
  /** シークの刻み（秒） */
  seekStep?: number;
  /** ルート要素に足すクラス（置き場所の調整用） */
  className?: string;
  /** 左のボタン群の後ろに足すもの（そのタブ固有のボタン） */
  extraLeft?: ReactNode;
};

const STEP_REPEAT_MS = 120;

export function MiniControlBar({
  currentTime, duration, onSeek, playing, onTogglePlay, onStep, rate, onRate, ab, mirror, onFull, seekStep = 0.1, className, extraLeft,
}: MiniControlBarProps) {
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => { if (timer.current) { clearInterval(timer.current); timer.current = null; } };
  const start = (dir: 1 | -1) => {
    if (!onStep) return;
    stop();
    onStep(dir);
    timer.current = setInterval(() => onStep(dir), STEP_REPEAT_MS);
  };
  useEffect(() => stop, []);

  const abLabel = !ab || ab.a === null ? 'A-B' : ab.b === null ? 'A→?' : 'A→B';
  const max = Number.isFinite(duration) && duration > 0 ? duration : 100;

  return (
    <div className={`${styles.miniBar} ${className ?? ''}`} data-testid="mini-bar">
      <div className={styles.miniSeek}>
        <span className={styles.miniTime}>{shortTime(currentTime)}</span>
        <input
          type="range" min={0} max={max} step={seekStep}
          value={Math.min(currentTime, max)} onChange={e => onSeek(Number(e.target.value))}
          className={styles.miniSeekBar} aria-label="シーク"
        />
        <span className={styles.miniTime}>{shortTime(duration)}</span>
      </div>
      <div className={styles.miniLeft}>
        <button className={`${styles.miniBtn} ${styles.miniPlay} ${playing ? styles.miniPlaying : ''}`} onClick={onTogglePlay} aria-label={playing ? '一時停止' : '再生'}>
          {playing ? '⏸' : '▶'}
        </button>
        {onStep && (
          <>
            <button className={styles.miniBtn} onPointerDown={() => start(-1)} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} aria-label="コマ戻し（長押し）">⏮</button>
            <button className={styles.miniBtn} onPointerDown={() => start(1)} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} aria-label="コマ送り（長押し）">⏭</button>
          </>
        )}
        {extraLeft}
      </div>
      <div className={styles.miniRight}>
        {onRate && rate !== undefined && (
          <button className={styles.miniBtn} onClick={() => onRate(nextMiniRate(rate))} aria-label={`速度 ${rate}倍（タップで切替）`}>
            {rate === 1 ? '1×' : `${rate}×`}
          </button>
        )}
        {ab && (
          <button
            className={`${styles.miniBtn} ${ab.a !== null ? styles.miniBtnActive : ''} ${ab.looping ? styles.miniBtnOn : ''}`}
            onClick={ab.onTap} aria-label="A-B ループ（1回目 A、2回目 B、3回目 解除）"
          >{abLabel}</button>
        )}
        {mirror && (
          <button className={`${styles.miniBtn} ${mirror.on ? styles.miniBtnActive : ''}`} onClick={mirror.onToggle} aria-label="ミラー反転">↔</button>
        )}
        <button className={`${styles.miniBtn} ${styles.miniSwitch}`} onClick={onFull} aria-label="フルのコントロールに切替">フル</button>
      </div>
    </div>
  );
}

/** フル側に置く「ミニに切替」ボタン */
export function MiniSwitchButton({ onClick }: { onClick: () => void }) {
  return <button className={styles.miniSwitchBtn} onClick={onClick} title="操作を絞ったミニ表示に切り替え">ミニに切替</button>;
}

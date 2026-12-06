import { countText, type Caption } from '../engine/caption';
import styles from './MoveCaption.module.css';

/**
 * 動画・コマ画像に重ねる解説の字。大見出し（技の頭の 1 拍）＋大きなカウント数字と小さな説明。
 * 半透明（人物が透けて見える）。タップは素通し（pointer-events: none）。
 * めくり（FlipView）と技クリップ（MoveClipPlayer）で共通。
 */
export function MoveCaption({ caption, testId = 'flip-caption' }: { caption: Caption; testId?: string }) {
  const { headline, count, label, faint } = caption;
  if (!headline && !count && !label) return null;
  return (
    <div className={styles.root} aria-live="off">
      {headline && <div className={styles.headline} data-testid={`${testId}-headline`}>{headline}</div>}
      {(count || label) && (
        <div className={styles.band} data-testid={testId}>
          {count && <span className={`${styles.count} ${faint ? styles.faint : ''}`}>{countText(count, faint)}</span>}
          {label && <span className={styles.label}>{label}</span>}
        </div>
      )}
    </div>
  );
}

/** 「Aa」文字の表示/非表示ボタン */
export function CaptionToggle({ on, onChange, className }: { on: boolean; onChange: (on: boolean) => void; className?: string }) {
  return (
    <button type="button" className={className} aria-pressed={on} title={on ? '解説の文字を隠す' : '解説の文字を出す'}
      onClick={e => { e.stopPropagation(); onChange(!on); }}>
      Aa
    </button>
  );
}

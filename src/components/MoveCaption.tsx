import { countText, spiralGeometry, type Caption, type SpiralInfo } from '../engine/caption';
import { useTapActivate } from '../hooks/useTapActivate';
import styles from './MoveCaption.module.css';

/** ターン中の渦巻き矢印（SVG）。向きは矢じりの向きで分かる（文字の説明は上の列に出す） */
function Spiral({ info, testId }: { info: SpiralInfo; testId: string }) {
  const g = spiralGeometry(info.direction);
  return (
    <div className={`${styles.spiral} ${styles[`spiral_${info.side}`]}`} data-testid={`${testId}-spiral`} data-direction={info.direction}>
      <svg viewBox="-52 -52 104 104" className={styles.spiralSvg} aria-hidden="true">
        <path d={g.d} className={styles.spiralOutline} />
        <polygon points={g.head} className={styles.spiralHeadOutline} />
        <path d={g.d} className={styles.spiralLine} />
        <polygon points={g.head} className={styles.spiralHead} />
      </svg>
    </div>
  );
}

/**
 * 動画・コマ画像に重ねる解説（リーダー向け）。主役は「リーダーが何をするか」の文。
 * 技の頭の 1 拍は技名の大見出し、ターン中は渦巻き矢印、カウントの数字は隅に小さく薄く。
 * 半透明（人物が透けて見える）。タップは素通し（pointer-events: none）。めくりと技クリップで共通。
 */
export function MoveCaption({ caption, testId = 'flip-caption' }: { caption: Caption; testId?: string }) {
  const { headline, action, count, label, faint, spiral, spiralOther } = caption;
  if (!headline && !action && !count && !label && !spiral) return null;
  return (
    <div className={styles.root} aria-live="off">
      <div className={styles.top}>
        {headline && <div className={styles.headline} data-testid={`${testId}-headline`}>{headline}</div>}
        {action && <div className={styles.action} data-testid={`${testId}-action`}>{action}</div>}
        {spiral && <div className={styles.spiralLabel} data-testid={`${testId}-spiral-label`}>{[spiral, spiralOther].filter(Boolean).map(s => s!.label).join('・')}</div>}
      </div>
      {spiral && <Spiral info={spiral} testId={testId} />}
      {spiralOther && <Spiral info={spiralOther} testId={`${testId}-other`} />}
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
  const tap = useTapActivate();
  const p = tap(() => onChange(!on));
  return (
    <button type="button" className={className} aria-pressed={on} title={on ? '解説の文字を隠す' : '解説の文字を出す'}
      {...p} onClick={e => { e.stopPropagation(); p.onClick(e); }}>
      Aa
    </button>
  );
}

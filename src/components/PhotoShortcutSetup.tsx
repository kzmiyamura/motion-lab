import { useState } from 'react';
import styles from './FilePlayer.module.css';
import {
  PHOTO_DELETE_SHORTCUT, PHOTO_ERROR_MESSAGE, PHOTO_SETUP_STEPS, buildShortcutUrl, copyShortcutName,
  savePhotoSetupDone,
} from '../engine/photoShortcut';

/** 写真の元動画を消すショートカットの作り方（手順・名前コピー・「作った → 実行」）。 */
export function PhotoShortcutSetup({ error, onRan }: { error: boolean; onRan?: () => void }) {
  const [copied, setCopied] = useState<'' | 'ok' | 'ng'>('');
  return (
    <div className={styles.confirmResult} data-testid="photo-shortcut-setup">
      {error && <p role="alert" style={{ fontWeight: 700, margin: '0 0 0.3rem' }}>⚠ {PHOTO_ERROR_MESSAGE}</p>}
      <ol style={{ margin: '0.3rem 0', paddingLeft: '1.2rem' }}>
        {PHOTO_SETUP_STEPS.map(s => <li key={s}>{s}</li>)}
      </ol>
      <div className={styles.confirmBtns}>
        <button
          type="button"
          className={styles.confirmNo}
          onClick={async () => setCopied((await copyShortcutName()) ? 'ok' : 'ng')}
        >
          名前をコピー
        </button>
        <button
          type="button"
          className={styles.confirmNo}
          onClick={() => {
            savePhotoSetupDone(true);
            onRan?.();
            window.location.href = buildShortcutUrl(window.location.href);
          }}
        >
          作った → iPhone から消す
        </button>
      </div>
      {copied === 'ok' && <p role="status" style={{ margin: '0.3rem 0 0' }}>コピーしました（{PHOTO_DELETE_SHORTCUT}）</p>}
      {copied === 'ng' && <p role="status" style={{ margin: '0.3rem 0 0' }}>コピーできませんでした。名前を手で入力してください（半角スペース）。</p>}
      <p style={{ margin: '0.3rem 0 0', fontSize: '0.7rem', opacity: 0.8 }}>
        まだ作っていない場合は上の手順で先に作ってください。
      </p>
    </div>
  );
}

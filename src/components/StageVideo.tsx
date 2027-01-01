import { useEffect, useRef, useState } from 'react';
import { useVideoSource } from '../hooks/usePractice';
import styles from './SalsaStage3D.module.css';

/** 3D の隣に出す元の動画。再生・停止・時刻は 3D 側（SalsaStage3D）が動かすので、操作ボタンは付けない */
export function StageVideo({ src, onReady }: { src: string; onReady: (v: HTMLVideoElement | null) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const failed = useVideoSource(ref, src);
  const [wide, setWide] = useState(false);
  const cb = useRef(onReady);
  cb.current = onReady;
  useEffect(() => () => cb.current(null), []);
  useEffect(() => { if (failed) cb.current(null); }, [failed]);      // 読めない動画: 3D は自分の時計で進む
  return (
    <video
      ref={ref}
      className={`${styles.video} ${wide ? styles.videoWide : ''}`}
      playsInline
      muted
      preload="auto"
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        setWide(v.videoWidth > v.videoHeight);
        cb.current(v);
      }}
    />
  );
}

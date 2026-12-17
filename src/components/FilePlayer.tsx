import { useState, useRef, useCallback, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import Hls from 'hls.js';
import { useLoadProgress } from '../hooks/useLoadProgress';
import { useStepRepeat, STEP_REPEAT_MS } from '../hooks/useStepRepeat';
import { nextStepTarget } from '../engine/stepSeek';
import { useControlsMode } from '../hooks/useControlsMode';
import { abLoopStep } from '../engine/miniControls';
import { MiniControlBar, MiniSwitchButton } from './MiniControlBar';
import { loadLabel } from '../engine/loadProgress';
import { requestDriveToken, revokeDriveToken, getStoredToken } from '../engine/googleAuth';
import { listMediaFiles, fetchFileBlob, findOrCreateFolder, uploadFileResumable, createPublicPermission, type DriveFile, type UploadStats } from '../engine/googleDrive';
import { uploadVideoToHomeServer, type HomeUploadStats } from '../engine/homeServer';
import { clearPendingUpload, loadPendingUpload, savePendingUpload, type PendingUpload } from '../engine/pendingUpload';
import { saveFile, listFiles, deleteFile, type StoredFile } from '../engine/localFileStore';
import { cancelLocalDelete, flushLocalDeletes, scheduleLocalDelete } from '../engine/deferredLocalDelete';
import {
  PHOTO_NOTE, PHOTO_SETUP_STEPS, PHOTO_STALE_NOTE, buildShortcutUrl, isIosUserAgent, isPhotoTargetStale,
  loadPhotoSetupDone, savePhotoSetupDone, shouldShowPhotoDelete,
} from '../engine/photoShortcut';

const IS_IOS_DEVICE = typeof navigator !== 'undefined' && isIosUserAgent(navigator.userAgent, navigator.maxTouchPoints);
import { SLOW_RATES, ZOOM_PRESETS, getStepSize, PSEUDO_SLOW_RATES, type SlowRate, type ZoomState } from '../hooks/useVideoTraining';
import { useWakeLock } from '../hooks/useWakeLock';
import { usePoseEstimation, type VizMode, type SalsaStyle } from '../hooks/usePoseEstimation';
import { usePoseLogger } from '../hooks/usePoseLogger';
import { loadModelV2, modelFromJson, type RoleModel } from '../engine/poseClassifier';
import { useBpmMeasure } from '../hooks/useBpmMeasure';
import { ModeSwitcher } from './ModeSwitcher';
import { SequenceView } from './SequenceView';
import { shareVideoLink, videoShareUrl } from '../engine/videoLink';
import { SpeedMeter } from './SpeedMeter';
import { RotationMeter } from './RotationMeter';
import styles from './FilePlayer.module.css';

const CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '') as string;
const HOME_SERVER_URL = (import.meta.env.VITE_HOME_SERVER_URL ?? '') as string;

type FileSource = { name: string; url: string; isVideo: boolean; isHls?: boolean };
type PlayerSize = 'normal' | 'theater';

type Props = {
  bpm: number;
  onBpmChange: (bpm: number) => void;
  /** Home タブから「このThinkCentre動画を開く」と指定された時に渡される */
  pendingHlsSource?: { id: string; name: string; url: string } | null;
  onPendingHlsSourceConsumed?: () => void;
};

function formatTime(s: number): string {
  if (!isFinite(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(1).padStart(4, '0');
  return `${m}:${sec}`;
}

/** ミリ秒まで表示（A/B点など速度計測の精度確認用） */
function formatTimeMs(s: number): string {
  if (!isFinite(s)) return '0:00.000';
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(3).padStart(6, '0');
  return `${m}:${sec}`;
}

function formatSize(bytes: string | undefined): string {
  if (!bytes) return '';
  return `${(Number(bytes) / 1024 / 1024).toFixed(1)} MB`;
}

function fmtBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  if (b >= 1024)      return `${(b / 1024).toFixed(0)} KB`;
  return `${b} B`;
}

function fmtBeatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec % 1) * 1000);
  return `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function fmtSpeed(bps: number): string {
  if (bps >= 1024 ** 2) return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
  if (bps >= 1024)      return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${bps.toFixed(0)} B/s`;
}

function fmtEta(sec: number): string {
  if (!isFinite(sec) || sec <= 0) return '';
  if (sec < 60)   return `残り約${Math.ceil(sec)}秒`;
  if (sec < 3600) return `残り約${Math.ceil(sec / 60)}分`;
  return `残り約${(sec / 3600).toFixed(1)}時間`;
}

/**
 * HLS を hls.js で再生するか（true）、ブラウザ内蔵の HLS に任せるか（false）。
 * hls.js が動くなら hls.js を優先する。iOS 17.1 以降の Safari は ManagedMediaSource で hls.js が動き、
 * セグメントの届いた割合（frag.stats）が取れるので「読み込み中 N%・あと約N秒」を出せる。
 * （MMS の AirPlay 対策 disableRemotePlayback は hls.js が自分で設定する）
 * 動かない古い iOS だけ内蔵 HLS を使う。
 */
function shouldUseHlsJs(): boolean {
  return Hls.isSupported();
}

export function FilePlayer({ bpm, onBpmChange, pendingHlsSource, onPendingHlsSourceConsumed }: Props) {
  const navigate = useNavigate();
  const [subTab, setSubTab] = useState<'local' | 'drive'>('local');
  const [source, setSource] = useState<FileSource | null>(null);
  const [baseBpm, setBaseBpm] = useState<number | null>(null);
  const [sliderBpm, setSliderBpm] = useState(bpm);

  // Player state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  // 動画の実際の縦横比（loadedmetadata 後）。携帯縦のミニで枠を動画にぴったり合わせるのに使う。取れるまで null（枠は 16:9）
  const [videoAspect, setVideoAspect] = useState<number | null>(null);
  const [linkToast, setLinkToast] = useState('');
  const [volume, setVolume] = useState(1.0);
  const [isMuted, setIsMuted] = useState(false);
  /** requestVideoFrameCallback で実測したフレームレート（未検出時は null、コマ送りは30fps仮定にフォールバック） */
  const [detectedFps, setDetectedFps] = useState<number | null>(null);
  /** ThinkCentre上の動画ID（回転速度解析の対象を特定するため）。ローカルファイル等では null */
  const [thinkCentreVideoId, setThinkCentreVideoId] = useState<string | null>(null);

  // Training controls
  const [slowRate, setSlowRateState] = useState<SlowRate>(1.0);
  const [loopStart, setLoopStart] = useState<number | null>(null);
  const [loopEnd, setLoopEnd] = useState<number | null>(null);
  const [isLooping, setIsLooping] = useState(false);
  const [zoom, setZoom] = useState<ZoomState>({ scale: 1, x: 0, y: 0 });

  // Layout state
  const [playerSize, setPlayerSize] = useState<PlayerSize>('normal');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [isMirrored, setIsMirrored] = useState(false);
  // コントロールの「ミニ / フル」。選んだほうを覚える。初期値は携帯幅（縦横とも）ならミニ、PC 幅はフル
  const [controlsMode, chooseControlsMode] = useControlsMode();

  // Local stored files
  const [storedFiles, setStoredFiles] = useState<StoredFile[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  // Drive state
  const [token, setToken] = useState<string | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([]);
  const [isLoadingAuth, setIsLoadingAuth] = useState(false);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [driveQuery, setDriveQuery] = useState('');
  const [driveError, setDriveError] = useState('');

  // Upload state
  type UploadStatus = 'idle' | 'authing' | 'folder' | 'uploading' | 'done' | 'error';
  const [uploadStatus, setUploadStatus] = useState<UploadStatus>('idle');
  const [uploadStats, setUploadStats] = useState<UploadStats | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [uploadedFileId, setUploadedFileId] = useState<string | null>(null);

  // Home server (ThinkCentre) upload state
  type HomeUploadStatus = 'idle' | 'uploading' | 'done' | 'error';
  const [homeUploadStatus, setHomeUploadStatus] = useState<HomeUploadStatus>('idle');
  const [homeUploadStats, setHomeUploadStats] = useState<HomeUploadStats | null>(null);
  /** 送信中のキャンセル用 */
  const uploadAbortRef = useRef<AbortController | null>(null);
  /** 途中で止まったアップロードの記録（開き直したあと「続きを送る」で再開する） */
  const [pendingUpload, setPendingUpload] = useState<PendingUpload | null>(() => loadPendingUpload());
  const [homeUploadError, setHomeUploadError] = useState('');
  /** ThinkCentre 保存完了後の「端末内コピーを消すか」確認の状態 */
  type LocalCopyPrompt = 'ask' | 'scheduled' | 'kept' | null;
  const [localCopyPrompt, setLocalCopyPrompt] = useState<LocalCopyPrompt>(null);
  /** 端末内のコピーから作った動画が再生できなくなったときの案内（真っ黒のまま無言にしない） */
  const [localPlayError, setLocalPlayError] = useState('');
  /** ThinkCentre 保存が終わった時刻（写真アプリの「いちばん新しい動画」がずれていないかの注意用） */
  const [homeUploadDoneAt, setHomeUploadDoneAt] = useState<number | null>(null);
  /** ショートカット設定の案内（初回だけ開いておく。「設定済み」で畳む） */
  const [photoHelpOpen, setPhotoHelpOpen] = useState(() => !loadPhotoSetupDone());

  // Share state
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [shareToast, setShareToast] = useState('');

  const mediaRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevBlobUrl = useRef<string | null>(null);
  /** アップロード用に元の File オブジェクトを保持（Drive ファイルは null） */
  const sourceFileRef = useRef<File | null>(null);
  /** 開いているファイルの IndexedDB 上の id（端末内コピー。無ければ null） */
  const storedFileIdRef = useRef<number | null>(null);
  /** コマ送りの目標位置（シーク中の連打は、ここに刻みを足していく） */
  const stepTargetRef = useRef<number | null>(null);
  const [beat1VideoTime, setBeat1VideoTime] = useState<number | null>(null);
  const prevTimeRef = useRef(0);
  const playerSectionRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pseudoIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pseudoPlayingRef = useRef(false);
  /** 動画が error 状態（バックグラウンドで OS にネットワーク／メディアのセッションを切られた等）。次の ▶ で読み直す */
  const brokenRef = useRef(false);
  /** error 状態になる前の最後の正常な再生位置（error 後は currentTime が 0 に戻るので別に持つ） */
  const goodTimeRef = useRef(0);
  /** hls.js の作り直し用（▶ で読み直すときに増やす） */
  const [hlsReloadKey, setHlsReloadKey] = useState(0);
  // View mode (audio / video)
  const [fileViewMode, setFileViewMode] = useState<'audio' | 'video'>('video');

  // Pose estimation
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [vizMode, setVizMode] = useState<VizMode>('off');
  const [lockModeActive, setLockModeActive] = useState(false);
  const [salsaStyle, setSalsaStyle] = useState<SalsaStyle>('on1');
  const [heightLeaderHint, setHeightLeaderHint] = useState(false);

  // Zoom gesture refs
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const lastDistRef = useRef<number | null>(null);

  // ── ロールモード: 'rule'=ルールベース, 'ml_exp'=ML実験（V2特徴量）
  const [roleMode, setRoleMode] = useState<'rule' | 'ml_exp'>('rule');
  const mlModelRef = useRef<RoleModel | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mlTfRef = useRef<any>(null);

  const [mlModelLoaded, setMlModelLoaded] = useState(false);

  // V2 モデルを IndexedDB → Drive の順で読み込む
  useEffect(() => {
    import('@tensorflow/tfjs').then(tf => { mlTfRef.current = tf; });

    const MODEL_DRIVE_FILENAME_V2 = 'salsa_role_model_v2.json';
    const DRIVE_FOLDER_NAME       = 'salsa_annotations';

    async function fetchModel() {
      // 1) IndexedDB から試みる（V2）
      const local = await loadModelV2();
      if (local) { mlModelRef.current = local; setMlModelLoaded(true); return; }

      // 2) Drive から取得（token があれば）
      const token = getStoredToken();
      if (!token || !CLIENT_ID) return;
      try {
        const { findOrCreateFolder, listFilesInFolder, fetchFileBlob } = await import('../engine/googleDrive');
        const folderId = await findOrCreateFolder(token, DRIVE_FOLDER_NAME);
        const files = await listFilesInFolder(token, folderId);
        const modelFile = files.find(f => f.name === MODEL_DRIVE_FILENAME_V2);
        if (!modelFile) return;
        const blob = await fetchFileBlob(token, modelFile.id);
        const json = await blob.text();
        const model = await modelFromJson(json);
        const { saveModelV2 } = await import('../engine/poseClassifier');
        await saveModelV2(model);
        mlModelRef.current = model;
        setMlModelLoaded(true);
      } catch {
        // Drive 取得失敗は無視
      }
    }

    fetchModel();
  }, []);

  // ── ポーズロガー
  const { isRecording, frameCount, startRecording, stopRecording, exportJson, getLog, onRawPoses } = usePoseLogger();

  const {
    lockAt, unlock, isLocked,
    sequence, clearSequence,
    syncError, clearRoles,
    roleDetected, swapRoles,
    annotations, exportDebugLog,
    debugInfo,
    mlResult,
  } = usePoseEstimation(
    mediaRef, canvasRef, source?.isVideo ? vizMode : 'off',
    bpm, isMirrored, salsaStyle, heightLeaderHint,
    vizMode !== 'off' ? onRawPoses : undefined,
    roleMode === 'ml_exp' ? mlModelRef.current : null,  // ML実験モード時のみモデルを渡す
    mlTfRef.current,
    'v2',  // V2特徴量（腰基準相対座標＋速度）を使用
  );

  // ── BPM 計測（音声モード）
  const handleMeasuredBpm = useCallback((measured: number) => {
    setBaseBpm(measured);
    onBpmChange(measured);
  }, [onBpmChange]);

  const {
    isPressing, elapsedMs,
    firstTapSet,
    handleTap,
  } = useBpmMeasure(handleMeasuredBpm, bpm);

  // ── Pseudo-slow: interval-based seek (video stays paused) ────────────
  const stopPseudoCycle = useCallback(() => {
    pseudoPlayingRef.current = false;
    if (pseudoIntervalRef.current) { clearInterval(pseudoIntervalRef.current); pseudoIntervalRef.current = null; }
  }, []);

  useEffect(() => {
    return () => { if (pseudoIntervalRef.current) clearInterval(pseudoIntervalRef.current); };
  }, []);

  // ── 音声/動画モード切替
  const handleViewModeChange = useCallback((m: 'audio' | 'video') => {
    setFileViewMode(m);
    if (m === 'audio') {
      // 音声モードでは骨格をOFFにしてリセット
      setVizMode('off');
      unlock();
      setLockModeActive(false);
      applySlowRate(1.0);
    }
  }, [unlock]);

  // Derived
  const isTheater = playerSize === 'theater';
  const isExpanded = isTheater || isFullscreen;

  // 携帯の横向き + ミニ（通常表示）: 動画の上のページの見出しが画面を使うので、動画が画面の上端に来るまでスクロールしておく
  // （動画の高さの上限は CSS の .videoContainerMiniLand。ここは位置合わせだけ）
  useEffect(() => {
    if (!source?.isVideo || isExpanded || controlsMode !== 'mini') return;
    // 携帯の横向き（低い画面）と縦向き（狭い画面）。縦も動画を大きく使うので見出しを外して合わせる
    const mq = window.matchMedia?.('(orientation: landscape) and (max-height: 500px), (orientation: portrait) and (max-width: 899px)');
    if (!mq) return;
    const align = () => { if (mq.matches) mediaRef.current?.parentElement?.scrollIntoView({ block: 'start' }); };
    align();
    // 再生中に携帯を横に倒したときも合わせる
    mq.addEventListener?.('change', align);
    return () => mq.removeEventListener?.('change', align);
  }, [source?.url, source?.isVideo, controlsMode, isExpanded, videoAspect]);

  // 動画が変わったら縦横比を取り直す。iPhone は再生を押すまで寸法が来ないので、
  // ThinkCentre の動画（/hls/<id>/playlist.m3u8）は同じ id のサムネイル（元動画の 1 コマ）から先に縦横比を取る
  useEffect(() => {
    setVideoAspect(null);
    const m = source?.url ? /^(.*)\/hls\/([^/]+)\/playlist\.m3u8(?:[?#].*)?$/.exec(source.url) : null;
    if (!m) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled || !(img.naturalWidth > 0 && img.naturalHeight > 0)) return;
      setVideoAspect(prev => prev ?? img.naturalWidth / img.naturalHeight);
    };
    img.src = `${m[1]}/thumbnails/${m[2]}.jpg`;
    return () => { cancelled = true; };
  }, [source?.url]); // 枠の高さが動画の縦横比で変わった後にも合わせ直す

  // マウント時に有効なトークンを復元（アプリ更新後も再認証不要）
  useEffect(() => {
    const stored = getStoredToken();
    if (stored) setToken(stored);
  }, []);

  // ── Fullscreen detection ───────────────────────────────────────────────
  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', handler);
    document.addEventListener('webkitfullscreenchange', handler);
    return () => {
      document.removeEventListener('fullscreenchange', handler);
      document.removeEventListener('webkitfullscreenchange', handler);
    };
  }, []);

  // Prevent body scroll in theater mode
  useEffect(() => {
    document.body.style.overflow = playerSize === 'theater' ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [playerSize]);

  useWakeLock(isPlaying);

  // Sync BPM slider from external changes
  useEffect(() => { setSliderBpm(bpm); }, [bpm]);

  // Load IndexedDB file list on mount（前回予約した「アプリ内の動画を消す」を先に実行する）
  useEffect(() => {
    flushLocalDeletes(deleteFile, null)
      .catch(() => [])
      .then(() => listFiles())
      .then(setStoredFiles)
      .catch(() => {});
  }, []);

  // Cleanup blob URL on unmount（画面を離れたら、予約した削除を実行する）
  useEffect(() => {
    return () => {
      if (prevBlobUrl.current) URL.revokeObjectURL(prevBlobUrl.current);
      void flushLocalDeletes(deleteFile, null);
    };
  }, []);

  // Sync volume/mute to media element
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    el.volume = isMuted ? 0 : volume;
  }, [volume, isMuted]);

  // ── Fullscreen helpers ─────────────────────────────────────────────────
  const enterFullscreen = useCallback(async () => {
    try {
      const el = playerSectionRef.current as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void>;
      };
      await (el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.());
    } catch { /* ignore */ }
  }, []);

  const exitFullscreen = useCallback(async () => {
    try {
      const doc = document as Document & { webkitExitFullscreen?: () => void };
      await (document.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } catch { /* ignore */ }
  }, []);

  // ── Controls show/hide (expanded mode) ────────────────────────────────
  const showControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setControlsVisible(false), 3000);
  }, []);

  const resetHideTimer = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setControlsVisible(false), 3000);
  }, []);

  useEffect(() => {
    if (isExpanded) {
      showControls();
    } else {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      setControlsVisible(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExpanded]);

  // ── File opening ───────────────────────────────────────────────────────
  const openFileSource = useCallback((
    name: string, url: string, mimeType: string,
  ) => {
    stopPseudoCycle();
    if (prevBlobUrl.current) URL.revokeObjectURL(prevBlobUrl.current);
    prevBlobUrl.current = url;
    storedFileIdRef.current = null;
    // 前の動画を閉じた: 予約していた「アプリ内の動画を消す」をここで実行する
    void flushLocalDeletes(deleteFile, null).then(done => {
      if (done.length > 0) listFiles().then(setStoredFiles).catch(() => {});
    });
    setHomeUploadStatus('idle');
    setLocalCopyPrompt(null);
    setLocalPlayError('');
    setThinkCentreVideoId(null);
    setSource({ name, url, isVideo: mimeType.startsWith('video/') });
    setBaseBpm(bpm);
    setSliderBpm(bpm);
    setBeat1VideoTime(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setSlowRateState(1.0);
    setLoopStart(null);
    setLoopEnd(null);
    setIsLooping(false);
    setZoom({ scale: 1, x: 0, y: 0 });
    // ロック状態をリセット
    unlock();
    setLockModeActive(false);
    clearSequence();
  }, [bpm, unlock, clearSequence, stopPseudoCycle]);

  /** ThinkCentre (Home タブ) から渡された HLS ストリームを開く */
  const openHlsSource = useCallback((id: string, name: string, hlsUrl: string) => {
    stopPseudoCycle();
    sourceFileRef.current = null; // リモート動画はバックアップ対象外
    setUploadStatus('idle');
    setHomeUploadStatus('idle');
    setLocalPlayError('');
    void flushLocalDeletes(deleteFile, null).then(done => {
      if (done.length > 0) listFiles().then(setStoredFiles).catch(() => {});
    });
    setThinkCentreVideoId(id);
    setSource({ name, url: hlsUrl, isVideo: true, isHls: true });
    setBaseBpm(bpm);
    setSliderBpm(bpm);
    setBeat1VideoTime(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setSlowRateState(1.0);
    setLoopStart(null);
    setLoopEnd(null);
    setIsLooping(false);
    setZoom({ scale: 1, x: 0, y: 0 });
    unlock();
    setLockModeActive(false);
    clearSequence();
  }, [bpm, unlock, clearSequence, stopPseudoCycle]);

  useEffect(() => {
    if (pendingHlsSource) {
      openHlsSource(pendingHlsSource.id, pendingHlsSource.name, pendingHlsSource.url);
      onPendingHlsSourceConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingHlsSource]);

  // HLSソースの場合、hls.js（動かない古い iOS だけ内蔵 HLS）を video 要素にアタッチ
  const hlsRef = useRef<Hls | null>(null);
  useEffect(() => {
    const video = mediaRef.current;
    if (!video || !source?.isHls) return;

    if (shouldUseHlsJs()) {
      const hls = new Hls();
      hlsRef.current = hls;
      // 致命的エラー（裏に回って通信を切られた等）は自力で戻す。戻せないものは次の ▶ で読み直す
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else { brokenRef.current = true; setIsPlaying(false); }
      });
      hls.loadSource(source.url);
      hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = source.url;
    }

    return () => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };
  }, [source?.url, source?.isHls, hlsReloadKey]);

  // 再生が始まるまで・バッファ切れで待つ間の「読み込み中 N%・あと約N秒」（HLS のときだけ。hls.js と iOS 内蔵 HLS の両方）
  const loadProgress = useLoadProgress(mediaRef, hlsRef, !!source?.isHls, `${source?.url}:${hlsReloadKey}`);

  /**
   * error 状態の動画を、最後に正常だった位置から読み直して再生する（▶ を押した操作の中で呼ぶ）。
   * 通常ファイルと内蔵 HLS（古い iOS）は src を付け直し、hls.js は作り直す。
   */
  const reloadMedia = () => {
    const el = mediaRef.current;
    if (!el || !source) return;
    const at = goodTimeRef.current;
    brokenRef.current = false;
    // 位置はメタデータが読めてから入れる（Safari は読み込み前の currentTime 代入を無視して 0 に戻すことがある）
    el.addEventListener('loadedmetadata', () => { el.currentTime = at; }, { once: true });
    if (source.isHls && shouldUseHlsJs()) {
      // hls.js: effect で作り直される（attachMedia 後に play()。Chrome 系は直前の ▶ の操作が有効）
      el.addEventListener('loadedmetadata', () => { el.play().catch(() => {}); }, { once: true });
      setHlsReloadKey(k => k + 1);
      return;
    }
    // 通常ファイル・内蔵 HLS: play() は ▶ の操作の中で同期的に呼ぶ（iOS の自動再生制限）
    el.src = source.url;
    el.load();
    el.play().catch(() => setIsPlaying(false));
  };

  // 裏から戻ったとき: 表示（▶/⏸）を実際の状態に合わせる。勝手に再生はしない（iOS は操作なしで鳴らせず、本人も驚く）
  useEffect(() => {
    const sync = () => {
      const el = mediaRef.current;
      if (!el) return;
      if (document.visibilityState === 'hidden') {
        // 疑似スロー（タイマーで currentTime を進める方式）は裏で止まる／ずれるので、止めて復帰後は ▶ から
        if (pseudoPlayingRef.current) { stopPseudoCycle(); setIsPlaying(false); }
        return;
      }
      if (!pseudoPlayingRef.current) setIsPlaying(!el.paused && !el.ended && !el.error);
    };
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
    };
  }, [stopPseudoCycle]);

  // 実際のフレームレートを検出（requestVideoFrameCallback対応ブラウザのみ）。
  // コマ送りの1コマ移動量を「30fps仮定」ではなく実fpsに合わせて正確にするため。
  useEffect(() => {
    setDetectedFps(null);
    const video = mediaRef.current;
    if (!video || !source?.isVideo) return;
    if (!('requestVideoFrameCallback' in video)) return;

    let cancelled = false;
    let handle: number;
    const mediaTimes: number[] = [];

    const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (cancelled) return;
      mediaTimes.push(metadata.mediaTime);
      if (mediaTimes.length < 12) {
        handle = video.requestVideoFrameCallback(onFrame);
        return;
      }
      const deltas: number[] = [];
      for (let i = 1; i < mediaTimes.length; i++) {
        const d = mediaTimes[i] - mediaTimes[i - 1];
        if (d > 0.001 && d < 0.5) deltas.push(d); // シーク・一時停止による外れ値を除外
      }
      if (deltas.length >= 5) {
        deltas.sort((a, b) => a - b);
        const medianDelta = deltas[Math.floor(deltas.length / 2)];
        setDetectedFps(1 / medianDelta);
      }
    };
    handle = video.requestVideoFrameCallback(onFrame);

    return () => {
      cancelled = true;
      video.cancelVideoFrameCallback?.(handle);
    };
  }, [source?.url, source?.isVideo]);

  const handleFileSelect = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    sourceFileRef.current = file;
    setUploadStatus('idle');
    openFileSource(file.name, url, file.type);
    setIsSaving(true);
    saveFile(file.name, file, file.type)
      .then(id => {
        if (sourceFileRef.current === file) storedFileIdRef.current = id;
        return listFiles();
      })
      .then(setStoredFiles)
      .catch(() => {})
      .finally(() => setIsSaving(false));
  }, [openFileSource]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file && (file.type.startsWith('audio/') || file.type.startsWith('video/'))) {
      handleFileSelect(file);
    }
  }, [handleFileSelect]);

  const handleStoredFileOpen = (sf: StoredFile) => {
    const url = URL.createObjectURL(sf.blob);
    sourceFileRef.current = new File([sf.blob], sf.name, { type: sf.mimeType });
    setUploadStatus('idle');
    cancelLocalDelete(sf.id);   // もう一度開いたコピーは、予約済みでも消さない
    openFileSource(sf.name, url, sf.mimeType);
    storedFileIdRef.current = sf.id;
  };

  const handleStoredFileDelete = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteFile(id).catch(() => {});
    cancelLocalDelete(id);
    if (storedFileIdRef.current === id) {
      storedFileIdRef.current = null;
      setLocalCopyPrompt(null);
    }
    setStoredFiles(await listFiles().catch(() => []));
  };

  // ── Google Drive ───────────────────────────────────────────────────────
  const loadDriveFiles = useCallback(async (t: string, q: string) => {
    setIsLoadingFiles(true);
    setDriveError('');
    try {
      setDriveFiles(await listMediaFiles(t, q));
    } catch {
      setDriveError('ファイル一覧の取得に失敗しました。');
    } finally {
      setIsLoadingFiles(false);
    }
  }, []);

  const handleDriveAuth = async () => {
    if (!CLIENT_ID) {
      setDriveError('VITE_GOOGLE_CLIENT_ID が設定されていません。');
      return;
    }
    setIsLoadingAuth(true);
    setDriveError('');
    try {
      const t = await requestDriveToken(CLIENT_ID);
      setToken(t);
      await loadDriveFiles(t, '');
    } catch {
      setDriveError('認証に失敗しました。ポップアップがブロックされていないか確認してください。');
    } finally {
      setIsLoadingAuth(false);
    }
  };

  const handleDriveSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (token) loadDriveFiles(token, driveQuery);
  };

  const handleDriveFileSelect = async (file: DriveFile) => {
    if (!token) return;
    setIsLoadingFile(true);
    setDownloadProgress(0);
    setDriveError('');
    try {
      const blob = await fetchFileBlob(token, file.id, pct => setDownloadProgress(pct));
      const url = URL.createObjectURL(blob);
      sourceFileRef.current = null; // Drive ファイルはバックアップ不要
      setUploadStatus('idle');
      openFileSource(file.name, url, file.mimeType);
    } catch {
      setDriveError('ファイルの読み込みに失敗しました。');
    } finally {
      setIsLoadingFile(false);
      setDownloadProgress(null);
    }
  };

  const handleSignOut = () => {
    if (token) revokeDriveToken(token);
    setToken(null);
    setDriveFiles([]);
    setDriveError('');
  };

  // ── Player controls ────────────────────────────────────────────────────
  const togglePlay = () => {
    const el = mediaRef.current;
    if (!el) return;
    if (PSEUDO_SLOW_RATES.has(slowRate)) {
      if (pseudoPlayingRef.current) {
        stopPseudoCycle();
        setIsPlaying(false);
      } else {
        pseudoPlayingRef.current = true;
        setIsPlaying(true);
        const step = getStepSize(slowRate, detectedFps ?? 30);
        const intervalMs = Math.round(step / slowRate * 1000);
        pseudoIntervalRef.current = setInterval(() => {
          const cur = mediaRef.current;
          if (!cur) { stopPseudoCycle(); setIsPlaying(false); return; }
          cur.currentTime = Math.min(cur.duration || Infinity, cur.currentTime + step);
        }, intervalMs);
      }
    } else {
      if (el.paused) {
        if (brokenRef.current || el.error) { reloadMedia(); return; }
        el.play().catch(() => setIsPlaying(false));
      } else el.pause();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = mediaRef.current;
    if (!el || !isFinite(el.duration)) return;
    el.currentTime = Number(e.target.value);
  };

  const handleTimeUpdate = () => {
    const el = mediaRef.current;
    if (!el) return;
    const t = el.currentTime;
    if (!el.error && el.readyState > 0) goodTimeRef.current = t; // src が切れた直後の 0 秒を拾わない
    if (Math.abs(t - prevTimeRef.current) > 1.0) setBeat1VideoTime(null);
    prevTimeRef.current = t;
    setCurrentTime(t);
    if (isLooping && loopStart !== null && loopEnd !== null && t >= loopEnd) {
      el.currentTime = loopStart;
    }
  };

  const applySlowRate = (rate: SlowRate) => {
    const isPseudo = PSEUDO_SLOW_RATES.has(rate);
    const wasPseudo = PSEUDO_SLOW_RATES.has(slowRate);
    const wasPlaying = pseudoPlayingRef.current || !(mediaRef.current?.paused ?? true);
    stopPseudoCycle();
    setSlowRateState(rate);
    if (isPseudo) {
      // Pause actual playback; set ref before pause so onPause suppression works
      pseudoPlayingRef.current = wasPlaying;
      if (wasPlaying) mediaRef.current?.pause();
      setIsPlaying(wasPlaying);
      if (wasPlaying) {
        const step = getStepSize(rate, detectedFps ?? 30);
        const intervalMs = Math.round(step / rate * 1000);
        pseudoIntervalRef.current = setInterval(() => {
          const el = mediaRef.current;
          if (!el) { stopPseudoCycle(); setIsPlaying(false); return; }
          el.currentTime = Math.min(el.duration || Infinity, el.currentTime + step);
        }, intervalMs);
      }
    } else {
      pseudoPlayingRef.current = false;
      if (mediaRef.current) mediaRef.current.playbackRate = rate;
      if (wasPseudo && wasPlaying) {
        mediaRef.current?.play().catch(() => {});
      }
    }
  };

  const commitBpm = (val: number) => {
    onBpmChange(val);
    if (!baseBpm) setBaseBpm(val);
    const base = baseBpm ?? val;
    if (mediaRef.current && !PSEUDO_SLOW_RATES.has(slowRate)) {
      mediaRef.current.playbackRate = Math.max(0.1, Math.min(2, slowRate * (val / base)));
    }
  };

  const stepFrame = (dir: 1 | -1) => {
    const el = mediaRef.current;
    if (!el) return;
    // 連打でシークがまだ終わっていないうちは、前回の目標位置に足す（古い currentTime を基準にしない）
    const target = nextStepTarget({
      seeking: el.seeking, target: stepTargetRef.current, current: el.currentTime,
      dir, size: getStepSize(slowRate, detectedFps ?? 30), duration: el.duration,
    });
    stepTargetRef.current = target;
    el.currentTime = target;
  };

  /** 連続のとき、シーク（seeked）が終わってから次の 1 コマを出す。seeked が来ない場合に備えて 400ms で見切る */
  const stepSettle = useCallback((cb: () => void) => {
    const el = mediaRef.current;
    if (!el || !el.seeking) {
      const t = setTimeout(cb, STEP_REPEAT_MS);
      return () => clearTimeout(t);
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      el.removeEventListener('seeked', finish);
      cb();
    };
    const t = setTimeout(finish, 400);
    el.addEventListener('seeked', finish);
    return () => { done = true; clearTimeout(t); el.removeEventListener('seeked', finish); };
  }, []);
  const { bind: stepBtn } = useStepRepeat(stepFrame, { settle: stepSettle });
  const { bind: stepOverlayBtn } = useStepRepeat(stepFrame, { settle: stepSettle, touchAction: 'none' });

  const markLoop = (point: 'start' | 'end') => {
    const t = mediaRef.current?.currentTime;
    if (t === undefined) return;
    if (point === 'start') setLoopStart(t);
    else setLoopEnd(t);
  };

  const clearLoop = () => { setLoopStart(null); setLoopEnd(null); setIsLooping(false); };

  const applyPreset = (id: string) => {
    const p = ZOOM_PRESETS.find(pr => pr.id === id);
    if (p) setZoom({ scale: p.scale, x: p.x, y: p.y });
  };

  // Overlay click: lock-on → controls toggle → play/pause
  const handleOverlayClick = (e: React.MouseEvent) => {
    // ロック待機中 & 骨格表示 ON → その座標の人物をロックオン
    if (lockModeActive && source?.isVideo && vizMode !== 'off') {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const tapX = e.clientX - rect.left;
      const tapY = e.clientY - rect.top;
      const cw = rect.width;
      const ch = rect.height;

      // CSS transform の逆変換：ビジュアル座標 → キャンバス描画座標
      // 適用された CSS: [scaleX(-1)?] scale(zoom.scale) translate(zoom.x/zoom.scale, zoom.y/zoom.scale)
      // 逆変換：
      //   ミラーあり: canvasX = cw/2 + (-tapX + cw/2 - zoom.x) / zoom.scale
      //   ミラーなし: canvasX = cw/2 + ( tapX - cw/2 - zoom.x) / zoom.scale
      //   共通:      canvasY = ch/2 + ( tapY - ch/2 - zoom.y) / zoom.scale
      const canvasX = isMirrored
        ? cw / 2 + (-tapX + cw / 2 - zoom.x) / zoom.scale
        : cw / 2 + ( tapX - cw / 2 - zoom.x) / zoom.scale;
      const canvasY = ch / 2 + (tapY - ch / 2 - zoom.y) / zoom.scale;

      lockAt(canvasX, canvasY);
      return;
    }
    if (isExpanded) {
      if (controlsVisible) {
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        setControlsVisible(false);
      } else {
        showControls();
      }
    } else {
      togglePlay();
    }
  };

  // Pinch-to-zoom & drag overlay handlers
  const onOverlayPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      lastDistRef.current = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    }
  };

  const onOverlayPointerMove = (e: React.PointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.preventDefault();
    const prev = pointersRef.current.get(e.pointerId)!;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size >= 2) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (lastDistRef.current !== null && lastDistRef.current > 0) {
        const ratio = dist / lastDistRef.current;
        setZoom(z => ({ ...z, scale: Math.min(3, Math.max(1, z.scale * ratio)) }));
      }
      lastDistRef.current = dist;
    } else {
      setZoom(z => ({ ...z, x: z.x + dx, y: z.y + dy }));
    }
  };

  const onOverlayPointerUp = (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) lastDistRef.current = null;
  };

  const goHome = () => {
    stopPseudoCycle();
    mediaRef.current?.pause();
    if (playerSize === 'theater') setPlayerSize('normal');
    if (isFullscreen) exitFullscreen();
    setSource(null);
    setBaseBpm(null);
    sourceFileRef.current = null;
    setUploadStatus('idle');
    setUploadedFileId(null);
    unlock();
    setLockModeActive(false);
  };

  // ── Toast ─────────────────────────────────────────────────────────────
  const showToast = useCallback((msg: string) => {
    setShareToast(msg);
    setTimeout(() => setShareToast(''), 3500);
  }, []);

  // ── Drive 共有 ────────────────────────────────────────────────────────
  const APP_URL = 'https://motion-lab-apa.pages.dev';

  const handleShare = useCallback(async (fileId: string) => {
    if (!token) return;
    setSharingId(fileId);
    try {
      await createPublicPermission(token, fileId);
      const shareUrl = `${APP_URL}/?fileId=${fileId}`;
      if (navigator.share) {
        await navigator.share({
          title: 'Motion Lab でサルサの練習動画を共有しました',
          text: 'このリンクから動画をスロー再生やループ再生で確認できます。',
          url: shareUrl,
        });
      } else {
        await navigator.clipboard.writeText(shareUrl);
        showToast('URLをクリップボードにコピーしました');
      }
    } catch (e) {
      // AbortError はユーザーキャンセルなので無視
      if (e instanceof Error && e.name !== 'AbortError') {
        showToast('共有に失敗しました');
      }
    } finally {
      setSharingId(null);
    }
  }, [token, showToast]);

  // ── Google Drive バックアップ ───────────────────────────────────────────
  const BACKUP_FOLDER = 'MotionLab_Videos';

  const handleUpload = async () => {
    const file = sourceFileRef.current;
    if (!file) return;

    setUploadError('');
    setUploadStats(null);

    // 書き込み権限トークンを取得（読み取り専用トークンが混入していても
    // googleAuth 側のスコープチェックで弾かれ、必要なら再認証される）
    if (!CLIENT_ID) {
      setUploadError('VITE_GOOGLE_CLIENT_ID が設定されていません。');
      setUploadStatus('error');
      return;
    }
    setUploadStatus('authing');
    let uploadToken: string;
    try {
      const { requestDriveWriteToken } = await import('../engine/googleAuth');
      uploadToken = await requestDriveWriteToken(CLIENT_ID);
      setToken(uploadToken);
    } catch {
      setUploadError('Google 認証に失敗しました。ポップアップがブロックされていないか確認してください。');
      setUploadStatus('error');
      return;
    }

    // フォルダ取得 or 作成
    setUploadStatus('folder');
    let folderId: string;
    try {
      folderId = await findOrCreateFolder(uploadToken, BACKUP_FOLDER);
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'フォルダの作成に失敗しました。');
      setUploadStatus('error');
      return;
    }

    // アップロード
    setUploadStatus('uploading');
    setUploadStats(null);
    try {
      const fileId = await uploadFileResumable(uploadToken, folderId, file, stats => setUploadStats(stats));
      setUploadedFileId(fileId || null);
      setUploadStatus('done');
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'アップロードに失敗しました。');
      setUploadStatus('error');
    }
  };

  // ── ThinkCentre 自宅サーバーへの保存 ─────────────────────────────────
  const handleHomeServerUpload = async () => {
    const file = sourceFileRef.current;
    if (!file || !HOME_SERVER_URL) return;

    setHomeUploadError('');
    setHomeUploadStats(null);
    setHomeUploadStatus('uploading');
    const ctrl = new AbortController();
    uploadAbortRef.current = ctrl;
    try {
      await uploadVideoToHomeServer(HOME_SERVER_URL, file, stats => setHomeUploadStats(stats), {
        signal: ctrl.signal,
        // 端末内にコピーがあれば、開き直したあとでも続きを送れるよう記録しておく
        onSession: uploadId => {
          const storedId = storedFileIdRef.current;
          if (storedId == null) return;
          const rec = { storedId, uploadId, name: file.name, size: file.size };
          savePendingUpload(rec);
          setPendingUpload({ ...rec, at: Date.now() });
        },
      });
      clearPendingUpload();
      setPendingUpload(null);
      setHomeUploadStatus('done');
      setHomeUploadDoneAt(Date.now());
      // 端末内コピーがあれば、消すかどうかを聞く
      setLocalCopyPrompt(storedFileIdRef.current != null ? 'ask' : null);
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        // ユーザーが止めた: エラーにしない。受信済みの分は残り、もう一度押せば続きから送る
        setHomeUploadStatus('idle');
      } else {
        setHomeUploadError(e instanceof Error ? e.message : '保存に失敗しました。');
        setHomeUploadStatus('error');
      }
    } finally {
      if (uploadAbortRef.current === ctrl) uploadAbortRef.current = null;
    }
  };

  /** 再読み込み後の再開: 端末内に残したファイルを開いて、ボタン 1 つで続きを送る */
  const resumePendingUpload = () => {
    const pend = pendingUpload;
    const sf = pend && storedFiles.find(f => f.id === pend.storedId);
    if (!sf) return;
    handleStoredFileOpen(sf);
    void handleHomeServerUpload();
  };
  const pendingStored = pendingUpload ? storedFiles.find(f => f.id === pendingUpload.storedId) : undefined;

  /**
   * ThinkCentre 保存後、アプリ内（IndexedDB）の端末内コピーの削除を「予約」する。
   * 再生中の blob URL は IndexedDB の Blob が裏にあり、その場で消すと iOS では動画が真っ黒になる。
   * 実際の削除は、この動画を閉じたとき（別の動画を開く・画面を離れる）か次回起動時。
   */
  const handleDeleteLocalCopy = () => {
    const id = storedFileIdRef.current;
    if (id == null) return;
    scheduleLocalDelete(id);
    setLocalCopyPrompt('scheduled');
  };
  const handleCancelLocalDelete = () => {
    const id = storedFileIdRef.current;
    if (id != null) cancelLocalDelete(id);
    setLocalCopyPrompt('kept');
  };

  // ── ミニコントロール（よく使うものだけ。状態・処理はフルと同じものを使う。見た目と操作の受け口は共通部品 MiniControlBar） ──
  const onAbLoopTap = () => {
    const t = mediaRef.current?.currentTime;
    if (t === undefined) return;
    const r = abLoopStep({ a: loopStart, b: loopEnd }, t);
    setLoopStart(r.a); setLoopEnd(r.b); setIsLooping(r.looping);
  };
  const miniControlsContent = source ? (
    <MiniControlBar
      currentTime={currentTime}
      duration={duration}
      onSeek={t => {
        const el = mediaRef.current;
        if (!el || !isFinite(el.duration)) return;
        el.currentTime = t;
      }}
      playing={isPlaying}
      onTogglePlay={togglePlay}
      onStep={stepFrame}
      stepSettle={stepSettle}
      rate={fileViewMode === 'video' ? slowRate : undefined}
      onRate={fileViewMode === 'video' ? (r => applySlowRate(r as SlowRate)) : undefined}
      ab={fileViewMode === 'video' ? { a: loopStart, b: loopEnd, looping: isLooping, onTap: onAbLoopTap } : undefined}
      mirror={source.isVideo && fileViewMode === 'video' ? { on: isMirrored, onToggle: () => setIsMirrored(v => !v) } : undefined}
      onFull={() => chooseControlsMode('full')}
    />
  ) : null;

  // ── Player controls content (shared between normal and theater layout) ──
  const playerControlsContent = source ? (
    <>
      {/* 音声 / 動画 モード切替 */}
      <div className={styles.modeSwitcherRow}>
        <ModeSwitcher mode={fileViewMode} onChange={handleViewModeChange} />
        <MiniSwitchButton onClick={() => chooseControlsMode('mini')} />
      </div>

      {/* Seek bar */}
      <div className={styles.seekRow}>
        <span className={styles.timeLabel}>{formatTime(currentTime)}</span>
        <input
          type="range" min={0} max={isFinite(duration) ? duration : 100} step={0.1}
          value={currentTime} onChange={handleSeek} className={styles.seekBar}
        />
        <span className={styles.timeLabel}>{formatTime(duration)}</span>
      </div>

      {/* Row 1: Play / Step / Rate buttons */}
      <div className={styles.ctrlRow}>
        <button
          className={`${styles.playBtn} ${isPlaying ? styles.playBtnPlaying : ''}`}
          onClick={togglePlay}
        >
          {isPlaying ? '⏸' : '▶'}
        </button>
        <button
          className={styles.stepBtn}
          {...stepBtn(-1)}
          title="コマ戻し（長押し）"
        >⏮</button>
        <button
          className={styles.stepBtn}
          {...stepBtn(1)}
          title="コマ送り（長押し）"
        >⏭</button>
        {source.isVideo && fileViewMode === 'video' && (
          <button
            className={`${styles.mirrorBtn} ${isMirrored ? styles.mirrorBtnActive : ''}`}
            onClick={() => setIsMirrored(v => !v)}
            title={isMirrored ? 'ミラー解除' : 'ミラー反転'}
            aria-label="ミラー反転"
          >↔</button>
        )}
        {/* On1/On2 スタイルトグル（骨格ON時のみ） */}
        {source.isVideo && fileViewMode === 'video' && vizMode !== 'off' && (
          <div className={styles.styleToggleGroup}>
            {(['on1', 'on2'] as const).map(s => (
              <button
                key={s}
                className={`${styles.styleToggleBtn} ${salsaStyle === s ? styles.styleToggleBtnActive : ''}`}
                onClick={() => { setSalsaStyle(s); clearRoles(); }}
                title={s === 'on1' ? 'On1 (LA Style) — Count 1 でブレイク' : 'On2 (NY Style) — Count 2 でブレイク'}
              >
                {s === 'on1' ? 'On1' : 'On2'}
              </button>
            ))}
          </div>
        )}
        {/* 背が高い方をリーダーにするヒントチェックボックス */}
        {source.isVideo && fileViewMode === 'video' && vizMode !== 'off' && (
          <label className={styles.heightHintLabel}>
            <input
              type="checkbox"
              checked={heightLeaderHint}
              onChange={e => { setHeightLeaderHint(e.target.checked); clearRoles(); }}
            />
            背が高い方がリーダー
          </label>
        )}
        {/* Swap Roles ボタン（ロール判定済み時） */}
        {source.isVideo && fileViewMode === 'video' && vizMode !== 'off' && roleDetected && (
          <button
            className={styles.swapBtn}
            onClick={swapRoles}
            title="Leader/Follower を手動で入れ替え、前後5フレームをデバッグログに記録"
          >
            ⇄ Swap{annotations.length > 0 ? ` (${annotations.length})` : ''}
          </button>
        )}
        {/* Export Debug Log ボタン */}
        {source.isVideo && fileViewMode === 'video' && annotations.length > 0 && (
          <button
            className={styles.exportLogBtn}
            onClick={() => exportDebugLog(source.name)}
            title="salsa_debug_log.json をダウンロード"
          >
            ⬇ Log
          </button>
        )}
        {/* ── ポーズロガー Rec / Export ── */}
        {source.isVideo && fileViewMode === 'video' && vizMode !== 'off' && (
          <>
            <button
              className={styles.vizModeBtn}
              style={{ color: isRecording ? '#ff4444' : undefined, fontWeight: isRecording ? 'bold' : undefined }}
              onClick={() => isRecording ? stopRecording() : startRecording(
                mediaRef.current?.videoWidth,
                mediaRef.current?.videoHeight,
              )}
              title={isRecording ? `録画中 ${frameCount}f — クリックで停止` : 'ポーズデータ録画開始'}
            >
              {isRecording ? `■ ${frameCount}f` : '● REC'}
            </button>
            {frameCount > 0 && !isRecording && (
              <>
                <button
                  className={styles.vizModeBtn}
                  onClick={() => exportJson(source.name)}
                  title="salsa_raw_v2_*.json として書き出し"
                >
                  ⬇ Raw
                </button>
                <button
                  className={styles.vizModeBtn}
                  style={{ color: '#bb88ff', borderColor: '#bb88ff' }}
                  onClick={() => {
                    const rawLog = getLog(source.name);
                    if (!rawLog) return;
                    // FilePlayer のアンマウント前に新しい blob URL を作成して渡す
                    const videoFile = sourceFileRef.current;
                    const newVideoUrl = videoFile ? URL.createObjectURL(videoFile) : null;
                    navigate('/annotate', { state: { rawLog, videoUrl: newVideoUrl, videoName: source.name } });
                  }}
                  title="アノテーションツールへ移動（データ・動画を引き継ぎ）"
                >
                  → Annotate
                </button>
              </>
            )}
          </>
        )}

        {source.isVideo && fileViewMode === 'video' && (
          <div className={styles.vizModeGroup} role="group" aria-label="骨格表示モード">
            {(['off', 'full', 'salsa', 'trail'] as const).map(m => (
              <button
                key={m}
                className={`${styles.vizModeBtn} ${vizMode === m ? styles.vizModeBtnActive : ''}`}
                onClick={() => {
                  setVizMode(m);
                  // 骨格OFFにしたらロックも解除
                  if (m === 'off') { unlock(); setLockModeActive(false); }
                }}
                title={
                  m === 'off'   ? '骨格表示 OFF' :
                  m === 'full'  ? '全身表示' :
                  m === 'salsa' ? 'サルサ軸解析（傾き角度付き）' :
                                  'ステップ軌跡（足首トレイル）'
                }
              >
                {m === 'off' ? 'OFF' : m === 'full' ? '全身' : m === 'salsa' ? '軸' : '軌跡'}
              </button>
            ))}
          </div>
        )}
        {source.isVideo && fileViewMode === 'video' && (
          <>
            <button
              className={`${styles.vizModeBtn} ${roleMode === 'rule' ? styles.vizModeBtnActive : ''}`}
              style={roleMode === 'rule' ? {} : { color: 'rgba(255,255,255,0.4)' }}
              onClick={() => setRoleMode('rule')}
              title="SHR ルールベース判定"
            >
              ルールベース
            </button>
            <button
              className={`${styles.vizModeBtn} ${roleMode === 'ml_exp' ? styles.vizModeBtnActive : ''}`}
              style={roleMode === 'ml_exp'
                ? { color: '#cc88ff', borderColor: '#cc88ff', background: 'rgba(180,100,255,0.15)' }
                : { color: mlModelLoaded ? '#aa77cc' : '#554466' }}
              onClick={() => {
                if (!mlModelLoaded) return;
                setRoleMode('ml_exp');
                if (vizMode === 'off') setVizMode('full');
              }}
              title={mlModelLoaded
                ? 'あなたの学習データで判定（V2特徴量: 関節座標＋速度）'
                : 'モデル未学習 — Annotation画面でV2学習を実行してください'}
            >
              {mlModelLoaded ? '🧪 ML実験' : '🧪 ML —'}
            </button>
          </>
        )}
        {source.isVideo && fileViewMode === 'video' && vizMode !== 'off' && (
          <button
            className={
              `${styles.lockBtn} ` +
              (isLocked ? styles.lockBtnLocked : lockModeActive ? styles.lockBtnWaiting : '')
            }
            onClick={() => {
              if (isLocked || lockModeActive) {
                unlock();
                setLockModeActive(false);
              } else {
                setLockModeActive(true);
              }
            }}
            title={
              isLocked ? 'ロック解除' :
              lockModeActive ? '人物をタップして選択 / キャンセル' :
              'ターゲットロック（人物タップで固定）'
            }
            aria-label="ターゲットロック"
          >
            {isLocked ? '🔓' : lockModeActive ? '🎯…' : '🎯'}
          </button>
        )}
        {fileViewMode === 'video' && (
          <div className={styles.rateGroup}>
            {SLOW_RATES.map(r => (
              <button
                key={r}
                className={`${styles.rateBtn} ${slowRate === r ? styles.rateBtnActive : ''}`}
                onClick={() => applySlowRate(r)}
              >
                {r === 1.0 ? '1×' : `${r}×`}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Row 2: A-B Loop（動画モードのみ） */}
      {fileViewMode === 'video' && (
        <div className={styles.ctrlRow}>
          <span className={styles.ctrlLabel}>Loop</span>
          <button className={styles.loopBtn} onClick={() => markLoop('start')}>
            {loopStart !== null ? `A: ${formatTimeMs(loopStart)}` : 'A 点'}
          </button>
          <button className={styles.loopBtn} onClick={() => markLoop('end')}>
            {loopEnd !== null ? `B: ${formatTimeMs(loopEnd)}` : 'B 点'}
          </button>
          {(loopStart !== null || loopEnd !== null) && (
            <button className={styles.loopClear} onClick={clearLoop}>✕</button>
          )}
          <button
            className={`${styles.loopToggle} ${isLooping ? styles.loopToggleOn : ''}`}
            onClick={() => setIsLooping(v => !v)}
            disabled={loopStart === null || loopEnd === null}
          >
            {isLooping ? '⟳ ON' : '⟳ OFF'}
          </button>
        </div>
      )}

      {/* Row 2.5: 速度計測（A-B区間の距離から km/h を算出） */}
      {fileViewMode === 'video' && (
        <SpeedMeter loopStart={loopStart} loopEnd={loopEnd} />
      )}

      {/* Row 2.6: 回転速度計測（ThinkCentre動画のみ・サーバー側Python解析結果を利用） */}
      {fileViewMode === 'video' && (
        <RotationMeter videoId={thinkCentreVideoId} loopStart={loopStart} loopEnd={loopEnd} />
      )}

      {/* Row 3: Zoom presets（動画モード × 動画ファイルのみ） */}
      {fileViewMode === 'video' && source.isVideo && (
        <div className={styles.ctrlRow}>
          <span className={styles.ctrlLabel}>Zoom</span>
          {ZOOM_PRESETS.map(p => (
            <button key={p.id} className={styles.presetBtn} onClick={() => applyPreset(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      )}

      {/* ── BPM 計測ブロック（音声モードのみ） ── */}
      {fileViewMode === 'audio' && (() => {
        const measBpm = baseBpm ?? 0;
        const beat1Elapsed = beat1VideoTime !== null ? currentTime - beat1VideoTime : -1;
        const secsPerBar = measBpm > 0 ? 8 * 60 / measBpm : 0;
        const nextBeat1 = (beat1VideoTime !== null && secsPerBar > 0)
          ? beat1VideoTime + (Math.floor(Math.max(0, beat1Elapsed / secsPerBar)) + 1) * secsPerBar
          : null;
        const SUB_BEATS = ['1','and','2','and','3','and','4','and','5','and','6','and','7','and','8','and'];
        // activeSub: 0–15, which sub-beat is currently playing. -1 = unknown
        const activeSub = (beat1VideoTime !== null && measBpm > 0)
          ? Math.floor((currentTime - beat1VideoTime) * measBpm / 30) % 16
          : -1;
        const handleBpmTap = () => {
          if (!firstTapSet) setBeat1VideoTime(currentTime);
          handleTap();
        };
        return (
          <div className={styles.bpmMeasureBlock}>
            <span className={styles.bpmMeasureLabel}>BPM 計測</span>

            {/* SlowRate buttons */}
            <div className={styles.rateGroup}>
              {SLOW_RATES.map(r => (
                <button key={r}
                  className={`${styles.rateBtn} ${slowRate === r ? styles.rateBtnActive : ''}`}
                  onClick={() => applySlowRate(r)}>
                  {r === 1.0 ? '1×' : `${r}×`}
                </button>
              ))}
            </div>

            {/* Beat display 1and2and...8and */}
            <div className={styles.beatDots}>
              {SUB_BEATS.map((label, i) => {
                const isBeat = i % 2 === 0;
                const beatNum = Math.floor(i / 2);
                const isAccent = isBeat && (beatNum === 0 || beatNum === 4);
                const isActive = i === activeSub;
                return (
                  <div key={i} className={[
                    isBeat ? styles.beatDot : styles.beatDotAnd,
                    isActive && isAccent ? styles.beatDotAccent : '',
                    isActive && !isAccent && isBeat ? styles.beatDotCurrent : '',
                    isActive && !isBeat ? styles.beatDotAndActive : '',
                  ].filter(Boolean).join(' ')}>
                    {label}
                  </div>
                );
              })}
            </div>

            {/* Beat 1 timestamps */}
            {beat1VideoTime !== null && measBpm > 0 && (
              <div className={styles.beat1Info}>
                <span>Beat 1: {fmtBeatTime(beat1VideoTime)}</span>
                {nextBeat1 !== null && <span>→ 次: {fmtBeatTime(nextBeat1)}</span>}
              </div>
            )}

            {/* 2-tap button */}
            <button
              className={`${styles.measureBtn} ${(isPressing || firstTapSet) ? styles.measureBtnActive : ''}`}
              onClick={handleBpmTap}
            >
              {!firstTapSet ? '「1」でタップ' : `${(elapsedMs / 1000).toFixed(1)} s — 「次の1」でタップ`}
            </button>

            {baseBpm !== null && (
              <div className={styles.bpmResult}>
                <button
                  className={styles.bpmAdjBtn}
                  onClick={() => { const n = Math.max(1, baseBpm - 1); setBaseBpm(n); onBpmChange(n); }}
                >−</button>
                <span className={styles.bpmResultValue}>{baseBpm}</span>
                <button
                  className={styles.bpmAdjBtn}
                  onClick={() => { const n = baseBpm + 1; setBaseBpm(n); onBpmChange(n); }}
                >＋</button>
                <span className={styles.bpmResultUnit}>BPM 基準</span>
                {bpm !== baseBpm && (
                  <span className={styles.bpmRateTag}>×{(bpm / baseBpm).toFixed(2)}</span>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* BPM slider */}
      <div className={styles.bpmRow}>
        <span className={styles.bpmLabel}>
          BPM
          {fileViewMode === 'video' && (
            <span className={styles.rateHint}> ×{(slowRate * (baseBpm ? sliderBpm / baseBpm : 1)).toFixed(2)}</span>
          )}
        </span>
        <input
          type="range" min={60} max={220} step={1} value={sliderBpm}
          onChange={e => setSliderBpm(Number(e.target.value))}
          onPointerUp={e => commitBpm(Number((e.target as HTMLInputElement).value))}
          onTouchEnd={e => commitBpm(Number((e.target as HTMLInputElement).value))}
          onKeyUp={e => commitBpm(Number((e.target as HTMLInputElement).value))}
          className={styles.bpmSlider}
        />
        <span className={styles.bpmValue}>{sliderBpm}</span>
      </div>

      {/* Volume row */}
      <div className={styles.bpmRow}>
        <button
          className={styles.muteBtn}
          onClick={() => setIsMuted(v => !v)}
          title={isMuted ? 'ミュート解除' : 'ミュート'}
        >
          {isMuted || volume === 0 ? '🔇' : volume < 0.5 ? '🔉' : '🔊'}
        </button>
        <input
          type="range" min={0} max={1} step={0.01} value={isMuted ? 0 : volume}
          onChange={e => { setIsMuted(false); setVolume(Number(e.target.value)); }}
          className={styles.bpmSlider}
        />
        <span className={styles.bpmValue}>{isMuted ? 0 : Math.round(volume * 100)}%</span>
      </div>

      {/* ファイルサイズ表示（アップロード可否・エラー診断用） */}
      {sourceFileRef.current && (
        <p className={styles.fileSizeInfo}>📦 動画サイズ: {fmtBytes(sourceFileRef.current.size)}</p>
      )}

      {/* Google Drive バックアップ（ローカルファイルのみ） */}
      {sourceFileRef.current && (
        <div className={styles.uploadSection}>
          {uploadStatus === 'idle' || uploadStatus === 'error' ? (
            <>
              <button
                className={styles.uploadBtn}
                onClick={handleUpload}
              >
                ☁ Google Drive にバックアップ
              </button>
              {uploadStatus === 'error' && (
                <p className={styles.uploadError}>{uploadError}</p>
              )}
            </>
          ) : uploadStatus === 'done' ? (
            <div className={styles.uploadDoneWrap}>
              <p className={styles.uploadSuccess}>
                ✅ Google ドライブに保存しました。端末の空き容量を増やすために、写真アプリから元の動画を削除しても大丈夫です。
              </p>
              {uploadedFileId && (
                <button
                  className={styles.shareBtn}
                  onClick={() => handleShare(uploadedFileId)}
                  disabled={sharingId === uploadedFileId}
                  aria-label="共有"
                >
                  {sharingId === uploadedFileId ? '…' : '⬆ 共有する'}
                </button>
              )}
            </div>
          ) : (
            <div className={styles.uploadProgressWrap}>
              <div className={styles.uploadProgressBar}>
                <div
                  className={styles.uploadProgressFill}
                  style={{ width: `${uploadStats?.percent ?? 0}%` }}
                />
              </div>
              {uploadStatus === 'authing' && (
                <span className={styles.uploadProgressLabel}>認証中…</span>
              )}
              {uploadStatus === 'folder' && (
                <span className={styles.uploadProgressLabel}>フォルダ確認中…</span>
              )}
              {uploadStatus === 'uploading' && uploadStats && (
                <div className={styles.uploadStatsRow}>
                  <span className={styles.uploadPct}>{uploadStats.percent}%</span>
                  <span className={styles.uploadDetail}>
                    {fmtBytes(uploadStats.loaded)} / {fmtBytes(uploadStats.total)}
                  </span>
                  {uploadStats.speedBps > 0 && (
                    <span className={styles.uploadSpeed}>{fmtSpeed(uploadStats.speedBps)}</span>
                  )}
                  {uploadStats.etaSec > 0 && (
                    <span className={styles.uploadEta}>{fmtEta(uploadStats.etaSec)}</span>
                  )}
                </div>
              )}
              {uploadStatus === 'uploading' && !uploadStats && (
                <span className={styles.uploadProgressLabel}>アップロード開始中…</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* ThinkCentre 自宅サーバーに保存（ローカルファイルのみ） */}
      {sourceFileRef.current && HOME_SERVER_URL && (
        <div className={styles.uploadSection}>
          {homeUploadStatus === 'idle' || homeUploadStatus === 'error' ? (
            <>
              <button
                className={styles.uploadBtn}
                onClick={handleHomeServerUpload}
              >
                🏠 ThinkCentre に保存
              </button>
              {homeUploadStatus === 'error' && (
                <p className={styles.uploadError}>{homeUploadError}</p>
              )}
            </>
          ) : homeUploadStatus === 'done' ? (
            <div className={styles.uploadDoneWrap}>
              <p className={styles.uploadSuccess}>
                ✅ ThinkCentre に保存しました。変換が完了すると Home タブから再生できます。
              </p>
              {localCopyPrompt === 'ask' && (
                <div className={styles.confirmBox}>
                  <p className={styles.confirmText}>
                    アプリ内に保存した動画（{fmtBytes(sourceFileRef.current.size)}）を消しますか？
                  </p>
                  <div className={styles.confirmBtns}>
                    <button
                      className={styles.confirmYes}
                      onClick={handleDeleteLocalCopy}
                    >
                      Yes
                    </button>
                    <button
                      className={styles.confirmNo}
                      onClick={() => setLocalCopyPrompt('kept')}
                    >
                      No
                    </button>
                  </div>
                </div>
              )}
              {localCopyPrompt === 'scheduled' && (
                <div className={styles.confirmBox}>
                  <p className={styles.confirmResult}>
                    🗑 この動画を閉じたら（別の動画を開く・画面を離れる・次回起動時）、アプリ内の動画を消します。
                    今の再生はこのまま続けられます。写真アプリの元の動画はそのまま残っています（このアプリからは消せません。要らなければ写真アプリで削除できます）。
                  </p>
                  <div className={styles.confirmBtns}>
                    <button className={styles.confirmNo} onClick={handleCancelLocalDelete}>
                      消すのをやめる
                    </button>
                  </div>
                </div>
              )}
              {shouldShowPhotoDelete({ isIos: IS_IOS_DEVICE, uploadDone: true }) && (
                <div className={styles.confirmBox}>
                  <div className={styles.confirmBtns}>
                    <button
                      className={styles.confirmYes}
                      onClick={() => { window.location.href = buildShortcutUrl(window.location.href); }}
                    >
                      📷 写真アプリの元動画を消す
                    </button>
                    <button
                      className={styles.confirmNo}
                      aria-expanded={photoHelpOpen}
                      onClick={() => setPhotoHelpOpen(v => !v)}
                    >
                      {photoHelpOpen ? '設定の案内を閉じる' : '最初に 1 回だけ設定'}
                    </button>
                  </div>
                  <p className={styles.confirmResult} style={isPhotoTargetStale(homeUploadDoneAt, Date.now()) ? { fontWeight: 700 } : undefined}>
                    {isPhotoTargetStale(homeUploadDoneAt, Date.now()) ? `⚠ ${PHOTO_STALE_NOTE} ` : ''}{PHOTO_NOTE}
                  </p>
                  {photoHelpOpen && (
                    <div className={styles.confirmResult}>
                      <ol style={{ margin: '0.3rem 0', paddingLeft: '1.2rem' }}>
                        {PHOTO_SETUP_STEPS.map(s => <li key={s}>{s}</li>)}
                      </ol>
                      <button
                        className={styles.confirmNo}
                        onClick={() => { savePhotoSetupDone(true); setPhotoHelpOpen(false); }}
                      >
                        設定済み（案内をたたむ）
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className={styles.uploadProgressWrap}>
              <div className={styles.uploadProgressBar}>
                <div
                  className={styles.uploadProgressFill}
                  style={{ width: `${homeUploadStats?.percent ?? 0}%` }}
                />
              </div>
              {homeUploadStats && homeUploadStats.resumedBytes > 0 && (
                <span className={styles.uploadProgressLabel}>前回の続きから（{fmtBytes(homeUploadStats.resumedBytes)} 送信済み）</span>
              )}
              {homeUploadStats?.state === 'waiting-network' && (
                <span className={styles.uploadProgressLabel}>📶 電波待ち…戻ったら自動で続けます</span>
              )}
              {homeUploadStats?.state === 'retrying' && (
                <span className={styles.uploadProgressLabel}>通信が不安定です。少し待ってから送り直します…</span>
              )}
              {homeUploadStats?.state === 'confirming' && (
                <span className={styles.uploadProgressLabel}>確認待ち（届いたかサーバーに確かめています）</span>
              )}
              {homeUploadStats ? (
                <div className={styles.uploadStatsRow}>
                  <span className={styles.uploadPct}>{homeUploadStats.percent}%</span>
                  <span className={styles.uploadDetail}>
                    {fmtBytes(homeUploadStats.loaded)} / {fmtBytes(homeUploadStats.total)}
                  </span>
                  {homeUploadStats.speedBps > 0 && (
                    <span className={styles.uploadSpeed}>{fmtSpeed(homeUploadStats.speedBps)}</span>
                  )}
                  {homeUploadStats.etaSec > 0 && (
                    <span className={styles.uploadEta}>{fmtEta(homeUploadStats.etaSec)}</span>
                  )}
                </div>
              ) : (
                <span className={styles.uploadProgressLabel}>アップロード開始中…</span>
              )}
              <button className={styles.confirmNo} onClick={() => uploadAbortRef.current?.abort()}>
                中断（あとで続きから送れます）
              </button>
            </div>
          )}
        </div>
      )}
    </>
  ) : null;

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className={styles.wrapper}>

      {/* クリップボードコピー時のトースト（PC フォールバック） */}
      {shareToast && (
        <div className={styles.toast}>{shareToast}</div>
      )}

      {/* ── Player section (video + controls) ── */}
      {source && (
        <div
          ref={playerSectionRef}
          className={playerSize === 'theater' ? styles.sectionTheater : styles.sectionNormal}
        >
          {/* Theater / fullscreen top bar */}
          {isExpanded && (
            <div className={[styles.theaterBar, !controlsVisible ? styles.theaterBarHidden : ''].filter(Boolean).join(' ')}>
              <span className={styles.theaterBarTitle}>{source.name}</span>
              <div className={styles.theaterBarBtns}>
                <button
                  className={styles.theaterBarBtn}
                  onClick={isFullscreen ? exitFullscreen : enterFullscreen}
                  title={isFullscreen ? '全画面解除' : '全画面'}
                >{isFullscreen ? '⊠' : '⛶'}</button>
                {isTheater && !isFullscreen && (
                  <button
                    className={styles.theaterBarBtn}
                    onClick={() => setPlayerSize('normal')}
                    title="閉じる"
                  >✕</button>
                )}
              </div>
            </div>
          )}

          {/* Video element */}
          <div className={[
            source.isVideo
              ? (isExpanded ? styles.theaterVideoArea : styles.videoContainer)
              : styles.audioOnlyWrap,
            // 携帯の横向き + ミニ: 動画の高さを抑えて、動画とミニの帯が 1 画面に収まるようにする（CSS の media query で効く）
            source.isVideo && !isExpanded && controlsMode === 'mini' ? [styles.videoContainerMiniLand, styles.videoContainerMiniPort].join(' ') : '',
          ].filter(Boolean).join(' ')}
          style={source.isVideo && !isExpanded && controlsMode === 'mini' && videoAspect ? { aspectRatio: String(videoAspect) } : undefined}>
            <video
              ref={mediaRef}
              src={source.isHls ? undefined : source.url}
              className={styles.videoEl}
              style={{
                transform: source.isVideo
                  ? `${isMirrored ? 'scaleX(-1) ' : ''}scale(${zoom.scale}) translate(${zoom.x / zoom.scale}px, ${zoom.y / zoom.scale}px)`
                  : undefined,
              }}
              onPlay={() => setIsPlaying(true)}
              onPause={() => { if (!pseudoPlayingRef.current) setIsPlaying(false); }}
              onTimeUpdate={handleTimeUpdate}
              onError={() => {
                brokenRef.current = true; setIsPlaying(false);
                // 端末内コピー（blob）が無効になったら、真っ黒のまま無言にしない
                if (!source.isHls && source.url.startsWith('blob:')) {
                  setLocalPlayError(homeUploadStatus === 'done'
                    ? 'アプリ内のコピーは消えました。Home から ThinkCentre 版を開いてください。'
                    : '動画を再生できません。アプリ内のコピーが消えた場合は、Home から ThinkCentre 版を開いてください。');
                }
              }}
              onLoadedMetadata={() => {
                setLocalPlayError('');
                brokenRef.current = false;
                setDuration(mediaRef.current?.duration ?? 0);
                if (mediaRef.current) mediaRef.current.playbackRate = slowRate;
                const vw = mediaRef.current?.videoWidth ?? 0, vh = mediaRef.current?.videoHeight ?? 0;
                if (vw > 0 && vh > 0) setVideoAspect(vw / vh);
              }}
              // iPhone の内蔵 HLS は loadedmetadata の時点で videoWidth/Height が 0 のことがあり、寸法は後の resize で来る
              onResize={() => {
                const vw = mediaRef.current?.videoWidth ?? 0, vh = mediaRef.current?.videoHeight ?? 0;
                if (vw > 0 && vh > 0) setVideoAspect(vw / vh);
              }}
              onEnded={() => {
                if (pseudoPlayingRef.current) {
                  stopPseudoCycle();
                  setIsPlaying(false);
                  if (mediaRef.current) mediaRef.current.currentTime = 0;
                } else {
                  const el = mediaRef.current;
                  if (el) { el.currentTime = 0; el.play().catch(() => {}); }
                }
              }}
              playsInline
              controls={false}
            />
            {localPlayError && (
              <div className={styles.loadOverlay} role="alert">
                <span className={styles.loadLabel}>{localPlayError}</span>
              </div>
            )}
            {loadProgress && (
              <div className={styles.loadOverlay} role="status" aria-live="polite">
                <span className={styles.loadLabel}>{loadLabel(loadProgress.percent, loadProgress.eta, loadProgress.elapsed)}</span>
                {loadProgress.percent !== null && (
                  <span className={styles.loadBar}><span className={styles.loadBarFill} style={{ width: `${loadProgress.percent}%` }} /></span>
                )}
              </div>
            )}
            {source.isVideo && (
              <>
                <canvas
                  ref={canvasRef}
                  className={styles.poseCanvas}
                  style={{
                    transform: `${isMirrored ? 'scaleX(-1) ' : ''}scale(${zoom.scale}) translate(${zoom.x / zoom.scale}px, ${zoom.y / zoom.scale}px)`,
                    display: vizMode !== 'off' ? 'block' : 'none',
                  }}
                />
                {roleMode === 'ml_exp' && mlResult && (
                  <div style={{
                    position: 'absolute', top: 6, right: 6,
                    background: 'rgba(0,0,0,0.82)',
                    border: '1px solid #cc88ff',
                    borderRadius: 6, padding: '3px 8px',
                    fontSize: 11, fontFamily: 'monospace',
                    color: '#cc88ff',
                    pointerEvents: 'none', zIndex: 10,
                  }}>
                    🧪 L=S{mlResult.leaderSlot} {Math.round(mlResult.prob * 100)}%
                  </div>
                )}
                <div
                  className={styles.videoOverlay}
                  onPointerDown={onOverlayPointerDown}
                  onPointerMove={onOverlayPointerMove}
                  onPointerUp={onOverlayPointerUp}
                  onPointerCancel={onOverlayPointerUp}
                  onClick={handleOverlayClick}
                  style={{ cursor: lockModeActive && vizMode !== 'off' && !isLocked ? 'crosshair' : 'pointer' }}
                />
                {/* 一時停止中のコマ送りオーバーレイボタン */}
                {!isPlaying && fileViewMode === 'video' && (
                  <>
                    <button
                      className={`${styles.stepOverlayBtn} ${styles.stepOverlayBtnLeft}`}
                      {...stepOverlayBtn(-1)}
                      title="コマ戻し（長押し）"
                    >◀</button>
                    <button
                      className={`${styles.stepOverlayBtn} ${styles.stepOverlayBtnRight}`}
                      {...stepOverlayBtn(1)}
                      title="コマ送り（長押し）"
                    >▶</button>
                  </>
                )}
                {debugInfo && vizMode !== 'off' && (
                  <div className={styles.debugPanel}>
                    {/* ── スロット状態（シンプル表示）── */}
                    {debugInfo.slots.map(sl => (
                      <div key={sl.slotIdx} className={styles.debugRow}>
                        <span className={styles.debugSlot}
                          style={{ color: sl.role === 'leader' ? '#4af' : sl.role === 'follower' ? '#f4a' : '#aaa' }}>
                          S{sl.slotIdx}:{sl.role ? sl.role[0].toUpperCase() : '?'}
                        </span>
                        <span className={styles.debugVal}
                          style={{ color: sl.lockSource === 'face' ? '#0f0' : sl.lockSource === 'shr' ? '#4af' : '#888' }}>
                          [{sl.lockSource ?? '-'}]
                        </span>
                        <span className={styles.debugVal}
                          style={{ color: '#ff8' }}>
                          ps:{sl.profileScore.toFixed(3)}
                        </span>
                        <span className={styles.debugVal}
                          style={{ color: sl.isDetected ? '#4f4' : '#f44' }}>
                          {sl.isDetected ? 'det' : 'occ'}
                        </span>
                        <span className={styles.debugVal}>{sl.frontalN}f</span>
                      </div>
                    ))}
                    {/* ── グローバル状態 ── */}
                    <div className={styles.debugRow}>
                      <span className={styles.debugVal}
                        style={{ color: debugInfo.faceReady ? '#0f0' : '#fa4' }}>
                        face:{debugInfo.faceReady ? 'READY' : 'loading'}
                      </span>
                      {debugInfo.faceSuspending && (
                        <span className={styles.debugVal} style={{ color: '#fa4' }}>SHR-WAIT</span>
                      )}
                      {debugInfo.faceLocked && (
                        <span className={styles.debugVal} style={{ color: '#0f0' }}>FACE-LOCK</span>
                      )}
                      {debugInfo.genderLocked && !debugInfo.faceLocked && (
                        <span className={styles.debugVal} style={{ color: '#4af' }}>SHR-LOCK</span>
                      )}
                      {debugInfo.manualLocked && (
                        <span className={styles.debugVal} style={{ color: '#f44' }}>MANUAL-LOCK</span>
                      )}
                      {!debugInfo.profileComplete && (
                        <span className={styles.debugVal} style={{ color: '#888' }}>profiling…</span>
                      )}
                      {debugInfo.isOccluded && (
                        <span className={styles.debugVal} style={{ color: '#fa4' }}>OCC</span>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Controls — theater overlay or normal card */}
          {isExpanded ? (
            <div
              className={[
                styles.theaterControls,
                !controlsVisible ? styles.theaterControlsHidden : '',
                controlsMode === 'mini' ? styles.theaterControlsMini : '',
              ].filter(Boolean).join(' ')}
              onPointerDown={resetHideTimer}
            >
              {controlsMode === 'mini' ? miniControlsContent : playerControlsContent}
            </div>
          ) : (
            <div className={styles.playerWrap}>
              {/* Header */}
              <div className={styles.playerHeader}>
                <button className={styles.homeBtn} onClick={goHome} title="ファイル選択に戻る">⌂</button>
                <p className={styles.fileName} title={source.name}>{source.name}</p>
                <div className={styles.sizeButtons}>
                  {thinkCentreVideoId && source.isHls && (
                    <button
                      className={styles.sizeBtn}
                      title="この動画へのリンクを共有"
                      onClick={async () => {
                        const r = await shareVideoLink(videoShareUrl(thinkCentreVideoId), source.name);
                        if (r === 'copied' || r === 'failed') {
                          setLinkToast(r === 'copied' ? 'コピーしました' : '共有できませんでした');
                          setTimeout(() => setLinkToast(""), 2500);
                        }
                      }}
                    >🔗{linkToast && <span role="status"> {linkToast}</span>}</button>
                  )}
                  <button
                    className={`${styles.sizeBtn} ${isTheater ? styles.sizeBtnActive : ''}`}
                    onClick={() => setPlayerSize(s => s === 'theater' ? 'normal' : 'theater')}
                    title="ブラウザ最大化"
                  >⊞</button>
                  <button
                    className={styles.sizeBtn}
                    onClick={isFullscreen ? exitFullscreen : enterFullscreen}
                    title={isFullscreen ? '全画面解除' : '全画面'}
                  >{isFullscreen ? '⊠' : '⛶'}</button>
                </div>
              </div>
              {controlsMode === 'mini' ? miniControlsContent : playerControlsContent}
            </div>
          )}
        </div>
      )}

      {/* ── 修正アノテーション一覧（クリックでシーク） */}
      {fileViewMode === 'video' && annotations.length > 0 && (
        <div className={styles.annotationBar}>
          <span className={styles.annotationBarLabel}>修正済み:</span>
          {annotations.map((a, i) => (
            <button
              key={i}
              className={styles.annotationDot}
              onClick={() => { const el = mediaRef.current; if (el) el.currentTime = a.videoTime; }}
              title={`修正 #${i + 1} @ ${formatTime(a.videoTime)} — クリックでジャンプ`}
            >
              {formatTime(a.videoTime)}
            </button>
          ))}
        </div>
      )}

      {/* ── ロール同期エラー通知 */}
      {syncError && (
        <div className={styles.syncErrorNotice}>
          ⚠ 解析エラー：同期が取れていません（LeaderとFollowerが同方向に移動しています）
          <button className={styles.syncErrorDismiss} onClick={clearRoles}>リセット</button>
        </div>
      )}

      {/* ── Sequence View（動画読み込み後は常時表示、動画モードのみ） */}
      {/* ミニ中は出さない（骨格 OFF では空で場所をとるだけ。検出済みイベントは消さず、フルに戻せば出る） */}
      {source?.isVideo && fileViewMode === 'video' && controlsMode !== 'mini' && (
        <SequenceView
          events={sequence}
          duration={duration}
          currentTime={currentTime}
          onClear={clearSequence}
          onSeek={time => {
            const el = mediaRef.current;
            if (!el) return;
            el.currentTime = time;
          }}
          isAnalyzing={vizMode !== 'off'}
        />
      )}

      {/* ── File selection UI ── */}
      {!source && (
        <div className={styles.selectWrap}>
          <div className={styles.subTabs}>
            <button
              className={`${styles.subTab} ${subTab === 'local' ? styles.subTabActive : ''}`}
              onClick={() => setSubTab('local')}
            >📂 ローカル</button>
            <button
              className={`${styles.subTab} ${subTab === 'drive' ? styles.subTabActive : ''}`}
              onClick={() => setSubTab('drive')}
            >☁ Google Drive</button>
          </div>

          {subTab === 'local' ? (
            <div className={styles.localWrap}>
              <div
                className={styles.dropZone}
                onDrop={handleDrop} onDragOver={e => e.preventDefault()}
                onClick={() => fileInputRef.current?.click()}
                role="button" tabIndex={0}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
              >
                <input
                  ref={fileInputRef} type="file" accept="video/*,audio/*"
                  className={styles.fileInputHidden}
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) handleFileSelect(f);
                    e.target.value = '';
                  }}
                />
                <p className={styles.dropIcon}>🎵</p>
                <p className={styles.dropText}>クリックまたはドラッグ&ドロップ</p>
                <p className={styles.dropHint}>MP3・MP4・WAV・M4A・OGG / カメラで録画も可</p>
                {isSaving && <p className={styles.savingMsg}>保存中…</p>}
              </div>

              {pendingUpload && pendingStored && (
                <div className={styles.savedSection}>
                  <p className={styles.savedLabel}>
                    未完了のアップロードがあります（{pendingUpload.name}・{fmtBytes(pendingUpload.size)}）
                  </p>
                  <button className={styles.uploadBtn} onClick={resumePendingUpload}>
                    🏠 続きを送る
                  </button>
                </div>
              )}

              {storedFiles.length > 0 && (
                <div className={styles.savedSection}>
                  <p className={styles.savedLabel}>保存済みファイル</p>
                  <ul className={styles.fileList}>
                    {storedFiles.map(sf => (
                      <li key={sf.id}>
                        <button className={styles.fileItem} onClick={() => handleStoredFileOpen(sf)}>
                          <span className={styles.fileIcon}>{sf.mimeType.startsWith('video/') ? '🎬' : '🎵'}</span>
                          <span className={styles.fileItemName}>{sf.name}</span>
                          <span className={styles.fileDate}>
                            {new Date(sf.savedAt).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          </span>
                          <button
                            className={styles.deleteBtn}
                            onClick={e => handleStoredFileDelete(sf.id, e)}
                            title="削除"
                          >✕</button>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

          ) : (
            <div className={styles.driveWrap}>
              {!token ? (
                <div className={styles.driveAuth}>
                  <p className={styles.driveAuthDesc}>
                    Google ドライブ内の音楽・動画ファイルを再生できます。
                  </p>
                  <button className={styles.googleBtn} onClick={handleDriveAuth} disabled={isLoadingAuth}>
                    {isLoadingAuth ? '認証中…' : '🔑 Google でサインイン'}
                  </button>
                  {driveError && <p className={styles.errorMsg}>{driveError}</p>}
                </div>
              ) : (
                <>
                  <div className={styles.driveTopRow}>
                    <form onSubmit={handleDriveSearch} className={styles.driveSearchForm}>
                      <input
                        type="text" value={driveQuery} onChange={e => setDriveQuery(e.target.value)}
                        placeholder="ファイル名で検索…" className={styles.driveSearchInput}
                      />
                      <button type="submit" className={styles.driveSearchBtn} disabled={isLoadingFiles}>🔍</button>
                    </form>
                    <button className={styles.signOutBtn} onClick={handleSignOut}>サインアウト</button>
                  </div>
                  {driveError && <p className={styles.errorMsg}>{driveError}</p>}
                  {isLoadingFile ? (
                    <div className={styles.progressWrap}>
                      <div
                        className={styles.progressBar}
                        style={{ width: `${downloadProgress ?? 0}%` }}
                      />
                      <span className={styles.progressLabel}>
                        {downloadProgress !== null ? `${downloadProgress}%` : '読み込み中…'}
                      </span>
                    </div>
                  ) : isLoadingFiles ? (
                    <p className={styles.statusMsg}>読み込み中…</p>
                  ) : driveFiles.length === 0 ? (
                    <p className={styles.statusMsg}>音楽・動画ファイルが見つかりません</p>
                  ) : (
                    <ul className={styles.fileList}>
                      {driveFiles.map(f => (
                        <li key={f.id} className={styles.driveFileRow}>
                          <button className={styles.fileItem} onClick={() => handleDriveFileSelect(f)}>
                            <span className={styles.fileIcon}>{f.mimeType.startsWith('video/') ? '🎬' : '🎵'}</span>
                            <span className={styles.fileItemName}>{f.name}</span>
                            <span className={styles.fileSize}>{formatSize(f.size)}</span>
                          </button>
                          <button
                            className={styles.driveShareBtn}
                            onClick={() => handleShare(f.id)}
                            disabled={sharingId === f.id}
                            aria-label="共有"
                            title="共有"
                          >
                            {sharingId === f.id ? '…' : '⬆'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

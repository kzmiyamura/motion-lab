import { useEffect, useState, lazy, Suspense } from 'react';
import { useAudioEngine } from './hooks/useAudioEngine';
import { useUrlAnalysis } from './hooks/useUrlAnalysis';
import { ControlPanel } from './components/ControlPanel';
import { RhythmMachine } from './components/RhythmMachine';
import { ClaveBeatGrid } from './components/ClaveBeatGrid';
import { ClavePatternSelector } from './components/ClavePatternSelector';
import { FlipIndicator } from './components/FlipIndicator';
import { SamplesStatus } from './components/SamplesStatus';
import { InstallPrompt } from './components/InstallPrompt';
import { UpdateToast } from './components/UpdateToast';
import { YouTubeControl } from './components/YouTubeControl';
import { FilePlayer } from './components/FilePlayer';
import { StudioPlayer } from './components/StudioPlayer';
import { HomeServerLibrary } from './components/HomeServerLibrary';
import { ROUTINE_EVENT } from './engine/routineBus';
import { getHomeServerVideo, resolveHomeServerUrl } from './engine/homeServer';
import { parseVideoParam, withoutVideoParam } from './engine/videoLink';
import { initialTabForPhotoResult } from './engine/photoShortcut';
import styles from './App.module.css';

// three/R3F は重いので遅延ロード（メインバンドルに含めない）
const SalsaStage3D = lazy(() => import('./components/SalsaStage3D'));

function App() {
  const {
    isPlaying, bpm, setBpm,
    masterVolume, setMasterVolume,
    currentBeat,
    selectedPattern, handlePatternSelect,
    flipPending, flipTarget, requestFlip,
    randomFlipMode, setRandomFlipMode,
    mutedTracks, toggleTrackMute,
    congaMuted,   toggleCongaMute,
    cowbellMuted, toggleCowbellMute,
    bongoMuted,   toggleBongoMute,
    guiraMuted,   toggleGuiraMute,
    backgroundPlay, setBackgroundPlay,
    loudness, setLoudness,
    genre, setGenre,
    bachataComplexity, setBachataComplexity,
    bachataSection, setBachataSection,
    samplesReady, samplesOffline,
    start, stop,
    loadAudioFile,
    reverbType, setReverb, isReverbLoading,
    reverbWetLevel, setReverbWetLevel,
  } = useAudioEngine();

  const { bpm: urlBpm, youtubeId: urlVid } = useUrlAnalysis();
  // 写真のショートカットが見つからず戻ってきた（?photoShortcut=error）なら Files タブから始める。
  // FilePlayer の effect がクエリを消す前に読む必要があるので、初期化子で読む
  const [mainTab, setMainTab] = useState<'youtube' | 'files' | 'rhythm' | 'studio' | 'homeserver' | '3d'>(
    () => initialTabForPhotoResult(window.location.search, 'youtube'),
  );
  const [homeVideoToPlay, setHomeVideoToPlay] = useState<{ id: string; name: string; url: string } | null>(null);
  const [ytViewMode, setYtViewMode] = useState<'audio' | 'video'>('video');

  // 動画への直接リンク（?video=<id>）: Home に切り替えて取得 → あれば再生画面で開く（再生は押すまでしない）。
  // 無い・消された・まだ使えないときは「動画が見つかりません」を出して一覧のまま。開いたら URL から ?video を消す
  const [linkNotice, setLinkNotice] = useState('');
  useEffect(() => {
    const id = parseVideoParam(window.location.search);
    if (!id) return;
    const base = (import.meta.env.VITE_HOME_SERVER_URL ?? '') as string;
    setMainTab('homeserver');
    history.replaceState(history.state, '', withoutVideoParam(window.location.pathname, window.location.search, window.location.hash));
    const fail = (msg: string) => { setLinkNotice(msg); setTimeout(() => setLinkNotice(''), 5000); };
    if (!base) { fail('動画が見つかりません'); return; }
    getHomeServerVideo(base, id).then(v => {
      const src = v && v.status === 'ready' ? resolveHomeServerUrl(base, v.hlsUrl) : null;
      if (!v) fail('動画が見つかりません');
      else if (!src) fail('この動画はまだ再生できません（変換中またはエラー）');
      else { setHomeVideoToPlay({ id: v.id, name: v.title, url: src }); setMainTab('files'); }
    }).catch(() => fail('動画を取得できませんでした。通信を確認してください'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (urlBpm !== null) setBpm(urlBpm);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 解析レポートの「3Dで再現」→ 3D タブへ移る（読み込みは SalsaStage3D 側）
  useEffect(() => {
    const go = () => setMainTab('3d');
    window.addEventListener(ROUTINE_EVENT, go);
    return () => window.removeEventListener(ROUTINE_EVENT, go);
  }, []);

  return (
    <>
    <UpdateToast />
    <main className={styles.main}>
      <header className={styles.header}>
        <h1 className={styles.title}>MotionLab</h1>
        <p className={styles.subtitle}>High-Precision Dance Training & Motion Analysis</p>

        {/* ── メインタブ ── */}
        <div className={styles.mainTabs}>
          <button
            className={`${styles.mainTabBtn} ${mainTab === 'youtube' ? styles.mainTabBtnActive : ''}`}
            onClick={() => setMainTab('youtube')}
          >
            ▶ YouTube
          </button>
          <button
            className={`${styles.mainTabBtn} ${mainTab === 'files' ? styles.mainTabBtnActive : ''}`}
            onClick={() => setMainTab('files')}
          >
            📂 Files
          </button>
          <button
            className={`${styles.mainTabBtn} ${mainTab === 'rhythm' ? styles.mainTabBtnActive : ''}`}
            onClick={() => setMainTab('rhythm')}
          >
            🥁 Rhythm
          </button>
          <button
            className={`${styles.mainTabBtn} ${mainTab === 'studio' ? styles.mainTabBtnActive : ''}`}
            onClick={() => setMainTab('studio')}
          >
            🎬 Studio
          </button>
          <button
            className={`${styles.mainTabBtn} ${mainTab === 'homeserver' ? styles.mainTabBtnActive : ''}`}
            onClick={() => setMainTab('homeserver')}
          >
            🏠 Home
          </button>
          <button
            className={`${styles.mainTabBtn} ${mainTab === '3d' ? styles.mainTabBtnActive : ''}`}
            onClick={() => setMainTab('3d')}
          >
            🕺 3D
          </button>
        </div>
      </header>

      {linkNotice && (
        <div role="alert" data-testid="link-notice" style={{ margin: '8px 16px', padding: '10px 14px', borderRadius: 8, background: 'rgba(200,60,60,0.18)', border: '1px solid rgba(200,60,60,0.5)', fontSize: '0.85rem' }}>
          {linkNotice}
        </div>
      )}

      <InstallPrompt />
      <SamplesStatus samplesReady={samplesReady} samplesOffline={samplesOffline} />

      {/* ── YouTube タブ（常時マウント：display:none で同時再生維持） ── */}
      <div className={mainTab === 'youtube' ? styles.tabPanel : styles.tabPanelHidden}>
        <section className={styles.section}>
          <YouTubeControl
            bpm={bpm}
            onBpmChange={setBpm}
            initialVideoId={urlVid}
            initialBpm={urlBpm}
            viewMode={ytViewMode}
            onViewModeChange={setYtViewMode}
          />
        </section>
      </div>

      {/* ── Files タブ ── */}
      <div className={mainTab === 'files' ? styles.tabPanel : styles.tabPanelHidden}>
        <section className={styles.section}>
          <FilePlayer
            bpm={bpm}
            onBpmChange={setBpm}
            pendingHlsSource={homeVideoToPlay}
            onPendingHlsSourceConsumed={() => setHomeVideoToPlay(null)}
            onPhotoShortcutError={() => setMainTab('files')}
          />
        </section>
      </div>

      {/* ── Home Server タブ（ThinkCentre自宅サーバー） ── */}
      <div className={mainTab === 'homeserver' ? styles.tabPanel : styles.tabPanelHidden}>
        <section className={styles.section}>
          <HomeServerLibrary
            onOpenInPlayer={(id, name, url) => {
              setHomeVideoToPlay({ id, name, url });
              setMainTab('files');
            }}
          />
        </section>
      </div>

      {/* ── Rhythm タブ（常時マウント：display:none でメトロノーム継続） ── */}
      <div className={mainTab === 'rhythm' ? styles.tabPanel : styles.tabPanelHidden}>

        {/* ── ジャンルセレクター ── */}
        <section className={styles.section}>
          <div className={styles.genreSelector}>
            <button
              className={`${styles.genreBtn} ${genre === 'salsa' ? styles.genreBtnActive : ''}`}
              onClick={() => setGenre('salsa')}
            >
              💃 Salsa
            </button>
            <button
              className={`${styles.genreBtn} ${genre === 'bachata' ? styles.genreBtnActive : ''}`}
              onClick={() => setGenre('bachata')}
            >
              🌹 Bachata
            </button>
          </div>

          {/* ── Salsa Clave ── */}
          {genre === 'salsa' && (
            <>
              <h2 className={styles.sectionTitle}>Salsa Clave</h2>

              <ClavePatternSelector
                selectedId={selectedPattern.id}
                onSelect={handlePatternSelect}
              />

              <ClaveBeatGrid beatPositions={selectedPattern.beatPositions} />

              <div className={styles.flipSection}>
                <p className={styles.flipHelp}>
                  <strong>Flip Clave</strong> — サルサの曲中でリズムの向きが切り替わる瞬間を練習するための機能。
                  再生中にボタンを押すと、現在の2小節サイクルの終わりにアバニコ（合図音）が鳴り、
                  次の1拍目から <em>2-3 ↔ 3-2</em> が反転します。
                  Random Flip Mode をオンにすると自動でランダムに反転します。
                </p>
                <div className={styles.flipRow}>
                  <button
                    className={`${styles.flipBtn} ${flipPending ? styles.flipBtnPending : ''}`}
                    onClick={requestFlip}
                    disabled={!isPlaying || flipPending}
                    title={!isPlaying ? '再生中のみ使用可能' : flipPending ? '反転待機中…' : 'クラーベを次の小節で反転'}
                  >
                    ⚡ Flip Clave
                  </button>
                  <FlipIndicator flipPending={flipPending} flipTarget={flipTarget} />
                </div>
              </div>
            </>
          )}

          {/* ── Bachata Rhythm ── */}
          {genre === 'bachata' && (
            <>
              <h2 className={styles.sectionTitle}>Bachata Rhythm</h2>
              <div className={styles.bachataInfo}>
                <p className={styles.bachataDesc}>
                  バチャータは <strong>4拍子 × 2</strong> の8カウントが基本。<br />
                  <strong>Beat 4</strong> と <strong>Beat 8</strong> にアクセント（タップ / 腰の動き）が来ます。<br />
                  Bongo・Güira・Bass の3層でリズムを構成します。
                </p>
                <div className={styles.bachataBeats}>
                  {[1,2,3,4,5,6,7,8].map(b => {
                    const step = (b - 1) * 2;
                    const isAccent = b === 4 || b === 8;
                    const isLive = currentBeat === step;
                    return (
                      <div
                        key={b}
                        className={[
                          styles.bachataBeat,
                          isAccent ? styles.bachataBeatAccent : '',
                          isLive && isAccent ? styles.bachataBeatLive : '',
                          isLive && !isAccent ? styles.bachataBeatCurrent : '',
                        ].filter(Boolean).join(' ')}
                      >
                        {b}
                        {isAccent && <span className={styles.bachataTap}>tap</span>}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className={styles.bachataSectionSelector}>
                <span className={styles.bachataSectionLabel}>Section</span>
                <div className={styles.bachataSectionBtns}>
                  {([
                    { id: 'derecho', label: 'Derecho', sub: 'ストレート' },
                    { id: 'majao',   label: 'Majao',   sub: '激しい刻み' },
                    { id: 'mambo',   label: 'Mambo',   sub: 'シンコペーション' },
                  ] as const).map(({ id, label, sub }) => (
                    <button
                      key={id}
                      className={`${styles.bachataSectionBtn} ${bachataSection === id ? styles.bachataSectionBtnActive : ''}`}
                      onClick={() => setBachataSection(id)}
                      title={sub}
                    >
                      <span className={styles.bachataSectionBtnLabel}>{label}</span>
                      <span className={styles.bachataSectionBtnSub}>{sub}</span>
                    </button>
                  ))}
                </div>
                {bachataSection && (
                  <p className={styles.bachataSectionDesc}>
                    {bachataSection === 'derecho' && 'Beat 1–3 を抑え、Beat 4 & 8 のボンゴを強調。ヒップムーブのタイミングを掴もう。'}
                    {bachataSection === 'majao' && 'ゲインを均一に上げ、Güira を16分音符の激しいパターンへ切替。'}
                    {bachataSection === 'mambo' && '裏拍主体の複合シーケンス。アドリブやパートナーとのサイン交換で使用。'}
                  </p>
                )}
              </div>
            </>
          )}
        </section>

        {/* ── Rhythm Machine ── */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Rhythm Machine</h2>

          <RhythmMachine
            genre={genre}
            currentBeat={currentBeat}
            mutedTracks={mutedTracks}
            onToggleMute={toggleTrackMute}
          />

          <ControlPanel
            isPlaying={isPlaying}
            bpm={bpm}
            onStart={start}
            onStop={stop}
            onBpmChange={setBpm}
            onFileLoad={loadAudioFile}
            masterVolume={masterVolume}
            onMasterVolumeChange={setMasterVolume}
            backgroundPlay={backgroundPlay}
            onBackgroundPlayChange={setBackgroundPlay}
            congaMuted={congaMuted}
            onCongaMuteToggle={toggleCongaMute}
            cowbellMuted={cowbellMuted}
            onCowbellMuteToggle={toggleCowbellMute}
            randomFlipMode={randomFlipMode}
            onRandomFlipModeChange={setRandomFlipMode}
            loudness={loudness}
            onLoudnessChange={setLoudness}
            genre={genre}
            bongoMuted={bongoMuted}
            onBongoMuteToggle={toggleBongoMute}
            guiraMuted={guiraMuted}
            onGuiraMuteToggle={toggleGuiraMute}
            bachataComplexity={bachataComplexity}
            onBachataComplexityChange={setBachataComplexity}
            reverbType={reverbType}
            onReverbChange={setReverb}
            isReverbLoading={isReverbLoading}
            reverbWetLevel={reverbWetLevel}
            onReverbWetLevelChange={setReverbWetLevel}
          />
        </section>
      </div>

      {/* ── Studio タブ ── */}
      <div className={mainTab === 'studio' ? styles.tabPanel : styles.tabPanelHidden}>
        <section className={styles.section}>
          <StudioPlayer />
        </section>
      </div>

      {/* ── 3D タブ（試作: 動画のルーティンを3Dキャラで再現） ── */}
      <div className={mainTab === '3d' ? styles.tabPanel : styles.tabPanelHidden}>
        <section className={styles.section}>
          {mainTab === '3d' && (
            <Suspense fallback={<p style={{ color: 'var(--color-fg-dim)', padding: '1rem' }}>3D を読み込み中…</p>}>
              <SalsaStage3D />
            </Suspense>
          )}
        </section>
      </div>

      {/* ── Footer with Version ── */}
      <footer className={styles.footer}>
        <p className={styles.version}>v{__APP_VERSION__}</p>
      </footer>
    </main>
    </>
  );
}

export default App;
// test: Haiku mode activated

import { useCallback, useEffect, useState } from 'react';
import {
  listHomeServerVideos, resolveHomeServerUrl, deleteHomeServerVideo, updateHomeServerVideo,
  listHomeServerFolders, createHomeServerFolder, deleteHomeServerFolder,
  getFolderSpec, listVideoJobs, reanalyzeVideo, summarizeVideoJobs, staleReportNote,
  type HomeServerVideo, type HomeServerFolder, type VideoJobSummary,
} from '../engine/homeServer';
import {
  isPersonalPinsStorageEvent, loadPersonalPins, personalPinnedInOrder, pinnedInOrder, pinnedSinceLabel,
  prunePersonalPins, savePersonalPins, shareVideoLink, togglePersonalPin, videoShareUrl, type PersonalPins,
} from '../engine/videoLink';
import { SpecEditorModal } from './SpecEditorModal';
import { ReportModal } from './ReportModal';
import styles from './HomeServerLibrary.module.css';

const HOME_SERVER_URL = (import.meta.env.VITE_HOME_SERVER_URL ?? '') as string;

type Props = {
  /** 動画をタップした時に呼ばれる。Files タブの FilePlayer（スロー・ループ等）で開く */
  onOpenInPlayer: (id: string, name: string, hlsUrl: string) => void;
};

export function HomeServerLibrary({ onOpenInPlayer }: Props) {
  const [videos, setVideos] = useState<HomeServerVideo[]>([]);
  const [folders, setFolders] = useState<HomeServerFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [specOpen, setSpecOpen] = useState(false);
  const [activeFolderHasSpec, setActiveFolderHasSpec] = useState(false);
  // 動画IDごとの最新解析ジョブと最新の成功ジョブ（フォルダ所属の動画のみ取得）
  const [latestJobs, setLatestJobs] = useState<Record<string, VideoJobSummary | undefined>>({});
  // レポートモーダル（✅解析済みバッジのタップで開く）
  const [reportTarget, setReportTarget] = useState<{ jobId: string; title: string; videoUrl: string | null } | null>(null);

  const loadJobs = useCallback(async (targetVideos: HomeServerVideo[]) => {
    const withFolder = targetVideos.filter(v => v.folderId != null);
    if (withFolder.length === 0) {
      setLatestJobs({});
      return;
    }
    const entries = await Promise.all(withFolder.map(async v => {
      try {
        const jobs = await listVideoJobs(HOME_SERVER_URL, v.id);
        return [v.id, summarizeVideoJobs(jobs)] as const;
      } catch {
        return [v.id, undefined] as const;
      }
    }));
    setLatestJobs(Object.fromEntries(entries));
  }, []);

  const load = async () => {
    if (!HOME_SERVER_URL) return;
    setLoading(true);
    setError('');
    try {
      const [v, f] = await Promise.all([
        listHomeServerVideos(HOME_SERVER_URL),
        listHomeServerFolders(HOME_SERVER_URL),
      ]);
      setVideos(v);
      setFolders(f);
      void loadJobs(v);
    } catch (e) {
      setError(e instanceof Error ? e.message : '一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // アクティブフォルダの指示書有無（📝ラベル・🔄表示の判定）
  useEffect(() => {
    if (!activeFolderId || !HOME_SERVER_URL) {
      setActiveFolderHasSpec(false);
      return;
    }
    let cancelled = false;
    getFolderSpec(HOME_SERVER_URL, activeFolderId)
      .then(spec => { if (!cancelled) setActiveFolderHasSpec(spec !== null); })
      .catch(() => { if (!cancelled) setActiveFolderHasSpec(false); });
    return () => { cancelled = true; };
  }, [activeFolderId, specOpen]);

  // queued / running のジョブがある間だけ5秒間隔でポーリング（進捗%・順番の更新）
  useEffect(() => {
    const active = Object.values(latestJobs).some(s => s && (s.latest.status === 'queued' || s.latest.status === 'running'));
    if (!active) return;
    const timer = setInterval(() => { void loadJobs(videos); }, 5_000);
    return () => clearInterval(timer);
  }, [latestJobs, videos, loadJobs]);

  // 変換中の動画がある間だけ3秒間隔で一覧を取り直す（進捗%と完了の反映。ジョブ側は触らない）
  const hasProcessing = videos.some(v => v.status === 'processing');
  useEffect(() => {
    if (!hasProcessing || !HOME_SERVER_URL) return;
    const timer = setInterval(() => {
      listHomeServerVideos(HOME_SERVER_URL).then(setVideos).catch(() => { /* 次の周期で再試行 */ });
    }, 3_000);
    return () => clearInterval(timer);
  }, [hasProcessing]);

  const handlePlay = (v: HomeServerVideo) => {
    const src = resolveHomeServerUrl(HOME_SERVER_URL, v.hlsUrl);
    if (src) onOpenInPlayer(v.id, v.title, src);
  };

  const handleNewFolder = async () => {
    const name = prompt('新しいフォルダ名を入力してください');
    if (!name?.trim()) return;
    try {
      await createHomeServerFolder(HOME_SERVER_URL, name.trim());
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : 'フォルダ作成に失敗しました。');
    }
  };

  const handleDeleteFolder = async () => {
    if (!activeFolderId) return;
    const folder = folders.find(f => f.id === activeFolderId);
    if (!confirm(`フォルダ「${folder?.name ?? ''}」を削除しますか？（中の動画は削除されず「フォルダなし」に戻ります）`)) return;
    try {
      await deleteHomeServerFolder(HOME_SERVER_URL, activeFolderId);
      setActiveFolderId(null);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : 'フォルダ削除に失敗しました。');
    }
  };

  const handleRename = async (v: HomeServerVideo) => {
    const title = prompt('新しいタイトルを入力してください', v.title);
    if (!title?.trim() || title === v.title) return;
    try {
      await updateHomeServerVideo(HOME_SERVER_URL, v.id, { title: title.trim() });
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : '名前変更に失敗しました。');
    }
  };

  const handleMove = async (v: HomeServerVideo, folderId: string) => {
    try {
      await updateHomeServerVideo(HOME_SERVER_URL, v.id, { folderId: folderId || null });
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : '移動に失敗しました。');
    }
  };

  // ⭐ みんなの練習（旧「今日の練習」）: 付け外しはサーバー（DB）に持つ。端末をまたいで同じものが見える
  const handleTogglePin = async (v: HomeServerVideo) => {
    const next = !v.pinnedAt;
    // 先に画面へ反映（付けた日時は仮に今。サーバーの値は load() で上書き）
    setVideos(vs => vs.map(x => x.id === v.id ? { ...x, pinnedAt: next ? new Date().toISOString() : null } : x));
    try {
      await updateHomeServerVideo(HOME_SERVER_URL, v.id, { pinned: next });
      await load();
    } catch (e) {
      await load(); // 失敗したら実際の状態に戻す
      alert(e instanceof Error ? e.message : '⭐の更新に失敗しました。');
    }
  };

  // ☆ 自分の練習: この端末の localStorage だけに持つ（サーバーには送らない）。別タブの変更は storage イベントで反映
  const [personalPins, setPersonalPins] = useState<PersonalPins>(() => loadPersonalPins());
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (isPersonalPinsStorageEvent(e.key)) setPersonalPins(loadPersonalPins()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // 一覧に無い（削除済みの）動画は掃除する。一覧が空のときは何もしない（取得失敗かもしれない）
  useEffect(() => {
    const pruned = prunePersonalPins(personalPins, videos);
    if (pruned !== personalPins) {
      setPersonalPins(pruned);
      savePersonalPins(pruned);
    }
  }, [videos, personalPins]);
  const handleTogglePersonalPin = (v: HomeServerVideo) => {
    // 別タブで変わっているかもしれないので、保存済みの最新から入れ替える
    const next = togglePersonalPin(loadPersonalPins(), v.id, new Date().toISOString());
    setPersonalPins(next);
    savePersonalPins(next);
  };

  // 動画へのリンクを共有（共有シート → 無ければコピー）
  const [toast, setToast] = useState('');
  const handleShare = async (v: HomeServerVideo) => {
    const r = await shareVideoLink(videoShareUrl(v.id), v.title);
    if (r === 'copied') setToast('コピーしました');
    else if (r === 'failed') setToast('共有できませんでした');
    else return;
    setTimeout(() => setToast(''), 2500);
  };

  const handleReanalyze = async (v: HomeServerVideo) => {
    try {
      await reanalyzeVideo(HOME_SERVER_URL, v.id);
      await loadJobs(videos);
    } catch (e) {
      alert(e instanceof Error ? e.message : '再解析の開始に失敗しました。');
    }
  };

  const handleDelete = async (v: HomeServerVideo) => {
    if (!confirm(`「${v.title}」を削除しますか？この操作は取り消せません。`)) return;
    try {
      await deleteHomeServerVideo(HOME_SERVER_URL, v.id);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : '削除に失敗しました。');
    }
  };

  if (!HOME_SERVER_URL) {
    return (
      <div className={styles.wrapper}>
        <p className={styles.emptyHint}>
          VITE_HOME_SERVER_URL が設定されていません。.env.local を確認してください。
        </p>
      </div>
    );
  }

  const visibleVideos = videos.filter(v => (v.folderId ?? null) === activeFolderId);
  // 「みんなの練習」⭐ と「自分の練習」☆: フォルダの選択に関係なく、付けた順
  const pinnedVideos = pinnedInOrder(videos);
  const personalVideos = personalPinnedInOrder(videos, personalPins);

  /** 動画カード 1 枚。since は段の見出し用の「付けた日」（12/5 から）。段の外では空 */
  const renderCard = (v: HomeServerVideo, since: string) => (
      <div key={v.id} className={styles.card}>
        <button
          className={styles.cardPlayArea}
          disabled={v.status !== 'ready'}
          onClick={() => handlePlay(v)}
        >
          <div className={styles.thumbWrap}>
            {v.thumbnailUrl ? (
              <img
                className={styles.thumb}
                src={resolveHomeServerUrl(HOME_SERVER_URL, v.thumbnailUrl) ?? undefined}
                alt={v.title}
                loading="lazy"
              />
            ) : (
              <div className={styles.thumbPlaceholder}>
                {v.status === 'processing' ? (v.progress != null ? `変換中 ${v.progress}%` : '変換中…') : v.status === 'error' ? '⚠ エラー' : ''}
              </div>
            )}
          </div>
          <div className={styles.info}>
            <p className={styles.title}>{v.title}</p>
            {since && <p className={styles.pinnedSince}>{since}</p>}
            {v.status === 'error' && (
              <p className={styles.cardError}>{v.errorMessage ?? '変換に失敗しました'}</p>
            )}
            {(() => {
              const s = latestJobs[v.id];
              if (!s) return null;
              const j = s.latest;
              // 最新が失敗・実行中でも、前回の成功ジョブがあればそのレポートを開けるようにする
              const done = s.lastDone;
              if (done) {
                const note = staleReportNote(j);
                return (
                  <>
                    <p
                      className={styles.jobBadgeDone}
                      role="button"
                      title="解析レポートを開く"
                      onClick={e => { e.stopPropagation(); setReportTarget({ jobId: done.id, title: v.title, videoUrl: resolveHomeServerUrl(HOME_SERVER_URL, v.hlsUrl) }); }}
                    >
                      📋 レポートを見る
                    </p>
                    {note && (
                      <p className={j.status === 'error' ? styles.jobBadgeError : styles.jobBadge} title={j.errorMessage ?? undefined}>
                        {note}
                      </p>
                    )}
                  </>
                );
              }
              if (j.status === 'queued') return <p className={styles.jobBadge}>⏳ 解析待ち{j.queueAhead ? `（あと${j.queueAhead}件）` : ''}</p>;
              if (j.status === 'running') return <p className={styles.jobBadge}>🔬 解析中{j.progress != null ? ` ${j.progress}%` : '…'}</p>;
              return <p className={styles.jobBadgeError} title={j.errorMessage ?? undefined}>⚠ 解析失敗</p>;
            })()}
          </div>
        </button>
        <div className={styles.cardActions}>
          <select
            className={styles.moveSelect}
            value={v.folderId ?? ''}
            onChange={e => handleMove(v, e.target.value)}
            title="フォルダに移動"
          >
            <option value="">フォルダなし</option>
            {folders.map(f => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
          {activeFolderHasSpec && v.status === 'ready' && (
            <button className={styles.cardActionBtn} onClick={() => handleReanalyze(v)} title="この動画を再解析">🔄</button>
          )}
          <button
            className={`${styles.cardActionBtn} ${v.pinnedAt ? styles.pinBtnOn : styles.pinBtnOff}`}
            onClick={() => handleTogglePin(v)}
            title={v.pinnedAt ? '「みんなの練習」から外す（全員から外れます）' : '「みんなの練習」に入れる（全員に見えます）'}
            aria-pressed={!!v.pinnedAt}
            data-testid={`shared-pin-${v.id}`}
          >⭐</button>
          <button
            className={`${styles.cardActionBtn} ${v.id in personalPins ? styles.pinBtnOn : ''}`}
            onClick={() => handleTogglePersonalPin(v)}
            title={v.id in personalPins ? '自分の練習から外す' : '自分の練習に入れる'}
            aria-pressed={v.id in personalPins}
            data-testid={`personal-pin-${v.id}`}
          >{v.id in personalPins ? '★' : '☆'}</button>
          {v.status === 'ready' && (
            <button className={styles.cardActionBtn} onClick={() => handleShare(v)} title="この動画へのリンクを共有">🔗</button>
          )}
          <button className={styles.cardActionBtn} onClick={() => handleRename(v)} title="名前変更">✏️</button>
          <button className={styles.cardActionBtn} onClick={() => handleDelete(v)} title="削除">🗑</button>
        </div>
      </div>
  );

  return (
    <div className={styles.wrapper}>
      <div className={styles.sectionHeader}>
        <h3 className={styles.sectionLabel}>🏠 ThinkCentre の動画</h3>
        <button className={styles.refreshBtn} onClick={load} disabled={loading}>
          {loading ? '…' : '↻ 更新'}
        </button>
      </div>

      {personalVideos.length > 0 && (
        <div className={`${styles.pinnedSection} ${styles.personalSection}`} data-testid="personal-section">
          <h3 className={`${styles.pinnedLabel} ${styles.personalLabel}`}>☆ 自分の練習 <span className={styles.pinnedScope}>この端末だけ</span></h3>
          <div className={styles.grid}>
            {personalVideos.map(v => renderCard(v, pinnedSinceLabel(personalPins[v.id])))}
          </div>
        </div>
      )}

      {pinnedVideos.length > 0 && (
        <div className={styles.pinnedSection} data-testid="pinned-section">
          <h3 className={styles.pinnedLabel}>⭐ みんなの練習</h3>
          <div className={styles.grid}>
            {pinnedVideos.map(v => renderCard(v, pinnedSinceLabel(v.pinnedAt)))}
          </div>
        </div>
      )}

      <div className={styles.folderRow}>
        <button
          className={`${styles.folderChip} ${activeFolderId === null ? styles.folderChipActive : ''}`}
          onClick={() => setActiveFolderId(null)}
        >
          フォルダの外
        </button>
        {folders.map(f => (
          <button
            key={f.id}
            className={`${styles.folderChip} ${activeFolderId === f.id ? styles.folderChipActive : ''}`}
            onClick={() => setActiveFolderId(f.id)}
          >
            📁 {f.name}
          </button>
        ))}
        <button className={styles.folderChip} onClick={handleNewFolder}>+ 新規フォルダ</button>
        {activeFolderId && (
          <button
            className={styles.folderChip}
            onClick={() => setSpecOpen(true)}
            title="このフォルダの解析指示書を編集"
          >
            📝 解析設定{activeFolderHasSpec ? '' : '（未設定）'}
          </button>
        )}
        {activeFolderId && (
          <button className={styles.folderDeleteBtn} onClick={handleDeleteFolder} title="このフォルダを削除">
            🗑 フォルダ削除
          </button>
        )}
      </div>

      {error && <p className={styles.error}>{error}</p>}

      {!loading && visibleVideos.length === 0 && !error && (
        <p className={styles.emptyHint}>
          {activeFolderId ? 'このフォルダに動画はありません。' : 'まだ動画がありません。Files タブから「ThinkCentre に保存」してください。'}
        </p>
      )}

      <div className={styles.grid}>
        {visibleVideos.map(v => renderCard(v, ''))}
      </div>

      {toast && <div className={styles.toast} role="status">{toast}</div>}

      {reportTarget && (
        <ReportModal
          jobId={reportTarget.jobId}
          videoTitle={reportTarget.title}
          videoUrl={reportTarget.videoUrl}
          baseUrl={HOME_SERVER_URL}
          onClose={() => setReportTarget(null)}
        />
      )}

      {specOpen && activeFolderId && (
        <SpecEditorModal
          folderId={activeFolderId}
          folderName={folders.find(f => f.id === activeFolderId)?.name ?? ''}
          baseUrl={HOME_SERVER_URL}
          onClose={() => setSpecOpen(false)}
          onSaved={() => { void loadJobs(videos); }}
        />
      )}
    </div>
  );
}

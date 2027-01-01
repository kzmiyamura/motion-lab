import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getJobDetail, resolveHomeServerUrl, type AnalysisJobDetail } from '../engine/homeServer';
import { routineFromResult } from '../engine/routineClip';
import { sendRoutineTo3D } from '../engine/routineBus';
import { parseDanceScore, type DanceScore } from '../engine/scoreClip';
import {
  mapFrameUrls, moveFramesPending, parseChoreoSheet, parseMoveFrames, reportSummary,
  type MoveFrameSet, type SheetRow,
} from '../engine/choreoSheet';
import { ChoreoSheet } from './ChoreoSheet';
import { GeneralReport } from './GeneralReport';
import { isGeneralJob } from '../engine/generalReport';
import { parseSheetStates } from '../engine/sheetState';
import { MoveClipPlayer } from './MoveClipPlayer';
import { PracticeToolbar } from './PracticeBar';
import { usePracticeSession } from '../hooks/usePracticeSession';
import styles from './ReportModal.module.css';
// めくり表示（上 = パラパラ漫画・下 = 1 技 1 ページを左右にめくる）。中身は FlipView.tsx / engine/flipView.ts
import { createPortal } from 'react-dom';
import { FlipView, ReportViewToggle } from './FlipView';
import { useCardTap, useReportView } from '../hooks/useReportView';
import { FlowList } from './FlowList';
import { pickDenseShots } from '../engine/flowList';
import { parseFlipIndex } from '../engine/flipView';
import { useWideScreen } from '../hooks/useWideScreen';

/** PC の一覧カードに並べる最大コマ数（拍ごとのコマから等間隔に選ぶ）。携帯は今のコマ数のまま */
const WIDE_SHOTS = 8;

type Props = {
  jobId: string;
  videoTitle: string;
  baseUrl: string;
  /** 元動画の URL（解決済みの HLS playlist）。あれば振付シートのカードから技の区間をスロー再生できる */
  videoUrl?: string | null;
  onClose: () => void;
};

const FRAME_POLL_MS = 8000;
const FRAME_POLL_MAX = 45; // 約6分（57技の画像作成が2〜3分）

// リーダー技ジェネレーター（Artifact）。解析結果を貼り付けて動画のルーティンを再現する
const GENERATOR_URL = 'https://claude.ai/code/artifact/761235c0-5005-41e4-a315-5772ca8b516e';

/** result.json に再現可能な技イベントが含まれるか（events の件数）を返す */
function countEvents(resultJson: string | null): number {
  if (!resultJson) return 0;
  try {
    const d = JSON.parse(resultJson) as { events?: unknown[] };
    return Array.isArray(d.events) ? d.events.length : 0;
  } catch {
    return 0;
  }
}

/** インライン記法（リンク・太字・コード）を React ノードに変換する */
function renderInline(text: string, baseUrl: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // [text](url) / **bold** / `code` を1パスで分解
  const re = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      // 相対パス（/analysis-output/... 等）はホームサーバーのURLに解決する
      const href = m[2].startsWith('/') ? resolveHomeServerUrl(baseUrl, m[2]) ?? m[2] : m[2];
      nodes.push(<a key={`${keyPrefix}-a${i}`} href={href} target="_blank" rel="noreferrer">{m[1]}</a>);
    } else if (m[3] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b${i}`}>{m[3]}</strong>);
    } else if (m[4] !== undefined) {
      nodes.push(<code key={`${keyPrefix}-c${i}`}>{m[4]}</code>);
    }
    last = re.lastIndex;
    i++;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/**
 * レポート用の軽量 Markdown レンダラ（見出し・箇条書き・表・リンク・太字のみ）。
 * レポートはサーバー側で生成する既知の形式なので、汎用ライブラリは入れない
 */
function renderMarkdown(md: string, baseUrl: string): ReactNode[] {
  const lines = md.split('\n');
  const out: ReactNode[] = [];
  let listBuf: string[] = [];
  let tableBuf: string[] = [];

  const flushList = (key: string) => {
    if (listBuf.length === 0) return;
    out.push(
      <ul key={key} className={styles.list}>
        {listBuf.map((item, i) => <li key={i}>{renderInline(item, baseUrl, `${key}-${i}`)}</li>)}
      </ul>,
    );
    listBuf = [];
  };
  const flushTable = (key: string) => {
    if (tableBuf.length === 0) return;
    const rows = tableBuf
      .map(r => r.replace(/^\||\|$/g, '').split('|').map(c => c.trim()))
      .filter(cells => !cells.every(c => /^:?-+:?$/.test(c))); // 区切り行を除く
    const [head, ...body] = rows;
    out.push(
      <div key={key} className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr>{head.map((c, i) => <th key={i}>{renderInline(c, baseUrl, `${key}-h${i}`)}</th>)}</tr></thead>
          <tbody>
            {body.map((cells, ri) => (
              <tr key={ri}>{cells.map((c, ci) => <td key={ci}>{renderInline(c, baseUrl, `${key}-${ri}-${ci}`)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
    tableBuf = [];
  };

  lines.forEach((raw, idx) => {
    const line = raw.trimEnd();
    const key = `l${idx}`;
    if (/^\|.*\|$/.test(line.trim())) {
      flushList(`${key}-ul`);
      tableBuf.push(line.trim());
      return;
    }
    flushTable(`${key}-tb`);
    const list = line.match(/^\s*[-*]\s+(.*)$/) ?? line.match(/^\s*\d+\.\s+(.*)$/);
    if (list) {
      listBuf.push(list[1]);
      return;
    }
    flushList(`${key}-ul`);
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const cls = level <= 1 ? styles.h1 : level === 2 ? styles.h2 : styles.h3;
      out.push(<p key={key} className={cls}>{renderInline(heading[2], baseUrl, key)}</p>);
      return;
    }
    if (line.trim() === '') return;
    // 1行まるごとの画像（技のタイムラインの各場面の連続コマ）。タップで原寸を開く
    const img = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (img) {
      const src = img[2].startsWith('/') ? resolveHomeServerUrl(baseUrl, img[2]) ?? img[2] : img[2];
      out.push(
        <a key={key} href={src} target="_blank" rel="noreferrer" className={styles.figure}>
          <img src={src} alt={img[1]} loading="lazy" className={styles.figureImg} />
        </a>,
      );
      return;
    }
    out.push(<p key={key} className={styles.para}>{renderInline(line, baseUrl, key)}</p>);
  });
  flushList('tail-ul');
  flushTable('tail-tb');
  return out;
}

export function ReportModal({ jobId, videoTitle, baseUrl, videoUrl, onClose }: Props) {
  const [job, setJob] = useState<AnalysisJobDetail | null>(null);
  const [error, setError] = useState('');
  const [copyMsg, setCopyMsg] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  const [moveFrames, setMoveFrames] = useState<Map<number, MoveFrameSet>>(() => new Map());

  useEffect(() => {
    let cancelled = false;
    getJobDetail(baseUrl, jobId)
      .then(j => { if (!cancelled) setJob(j); })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e.message : 'レポートの取得に失敗しました'); });
    return () => { cancelled = true; };
  }, [baseUrl, jobId]);

  // 振付シート（result.json の routine.moves があれば既定の表示。無ければ従来の Markdown）
  const sheet = useMemo(() => parseChoreoSheet(job?.resultJson ?? null), [job]);
  const summary = useMemo(() => (sheet ? reportSummary(job?.reportMd ?? null) : []), [sheet, job]);
  const sheetStates = useMemo(() => (sheet ? parseSheetStates(job?.resultJson ?? null) : null), [sheet, job]);

  // 技ごとの連続コマ画像（サーバーの out/move_frames/index.json）。
  // 画像はジョブ完了の直前（または後からの作り直し）で作られるので、開いた時点でまだ無い・作成途中のことがある。
  // そのときは揃うまで読み直す（以前は1回きりで、作成中に開くと写真が一枚も出なかった）。
  // ブラウザのキャッシュで古い・空の index を掴まないよう no-store で取る
  useEffect(() => {
    if (!sheet) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const url = resolveHomeServerUrl(baseUrl, `/analysis-output/${jobId}/out/move_frames/index.json`);
    if (!url) return;
    let tries = 0;
    const load = () => {
      tries++;
      fetch(url, { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : null))
        .then(json => {
          if (cancelled) return;
          if (json) {
            setFramesIndex(json); // めくり表示が flip[]（密なコマ）を読む
            const raw = parseMoveFrames(json, sheet.rows);
            const resolved = new Map<number, MoveFrameSet>();
            const abs = (p: string) => (p.startsWith('/') ? resolveHomeServerUrl(baseUrl, p) ?? p : p);
            raw.forEach((set, i) => resolved.set(i, mapFrameUrls(set, abs)));
            setMoveFrames(resolved);
          }
          if ((!json || moveFramesPending(json)) && tries < FRAME_POLL_MAX) timer = setTimeout(load, FRAME_POLL_MS);
        })
        .catch(() => {
          if (!cancelled && tries < FRAME_POLL_MAX) timer = setTimeout(load, FRAME_POLL_MS);
        });
    };
    load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [sheet, baseUrl, jobId]);

  // 練習モード: カード = その技をスローで繰り返し（元動画があるとき）、長押し/範囲ループ = #3〜#6 を繰り返し、
  // 通し練習 = 全部をカウント付きで。動画が無い・再生できないときはカウントとカードの光だけで進む
  const practice = usePracticeSession(sheet, job?.resultJson ?? null);

  // ─── めくり / 一覧 ───
  // 一覧のカードを押したら: 動画があればカードは今までどおり再生（その技を覚えておき、めくりに切り替えたらそこから）、
  // 動画が無ければその技のめくりを開く
  const [framesIndex, setFramesIndex] = useState<unknown>(null);
  const reportView = useReportView();
  const { setAt: setFlipAt, openAt: openFlipAt } = reportView;
  const onCardTap = useCallback((i: number) => (videoUrl ? setFlipAt(i) : openFlipAt(i)), [videoUrl, setFlipAt, openFlipAt]);
  useCardTap(!!sheet && reportView.view === 'list', onCardTap);
  const resolveFrameUrl = useCallback((p: string) => (p.startsWith('/') ? resolveHomeServerUrl(baseUrl, p) ?? p : p), [baseUrl]);
  // PC 幅: 一覧カードのコマを flip[]（密なコマ）から WIDE_SHOTS 枚に増やす。flip[] が無い行は今のコマのまま
  const wide = useWideScreen();
  const listFrames = useMemo(() => {
    if (!wide || !sheet || !framesIndex) return moveFrames;
    const dense = parseFlipIndex(framesIndex, sheet.rows, resolveFrameUrl);
    const out = new Map(moveFrames);
    dense.forEach((src, rowIndex) => {
      if (src.kind !== 'flip') return;
      const whole = src.frames.filter(f => !f.half && !f.quarter);
      const base = whole.length >= 4 ? whole : src.frames;
      const picked = pickDenseShots(base, WIDE_SHOTS);
      const prev = moveFrames.get(rowIndex);
      if (picked.length > (prev?.frames.length ?? 0)) out.set(rowIndex, { strip: prev?.strip ?? src.strip, frames: picked });
    });
    return out;
  }, [wide, sheet, framesIndex, moveFrames, resolveFrameUrl]);
  // 技クリップの解説の文字: めくりと同じ flip[]（count/label）を使う
  const clipFlips = useMemo(
    () => (sheet && framesIndex ? parseFlipIndex(framesIndex, sheet.rows, resolveFrameUrl) : undefined),
    [sheet, framesIndex, resolveFrameUrl],
  );
  const switchView = (v: 'flip' | 'list') => {
    if (v === 'flip') {
      if (practice.session) { setFlipAt(practice.current); practice.close(); }
    }
    reportView.setView(v);
  };
  // 「流れ」の技を押したら、その技のめくり（パラパラ）へ飛ぶ
  const openFlowAt = (rowIndex: number) => { switchView('flip'); setFlipAt(rowIndex); };

  // 解析結果をクリップボードへコピーし、ジェネレーターを新しいタブで開く。
  // ユーザーはジェネレーターの「📥」に貼り付けて、動画のルーティンを骨格で再現できる。
  const reproduceInGenerator = async () => {
    if (!job?.resultJson) return;
    try {
      await navigator.clipboard.writeText(job.resultJson);
      setCopyMsg('解析結果をコピーしました。ジェネレーターの「📥」に貼り付けてください');
    } catch {
      setCopyMsg('コピーできませんでした。タブを開いたら result.json を手動で貼り付けてください');
    }
    window.open(GENERATOR_URL, '_blank', 'noopener');
  };
  const canReproduce = countEvents(job?.resultJson ?? null) > 0;
  // 解析の技の並びを、アプリ内の 3D（手描きの振付を並べたもの）で再生する
  const routine = routineFromResult(job?.resultJson ?? null);
  // 動画から作った譜面（out/dance.json）があれば、手描きの振付ではなく動画どおりの動きを、元の動画と並べて再生する
  const [score, setScore] = useState<DanceScore | null>(null);
  useEffect(() => {
    const url = job ? resolveHomeServerUrl(baseUrl, `/analysis-output/${jobId}/out/dance.json`) : null;
    if (!url) return;
    let off = false;
    fetch(url, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { if (!off) setScore(parseDanceScore(j)); })
      .catch(() => { /* 譜面の無い古いレポート */ });
    return () => { off = true; };
  }, [job, baseUrl, jobId]);
  const playIn3D = (row?: SheetRow) => {
    if (!routine && !score) return;
    const rows = (sheet?.rows ?? []).filter(r => r.start !== null).map(r => ({ start: r.start!, name: r.title ?? r.name }));
    sendRoutineTo3D(routine, videoTitle, score ? { score, rows, videoUrl: videoUrl ?? null, at: row?.start ?? null } : undefined);
    onClose();
  };

  return (
    <div className={styles.overlay} onClick={onClose}>
      <div className={styles.modal} onClick={e => e.stopPropagation()}>
        <div className={styles.header}>
          <h3 className={styles.title}>📋 解析レポート — {videoTitle}</h3>
          <button className={styles.closeBtn} onClick={onClose}>✕</button>
        </div>
        <div className={styles.body}>
          {error && <p className={styles.error}>{error}</p>}
          {!job && !error && <p className={styles.hint}>読み込み中…</p>}
          {job && sheet && (
            <>
              {summary.length > 0 && (
                <div className={styles.summary}>
                  {summary.map((s, i) => <p key={i} className={styles.para}>{renderInline(s, baseUrl, `sum${i}`)}</p>)}
                </div>
              )}
              {practice.session && practice.timeline && (
                <MoveClipPlayer
                  key={practice.session.kind}
                  src={videoUrl ?? null}
                  timeline={practice.timeline}
                  from={practice.session.from}
                  to={practice.session.to}
                  loop={practice.session.loop}
                  label={practice.session.label}
                  onClose={practice.close}
                  onCurrent={practice.setCurrent}
                  flips={clipFlips}
                  rows={sheet.rows}
                />
              )}
              <ReportViewToggle view="list" onChange={switchView} />
              <FlowList
                rows={sheet.rows}
                frames={listFrames}
                currentIndex={practice.session ? practice.current : null}
                onPick={openFlowAt}
                layout={wide ? 'grid' : 'list'}
              />
              <ChoreoSheet
                sheet={sheet}
                states={sheetStates}
                frames={listFrames}
                onPlay={videoUrl ? practice.playRow : undefined}
                onSee3D={score ? playIn3D : undefined}
                playingIndex={practice.session ? practice.current : null}
                toolbar={practice.timeline ? (
                  <PracticeToolbar
                    onRunThrough={practice.runThrough}
                    pickingFromNo={practice.pickFromNo}
                    onStartPick={practice.startPick}
                    onCancelPick={practice.cancelPick}
                    hasVideo={!!videoUrl}
                  />
                ) : undefined}
                range={practice.session && practice.session.kind !== 'move' ? { from: practice.session.from, to: practice.session.to } : null}
                picking={practice.pickFrom !== null}
                anchorIndex={practice.pickFrom !== null && practice.pickFrom >= 0 ? practice.pickFrom : null}
                onPick={practice.pick}
                onLongPress={practice.timeline ? practice.longPress : undefined}
              />
              {job.reportMd && (
                <>
                  <button
                    type="button"
                    className={styles.detailToggle}
                    aria-expanded={showDetail}
                    onClick={() => setShowDetail(v => !v)}
                  >
                    {showDetail ? '詳細を閉じる ▲' : '詳細を表示 ▼'}
                  </button>
                  {showDetail && <div className={styles.detail}>{renderMarkdown(job.reportMd, baseUrl)}</div>}
                </>
              )}
            </>
          )}
          {job && !sheet && isGeneralJob(job.preset, job.resultJson) && (
            <GeneralReport
              jobId={jobId}
              baseUrl={baseUrl}
              resultJson={job.resultJson}
              videoUrl={videoUrl}
              body={job.reportMd ? renderMarkdown(job.reportMd, baseUrl) : <p className={styles.hint}>このジョブにはレポート本文がありません</p>}
            />
          )}
          {job && !sheet && !isGeneralJob(job.preset, job.resultJson) && (
            job.reportMd
              ? renderMarkdown(job.reportMd, baseUrl)
              : <p className={styles.hint}>このジョブにはレポートがありません（status: {job.status}{job.errorMessage ? ` / ${job.errorMessage}` : ''}）</p>
          )}
        </div>
        {(canReproduce || routine || score) && (
          <div className={styles.genRow}>
            {(routine || score) && (
              <button className={styles.genBtn} onClick={() => playIn3D()}>
                🧍 3Dで再現
              </button>
            )}
            {canReproduce && (
              <button className={styles.genBtn} onClick={reproduceInGenerator}>
                🕺 ジェネレーターで再現
              </button>
            )}
            {copyMsg && <span className={styles.genMsg}>{copyMsg}</span>}
          </div>
        )}
        {job?.finishedAt && (
          <p className={styles.meta}>解析完了: {new Date(job.finishedAt).toLocaleString()} / preset: {job.preset}</p>
        )}
        {sheet && reportView.view === 'flip' && createPortal(
          <FlipView
            sheet={sheet}
            frames={moveFrames}
            framesIndex={framesIndex}
            resolveUrl={resolveFrameUrl}
            initialIndex={reportView.at}
            onIndexChange={setFlipAt}
            onList={() => switchView('list')}
            onClose={onClose}
            onSee3D={score ? playIn3D : undefined}
            title={videoTitle}
          />,
          document.body,
        )}
      </div>
    </div>
  );
}

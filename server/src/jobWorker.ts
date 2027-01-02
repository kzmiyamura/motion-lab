/**
 * フォルダ別MD解析指示書パイプラインの直列ジョブワーカー。
 * docs/folder-analysis-detailed-design.md §5 参照
 *
 * - 15秒ポーリングで queued ジョブを1件ずつ実行（直列）
 * - 既存の回転解析（analysisJob.ts）と相互排他
 * - サーバー起動時に running → queued リカバリ
 * - ジョブ単位タイムアウト（既定60分）
 * - P0: preset の cvSteps が空 & useClaude:false のためダミー完了する（配管の疎通確認用）
 */
import { spawn } from 'node:child_process';
import { spawnPython } from './spawnPython.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegPathImport from 'ffmpeg-static';
import {
  claimNextJob, getVideo, markJobDone, markJobError, recoverStaleRunningJobs, requeueJobForRetry,
  type AnalysisJobRow,
} from './db.js';
import { isAnalysisRunning } from './analysisJob.js';
import { PRESETS, type JobContext } from './presets.js';
import { runClaude, runClaudeAnchorReport, ClaudeAuthError, ClaudeRateLimitError, READ_MODEL } from './claudeRunner.js';
import { judgeTurns } from './turnJudge.js';
import { startHandReading, writeDanceScore } from './danceScore.js';
import { finalReading, writeFinalReport } from './finalReader.js';
import { jobTimeoutMs } from './jobTimeout.js';
import { segmentFinishNote } from './segmentFinish.js';
import { writeHandLeadIn } from './handLeadIn.js';
import { claudeFraction, clearJobProgress, parseProgressLine, setJobProgress } from './jobProgress.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const JOBS_DIR = path.resolve(__dirname, '../storage/analysis-jobs');

// converter.ts と同じ理由のキャスト（CJSモジュールのdefault export型解決）
const ffmpegPath = ffmpegPathImport as unknown as string | null;

const PYTHON_BIN = process.env.PYTHON_BIN ?? 'python3';
// analyze_pair.py は YOLOv8-pose に移行済み（MediaPipe Heavy は密着オクルージョンで
// 2人同時検出4%だったため。POSE_MODEL_PATH は回転解析 analysisJob.ts が引き続き使用）
const MODEL_PATH = process.env.YOLO_MODEL_PATH
  ?? path.resolve(__dirname, '../models/yolov8s-pose.pt');
const POLL_INTERVAL_MS = 15_000;
const JOB_TIMEOUT_MS = Number(process.env.JOB_TIMEOUT_MS ?? 60 * 60 * 1000);
const JOB_MAX_RETRY = Number(process.env.JOB_MAX_RETRY ?? 3);
// イベントの取り直し（refine_events.py）: 既定で無効（REFINE_EVENTS=1 で有効）。正解表で改善しなかったため（docs/salsa-knowledge/README.md 反映済み 8）
const REFINE_EVENTS = process.env.REFINE_EVENTS === '1';
const REFINE_BUDGET_SEC = Number(process.env.REFINE_BUDGET_SEC ?? 240);
// ターンの判定（turn judge）: 既定で無効（TURN_JUDGE=1 で有効）。回る向き・回転数を一覧画像で Claude に読ませる（動画 1 本に 1 回）。
// 正解表 4 本で向き 18/24 → 16/24 と下がったため出していない（docs/salsa-knowledge/README.md 反映済み 11）
const TURN_JUDGE = process.env.TURN_JUDGE === '1';
// 続けて見る段（flow_stage.py）: 既定で無効（FLOW_SHEETS=1 で有効）。細かい骨格の取り直しに動画 1 本で数分〜十数分かかる
const FLOW_SHEETS = process.env.FLOW_SHEETS === '1';
const RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000; // レート制限時の初回バックオフ（×retry回数で線形増）

let busy = false;

/** ジョブ実行中かどうか（アップロード等の重い処理をブロックする判定に使う） */
export function isJobWorkerBusy(): boolean {
  return busy;
}

export function jobDirOf(jobId: string): string {
  return path.join(JOBS_DIR, jobId);
}

export function startJobWorker(): void {
  const recovered = recoverStaleRunningJobs();
  if (recovered > 0) console.log(`[jobWorker] recovered ${recovered} stale running job(s) -> queued`);
  setInterval(() => { void tick(); }, POLL_INTERVAL_MS);
  console.log(`[jobWorker] started (poll=${POLL_INTERVAL_MS}ms, timeout=${JOB_TIMEOUT_MS}ms)`);
}

async function tick(): Promise<void> {
  if (busy || isAnalysisRunning()) return; // 既存の回転解析とも同時実行しない
  const job = claimNextJob();
  if (!job) return;
  busy = true;
  setJobProgress(job.id, 'cv', 0);
  try {
    await runJob(job);
  } catch (e) {
    // runJob 内で捕捉しきれなかった想定外エラーの最終防衛線
    markJobError(job.id, `[WORKER] ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    busy = false;
    clearJobProgress(job.id); // 終わった（done / error / 再試行待ち）ジョブの % は持たない
  }
}

/**
 * ROIデバッグ動画（OpenCV の mp4v はブラウザで再生不可）を H.264 へ変換する。
 * 変換成功時は生ファイルを削除。デバッグ用途なので失敗しても警告のみでジョブは止めない。
 */
async function transcodeDebugVideo(rawPath: string, outPath: string, signal: AbortSignal): Promise<void> {
  if (!existsSync(rawPath) || !ffmpegPath) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath, ['-y', '-i', rawPath, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', outPath], { signal });
      proc.on('error', reject);
      proc.on('exit', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))));
    });
    rmSync(rawPath, { force: true });
  } catch (e) {
    console.warn(`[jobWorker] debug video transcode failed: ${e instanceof Error ? e.message : e}`);
  }
}

/** Pythonスクリプトを実行して終了を待つ。exit≠0 / タイムアウトで reject */
function runPython(args: string[], signal: AbortSignal, onProgress?: (frac: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawnPython(PYTHON_BIN, args, { signal });
    let stderr = '';
    let partial = '';
    proc.stderr.on('data', d => {
      const s = d.toString();
      if (onProgress) {
        const lines = (partial + s).split(/\r?\n/);
        partial = lines.pop() ?? '';
        for (const l of lines) { const f = parseProgressLine(l); if (f !== null) onProgress(f); }
      }
      // 進捗行はエラー文に混ぜない（末尾 2000 字を見るので、長い骨格抽出で本物のエラーが押し出される）
      stderr += s.replace(/^PROGRESS \d+\/\d+\r?\n/gm, '');
    });
    proc.on('error', err => reject(new Error(`python起動失敗: ${err.message}`)));
    proc.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-2000) || `python exited with code ${code}`));
    });
  });
}

/**
 * 仕上げ段（既定オフ。環境変数 SEGMENT_FINISH=1 のときだけ）: main の結果で弱いカードを区間再解析で直し、result.json に書き戻す。
 * 補助的な段なので、失敗してもジョブは止めず main の結果のまま進める（false を返す）
 */
function finishWeakSegments(jobId: string, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    const serverDir = path.resolve(__dirname, '..');
    const tsx = path.join(serverDir, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
    const proc = spawn(tsx, [path.join(serverDir, 'tools', 'finish-segments.ts'), '--job', jobId, '--model', process.env.SEGMENT_FINISH_MODEL ?? READ_MODEL, '--in-place'], {
      cwd: serverDir, signal, shell: process.platform === 'win32', env: { ...process.env, PYTHON_BIN },
    });
    let out = '';
    proc.stdout.on('data', d => { out += d.toString(); });
    proc.stderr.on('data', d => { out += d.toString(); });
    proc.on('error', err => { console.warn(`[jobWorker] segment finish skipped: ${err.message}`); resolve(false); });
    proc.on('exit', code => {
      console.log(`[jobWorker] segment finish exit=${code}: ${out.split(/\r?\n/).filter(l => l.startsWith('[finish]')).slice(-3).join(' | ')}`);
      resolve(code === 0);
    });
  });
}

export async function runJob(job: AnalysisJobRow): Promise<void> {
  console.log(`[jobWorker] running job ${job.id} (video=${job.video_id}, preset=${job.preset})`);
  // 長い動画は読み取りも長くかかる（1 秒の動画に 75 秒まで待つ。既定より短くはしない）
  const signal = AbortSignal.timeout(jobTimeoutMs(JOB_TIMEOUT_MS, getVideo(job.video_id)?.duration_sec));

  // 1. preset 解決
  const preset = PRESETS[job.preset];
  if (!preset) {
    markJobError(job.id, `[SPEC] 未知の preset です: ${job.preset}`);
    return;
  }

  // 2. 作業ディレクトリ構築
  const jobDir = jobDirOf(job.id);
  const outDir = path.join(jobDir, 'out');
  const keyframesDir = path.join(outDir, 'keyframes');
  mkdirSync(keyframesDir, { recursive: true });
  writeFileSync(path.join(jobDir, 'spec.md'), job.spec_snapshot, 'utf-8');

  const videoPath = resolveVideoPath(job.video_id);
  if (!videoPath) {
    markJobError(job.id, '[WORKER] 元動画ファイルが見つかりません');
    return;
  }

  // リーダーアンカー: CV 実行前に Claude へ静止画数枚で「リーダーは左右どっちか」を1回だけ聞く。
  // 写真を見れば間違えようがない意味判断を先に固定し、CVはそれを基準に色分け・帰属を行う。
  // claude 不在・判定不能なら null（CV の中央値多数決にフォールバック — 挙動は従来どおり）
  let leaderHint: string | null = null;
  if (preset.stages.leaderAnchor && preset.useClaude && preset.cvSteps.length > 0) {
    try {
      const anchorDir = path.join(outDir, 'anchor');
      mkdirSync(anchorDir, { recursive: true });
      const extractScript = path.resolve(__dirname, '../analysis/extract_keyframes.py');
      await runPython([extractScript, videoPath, anchorDir, 'anchor', '2.0', '5.0', '9.0'], signal);
      const report = await runClaudeAnchorReport(anchorDir, signal);
      leaderHint = report.hint;
      if (leaderHint === null) console.warn(`[jobWorker] leader anchor unavailable after ${report.attempts} attempts (${report.reason}), CV vote fallback`);
    } catch (e) {
      console.warn(`[jobWorker] leader anchor skipped: ${e instanceof Error ? e.message : e}`);
    }
  }

  const ctx: JobContext = {
    jobId: job.id,
    videoPath,
    modelPath: MODEL_PATH,
    jobDir,
    measurementsPath: path.join(outDir, 'measurements.json'),
    debugVideoRawPath: path.join(outDir, 'debug_roi_raw.mp4'),
    skeletonVideoRawPath: path.join(outDir, 'skeleton_raw.mp4'),
    leaderHint,
  };

  // 3. CVパス実行（直列）
  if (preset.cvSteps.length > 0 && !existsSync(MODEL_PATH)) {
    markJobError(job.id, `[CV] YOLO pose model not found: ${MODEL_PATH}。server/CLAUDE.md（その6）の手順でダウンロードしてください`);
    return;
  }
  try {
    for (const step of preset.cvSteps) {
      const scriptPath = path.resolve(__dirname, '../analysis', step.script);
      await runPython([scriptPath, ...step.args(ctx)], signal, f => setJobProgress(job.id, 'cv', f));
    }
    // 左右の入れ替わり（CBL）とターンの前後だけ 25〜30fps で骨格を取り直し、イベントの時刻・回転を決め直す
    // （refine_events.py。10fps の入れ替わりは本当の通過から 0〜1 秒遅れて揺れ、無音の動画のカウントがずれる）。
    // REFINE_EVENTS=1 のときだけ。追加時間は REFINE_BUDGET_SEC で打ち切る。失敗しても 10fps の値のまま続ける
    if (preset.stages.refineEvents && REFINE_EVENTS && preset.cvSteps.some(s => s.script === 'analyze_pair.py') && existsSync(ctx.measurementsPath)) {
      try {
        await runPython([
          path.resolve(__dirname, '../analysis/refine_events.py'),
          ctx.videoPath, ctx.modelPath, ctx.measurementsPath, `--budget-sec=${REFINE_BUDGET_SEC}`,
        ], signal);
      } catch (e) {
        if (signal.aborted) throw e;
        console.warn(`[jobWorker] event refine skipped: ${e instanceof Error ? e.message.slice(-300) : e}`);
      }
    }
    // ターンの回る向き・回転数を Claude に一覧画像で判定させ、自信 medium 以上なら CV の値を上書きする
    // （CV は右回りを左回りと読む誤りが片寄って出る。docs/salsa-knowledge/README.md 反映済み 11）。
    // 失敗・レート制限でも CV の値のまま続ける（レート制限なら後の裁定でも当たり、ジョブごと再試行される）
    if (preset.stages.turnJudge && TURN_JUDGE && preset.useClaude && preset.cvSteps.some(s => s.script === 'analyze_pair.py') && existsSync(ctx.measurementsPath)) {
      try {
        const r = await judgeTurns({
          pythonBin: PYTHON_BIN,
          videoPath: ctx.videoPath,
          tracksPath: ctx.measurementsPath.replace(/\.json$/, '.tracks.json'),
          measurementsPath: ctx.measurementsPath,
          workDir: path.join(outDir, 'turn_judge'),
          signal,
        });
        if (r) console.log(`[jobWorker] turn judge: asked=${r.asked} claude=${Math.round(r.elapsedMs / 1000)}s ${r.merged}`);
      } catch (e) {
        if (signal.aborted) throw e;
        console.warn(`[jobWorker] turn judge skipped: ${e instanceof Error ? e.message.slice(-300) : e}`);
      }
    }
    // ビート格子（ロードマップ③）: 音声を WAV 化して BPM・拍時刻を推定し、
    // measurements.json に beatGrid と各イベントの拍情報を書き加える。
    // 無音・リズム不明瞭でも解析全体は止めない（beatGrid: null になるだけ）
    if (preset.stages.beats && ffmpegPath && existsSync(ctx.measurementsPath)) {
      const audioPath = path.join(outDir, 'audio.wav');
      try {
        await new Promise<void>((resolve, reject) => {
          // aresample=async=1:first_pts=0: 音声が動画より遅れて始まる分（stream の start_time。iPhone の録画で 5〜110 ms）を
          // 頭の無音で埋め、WAV の 0 サンプル目を動画の 0 秒（PTS）にそろえる。無いと拍の時刻がその分早く出る（README 27）
          const proc = spawn(ffmpegPath, ['-y', '-i', ctx.videoPath, '-ac', '1', '-ar', '22050', '-af', 'aresample=async=1:first_pts=0', audioPath], { signal });
          proc.on('error', reject);
          proc.on('exit', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg audio exited ${code}`))));
        });
        await runPython([path.resolve(__dirname, '../analysis/analyze_beats.py'), audioPath, ctx.measurementsPath], signal);
        // On1/On2 材料（ロードマップ⑥）: beatGrid にリーダーのブレークを畳み込んで
        // summary.onBeat（拍ヒストグラム・規則性）を書き足す。tracks.json 原盤から腰Xを読む。
        // beatGrid が無い/リズム不明瞭なら onBeat: null になるだけ（解析は止めない）
        if (preset.stages.onBeat) {
          const tracksPath = ctx.measurementsPath.replace(/\.json$/, '.tracks.json');
          await runPython([path.resolve(__dirname, '../analysis/analyze_onbeat.py'), tracksPath, ctx.measurementsPath], signal);
        }
      } catch (e) {
        console.warn(`[jobWorker] beat grid / onBeat skipped: ${e instanceof Error ? e.message : e}`);
      } finally {
        rmSync(audioPath, { force: true });
      }
    }

    setJobProgress(job.id, 'strips');
    const extractScript = path.resolve(__dirname, '../analysis/extract_keyframes.py');
    // contested 区間があれば各区間の {始点・中間・終点} のキーフレームを書き出す（Claude 裁定用）
    const contested = readContested(ctx.measurementsPath);
    if (preset.stages.contestedFrames && contested.length > 0) {
      const times = contested.flatMap(seg => [seg.from, (seg.from + seg.to) / 2, seg.to]);
      await runPython([extractScript, ctx.videoPath, keyframesDir, 'contested', ...times.map(t => t.toFixed(2))], signal);
    }
    // 技イベント毎に、0.1秒刻みの連続フレームを時刻付きで並べた一覧画像（ストリップ）を1枚書き出す。
    // 旧方式の「入り・最中・出口」の3枚（0.6秒間隔）では回転の向き・回転数・手のつなぎを読み違えていた
    // （9/23 の人手校正で実測）。上限超過時は均等サンプリング（終盤の技が丸ごと消える実測バグの修正）
    const events = readEvents(ctx.measurementsPath);
    const capped = sampleEvenly(events, MAX_EVENT_KEYFRAMES);
    if (events.length > capped.length) {
      console.log(`[jobWorker] event strips sampled: ${capped.length}/${events.length}`);
    }
    if (preset.stages.eventStrips && capped.length > 0) {
      const stripScript = path.resolve(__dirname, '../analysis/make_strips.py');
      // 全フレーム再計測で回転の区間（spin.from〜to）が分かっていれば、その前後まで広げて切り出す
      const specs = capped.map(e => {
        const base = `${e.t.toFixed(2)}:${e.type.toLowerCase()}`;
        return e.spin?.from != null && e.spin?.to != null
          ? `${base}:${(e.spin.from - 0.3).toFixed(2)}:${(e.spin.to + 0.4).toFixed(2)}`
          : base;
      });
      const tracksArg = `--tracks=${ctx.measurementsPath.replace(/\.json$/, '.tracks.json')}`;
      await runPython([stripScript, ctx.videoPath, keyframesDir, tracksArg, ...specs], signal);
    }
    // 技の候補の前後だけでなく、頭から終わりまでの続き写真を作る。無音でも足と技から「1」を出す。失敗しても従来の材料だけで続ける
    if (preset.stages.flowSheets && FLOW_SHEETS && existsSync(ctx.measurementsPath)) {
      try {
        await runPython([path.resolve(__dirname, '../analysis/flow_stage.py'), ctx.videoPath, ctx.modelPath, ctx.measurementsPath,
          `--foot-cache=${path.resolve(__dirname, '../storage/foot', `${job.video_id}.npz`)}`,
          `--counts=${path.resolve(__dirname, '../storage/counts', `${job.video_id}.json`)}`], signal);
      } catch (e) {
        if (signal.aborted) throw e;
        rmSync(path.join(outDir, 'flow'), { recursive: true, force: true });
        console.warn(`[jobWorker] flow sheets skipped: ${e instanceof Error ? e.message.slice(-300) : e}`);
      }
    }
    // ROIデバッグ動画・骨格人形動画（mp4v）をブラウザ再生可能な H.264 へ変換
    setJobProgress(job.id, 'debug');
    if (preset.stages.debugVideos) {
      await transcodeDebugVideo(ctx.debugVideoRawPath, path.join(outDir, 'debug_roi.mp4'), signal);
      await transcodeDebugVideo(ctx.skeletonVideoRawPath, path.join(outDir, 'skeleton.mp4'), signal);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    markJobError(job.id, signal.aborted ? `[TIMEOUT] CVパスがタイムアウトしました` : `[CV] ${msg}`);
    return;
  }

  // 4. Claude 判断（詳細設計 §6。CV計測を踏まえて contested を裁定しレポートを書く）
  if (preset.useClaude) {
    try {
      setJobProgress(job.id, 'claude');
      // 3D の譜面に使う手のつなぎは、本体の読み取りと同時に読ませる（待ち時間を増やさない）
      const dance = preset.stages.flowSheets && FLOW_SHEETS;
      const hands = dance ? startHandReading(ctx.videoPath, ctx.measurementsPath, runPython, signal) : null;
      hands?.catch(() => { /* 本文を待っている間に失敗しても、サーバーを落とさない（下の await で受け取る） */ });
      const r = await runClaude(jobDir, job.spec_snapshot, signal, {
        onImageProgress: (read, total) => setJobProgress(job.id, 'claude', claudeFraction(read, total)),
        promptFile: preset.promptFile, copySalsaKnowledge: preset.copySalsaKnowledge,
        digest: preset.cvSteps.some(s => s.script === 'analyze_pair.py'),
      });
      let normalized: string | null = null;
      let rawResult = r.resultJson;
      let bodyMd = r.reportMd;
      let finishNote = '';
      // 仕上げ: 測った動き・手の読み取り・本文を 1 枚の表で突き合わせて、行を書き直す
      await hands;
      const finished = dance && !!rawResult && await finalReading(ctx.measurementsPath, runPython, signal);
      if (finished) rawResult = readFileSync(path.join(outDir, 'result.json'), 'utf-8');
      if (rawResult && process.env.SEGMENT_FINISH === '1' && await finishWeakSegments(job.id, signal)) {
        rawResult = readFileSync(path.join(jobDirOf(job.id), 'out', 'result.json'), 'utf-8');
        finishNote = segmentFinishNote(path.join(jobDirOf(job.id), 'out', 'finish-summary.json'));
      }
      if (r.resultJson) {
        setJobProgress(job.id, 'moveFrames');
        if (preset.stages.normalizeRoutine) normalized = await normalizeRoutine(job.id, ctx, signal, preset.defaultOnBeat);
        if (finished || r.parts) bodyMd = await writeFinalReport(ctx.measurementsPath, runPython, signal) ?? bodyMd;
        if (preset.stages.moveFrames) await makeMoveFrames(job.id, ctx, signal);
      }
      if (dance) await writeDanceScore(ctx.measurementsPath, runPython, signal);
      setJobProgress(job.id, 'report');
      const reportBody = preset.stages.sceneFrames ? await withSceneFrames(job.id, ctx, bodyMd, signal) : bodyMd;
      const reportMd = reportBody + finishNote + debugVideoSection(job.id);
      const resultJson = normalized ?? rawResult
        ?? JSON.stringify({ pipeline: 'p2-claude', preset: job.preset, note: 'result.json 未生成（report.md のみ）' });
      markJobDone(job.id, resultJson, reportMd);
      console.log(`[jobWorker] job ${job.id} done (claude)`);
    } catch (e) {
      handleClaudeFailure(job, e, signal);
    }
    return;
  }

  // 5. 完了（CVのみプリセット用のフォールバックレポート）
  const { resultJson, reportMd } = buildCvOnlyReport(job, preset.cvSteps.length, ctx.measurementsPath);
  markJobDone(job.id, resultJson, reportMd);
  console.log(`[jobWorker] job ${job.id} done`);
}

/**
 * Claude 実行失敗の5分岐（詳細設計 §6.2）:
 * レート制限→バックオフ付きリトライ / 認証失効→即error（人間の介入が必要）/
 * タイムアウト→リトライ / report未生成・その他→1回だけリトライ→error
 */
function handleClaudeFailure(job: AnalysisJobRow, e: unknown, signal: AbortSignal): void {
  const msg = e instanceof Error ? e.message : String(e);

  if (e instanceof ClaudeAuthError) {
    markJobError(job.id, `[CLAUDE] ${msg}`);
    return;
  }
  if (e instanceof ClaudeRateLimitError) {
    if (job.retry_count >= JOB_MAX_RETRY) {
      markJobError(job.id, `[CLAUDE] レート制限リトライ上限（${JOB_MAX_RETRY}回）に達しました。${msg}`);
      return;
    }
    const backoff = RATE_LIMIT_BACKOFF_MS * (job.retry_count + 1);
    requeueJobForRetry(job.id, new Date(Date.now() + backoff).toISOString());
    console.log(`[jobWorker] job ${job.id} rate-limited, retry in ${Math.round(backoff / 60000)}min`);
    return;
  }
  if (signal.aborted) {
    if (job.retry_count >= 1) {
      markJobError(job.id, `[TIMEOUT] Claude 実行が2回タイムアウトしました`);
      return;
    }
    requeueJobForRetry(job.id, new Date(Date.now() + 60_000).toISOString());
    console.log(`[jobWorker] job ${job.id} timed out, retry once`);
    return;
  }
  // report未生成・その他 exit≠0: 一時失敗として1回だけリトライ
  if (job.retry_count >= 1) {
    markJobError(job.id, `[CLAUDE] ${msg}`);
    return;
  }
  requeueJobForRetry(job.id, new Date(Date.now() + 60_000).toISOString());
  console.log(`[jobWorker] job ${job.id} claude failed, retry once: ${msg.slice(0, 200)}`);
}

/**
 * 技のタイムラインの各場面（**0:16 …** の見出し）の直後に、2人の周りを切り取った連続コマ画像を差し込む。
 * 文章だけでは「ここで何をしているか」が掴みにくいため。失敗してもレポート本文はそのまま使う
 */
async function withSceneFrames(jobId: string, ctx: JobContext, reportMd: string, signal: AbortSignal): Promise<string> {
  const reportPath = path.join(jobDirOf(jobId), 'out', 'report.md');
  try {
    await runPython([
      path.resolve(__dirname, '../analysis/make_report_frames.py'),
      ctx.videoPath,
      ctx.measurementsPath.replace(/\.json$/, '.tracks.json'),
      reportPath,
      path.join(jobDirOf(jobId), 'out', 'report_frames'),
      `/analysis-output/${jobId}/out/report_frames`,
    ], signal);
    return readFileSync(reportPath, 'utf-8');
  } catch (e) {
    console.warn(`[jobWorker] scene frames skipped: ${e instanceof Error ? e.message : e}`);
    return reportMd;
  }
}

/**
 * result.json の routine を振付シートとして踊れる形に整える（normalize_routine.py）:
 * 技の頭を 8 カウントの頭へ寄せて counts を時間と合わせ、細切れ・重複の行をまとめ、回転数の上限・技名の長さを抑え、
 * カウントごとの男女の動き（steps）を付ける。整えた result.json の中身を返す。失敗したら null（元のまま使う）
 */
async function normalizeRoutine(
  jobId: string, ctx: JobContext, signal: AbortSignal, defaultOnBeat?: 'on1' | 'on2',
): Promise<string | null> {
  const resultPath = path.join(jobDirOf(jobId), 'out', 'result.json');
  try {
    writeHandLeadIn(ctx.measurementsPath);   // 冒頭の手の推定（summary.handLeadIn）。無ければ normalize は上書きしない
    await runPython([
      path.resolve(__dirname, '../analysis/normalize_routine.py'),
      resultPath,
      ctx.measurementsPath,
      ...(defaultOnBeat ? [`--default-onbeat=${defaultOnBeat}`] : []),
    ], signal);
    return readFileSync(resultPath, 'utf-8');
  } catch (e) {
    console.warn(`[jobWorker] routine normalize skipped: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * 振付シート用に、result.json の routine.moves の技ごとに連続コマ画像を1枚ずつ作る
 * （out/move_frames/<NN>_<start>.jpg と index.json。フロントの ReportModal が読む）。
 * routine が無い・失敗してもジョブは止めない
 */
async function makeMoveFrames(jobId: string, ctx: JobContext, signal: AbortSignal): Promise<void> {
  const outDir = path.join(jobDirOf(jobId), 'out');
  try {
    await runPython([
      path.resolve(__dirname, '../analysis/make_move_frames.py'),
      ctx.videoPath,
      ctx.measurementsPath.replace(/\.json$/, '.tracks.json'),
      path.join(outDir, 'result.json'),
      ctx.measurementsPath,
      path.join(outDir, 'move_frames'),
      `/analysis-output/${jobId}/out/move_frames`,
    ], signal);
  } catch (e) {
    console.warn(`[jobWorker] move frames skipped: ${e instanceof Error ? e.message : e}`);
  }
}

/** デバッグ動画・骨格人形動画が生成されていればレポート末尾に案内を付ける（CV/Claude 両パス共通） */
function debugVideoSection(jobId: string): string {
  const lines: string[] = [];
  if (existsSync(path.join(jobDirOf(jobId), 'out/debug_roi.mp4'))) {
    lines.push(
      `検出の可視化: [debug_roi.mp4](/analysis-output/${jobId}/out/debug_roi.mp4)`,
      `（金枠=ROI、青=Leader、ピンク=Follower、赤枠=除外した背景人物）`,
    );
  }
  if (existsSync(path.join(jobDirOf(jobId), 'out/skeleton.mp4'))) {
    lines.push(
      ``, `骨格人形での踊りの再現: [skeleton.mp4](/analysis-output/${jobId}/out/skeleton.mp4)`,
      `（実写なし。青=Leader、ピンク=Follower、技ラベル付き）`,
    );
  }
  if (lines.length === 0) return '';
  return ['', '', '## 動画', '', ...lines].join('\n');
}

const MAX_EVENT_KEYFRAMES = 24; // 一覧画像（ストリップ）を書き出す技イベント数の上限（1件1枚。1分程度の動画なら全候補を覆う）

/** 配列を先頭・末尾を含む均等間隔で最大 max 件に間引く */
function sampleEvenly<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let i = 0; i < max; i++) {
    out.push(items[Math.round((i * (items.length - 1)) / (max - 1))]);
  }
  return out;
}

interface ContestedSeg { from: number; to: number; reason: string }

interface TechniqueEvent {
  t: number; type: string; by: string; rotations?: number; hold?: string | null;
  spin?: { from?: number; to?: number } | null;
}

interface MeasurementsSummary {
  slot0?: { shrMean: number | null; shrStd: number | null; samples: number; samplesAll?: number };
  slot1?: { shrMean: number | null; shrStd: number | null; samples: number; samplesAll?: number };
  verdictByRule?: {
    leaderExists: boolean;
    separation: number | null;
    highMean: number | null;
    lowMean: number | null;
    confidence: number;
    basis: string;
    leaderAtStart: { side: 'left' | 'right'; t: number } | null;
    highSideConsistency: number | null;
  };
  reliability?: { cleanPairFrames: number; allPairFrames: number; cleanRatio: number };
  contested?: ContestedSeg[];
  contestedDropped?: number;
  events?: TechniqueEvent[];
}

function readContested(measurementsPath: string): ContestedSeg[] {
  try {
    const data = JSON.parse(readFileSync(measurementsPath, 'utf-8')) as { summary?: MeasurementsSummary };
    return data.summary?.contested ?? [];
  } catch {
    return [];
  }
}

function readEvents(measurementsPath: string): TechniqueEvent[] {
  try {
    const data = JSON.parse(readFileSync(measurementsPath, 'utf-8')) as { summary?: MeasurementsSummary };
    return data.summary?.events ?? [];
  } catch {
    return [];
  }
}

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** CV計測のみのレポート（useClaude:false のプリセット用） */
function buildCvOnlyReport(job: AnalysisJobRow, cvStepCount: number, measurementsPath: string): { resultJson: string; reportMd: string } {
  if (cvStepCount === 0 || !existsSync(measurementsPath)) {
    // 配管テスト（CV未配線プリセット）
    return {
      resultJson: JSON.stringify({ pipeline: 'p0-plumbing', preset: job.preset, cvSteps: cvStepCount, hasMeasurements: false }),
      reportMd: [
        `# 解析レポート（配管テスト）`,
        ``,
        `- ジョブID: ${job.id}`,
        `- preset: ${job.preset}`,
        ``,
        `このジョブはパイプライン配管の疎通確認です。CV解析・LLM判断は未配線です。`,
      ].join('\n'),
    };
  }

  let summary: MeasurementsSummary = {};
  try {
    summary = (JSON.parse(readFileSync(measurementsPath, 'utf-8')) as { summary?: MeasurementsSummary }).summary ?? {};
  } catch { /* 壊れていても素のレポートを出す */ }

  const verdict = summary.verdictByRule;
  const contested = summary.contested ?? [];
  const rel = summary.reliability;
  const noPairs = (rel?.allPairFrames ?? 0) === 0;
  const leaderLabel = noPairs
    ? '判定不可（2人同時に検出できたフレームがありません）'
    : verdict?.leaderExists
      ? `SHRが高い側（分離 ${verdict.separation}、開始時は画面${verdict.leaderAtStart?.side === 'left' ? '左' : '右'}の人物）`
      : '判定できず（拮抗 — SHR分離が閾値未満）';

  const lines = [
    `# 解析レポート（CV計測のみ・LLM判断はP2で有効化）`,
    ``,
    `## サマリ`,
    ``,
    `- **Leader（ルールベースSHR判定）**: ${leaderLabel}`,
    `- 自信度: ${verdict ? Math.round(verdict.confidence * 100) : 0}%`,
    `- SHR: 高い側 ${verdict?.highMean ?? '—'} / 低い側 ${verdict?.lowMean ?? '—'}（フレーム内比較 — 人物追跡に依存しない）`,
    `- 判定母集団: ${verdict?.basis === 'clean' ? `クリーンフレームのみ（${rel?.cleanPairFrames ?? 0}フレーム、オクルージョン除外）` : verdict?.basis === 'all_frames_fallback' ? `全フレーム（クリーン不足のためフォールバック、${rel?.allPairFrames ?? 0}フレーム）` : '—'}`,
    `- クリーン率: ${rel ? Math.round(rel.cleanRatio * 100) : 0}%（低いほどオクルージョンが多くルールベースの信頼度が下がる）`,
    `- 高SHR側の位置一貫性: ${verdict?.highSideConsistency != null ? Math.round(verdict.highSideConsistency * 100) + '%' : '—'}（低い＝交差が多い動画）`,
    ``,
  ];
  if (contested.length > 0) {
    lines.push(`## 判定が難しかった区間（contested）`, ``, `| 区間 | 理由 |`, `|---|---|`);
    for (const seg of contested) {
      lines.push(`| ${fmtTime(seg.from)}〜${fmtTime(seg.to)} | ${seg.reason} |`);
    }
    if (summary.contestedDropped) {
      lines.push(``, `※ 他に ${summary.contestedDropped} 区間が上限超過で省略されています`);
    }
    lines.push(``, `キーフレームは out/keyframes/ に書き出し済み。P2 で Claude が裁定します。`);
  } else if (noPairs) {
    lines.push(`2人を同時に検出できなかったため判定できません。動画にペアが映っているか確認してください。`);
  } else {
    lines.push(`拮抗区間はありませんでした（ルールベース判定のみで確定）。`);
  }

  lines.push(debugVideoSection(job.id));

  return {
    resultJson: JSON.stringify({
      pipeline: 'p1-cv',
      preset: job.preset,
      verdictByRule: verdict ?? null,
      reliability: rel ?? null,
      contested,
    }),
    reportMd: lines.join('\n'),
  };
}

/** originals ディレクトリから動画ファイルの実パスを解決する（拡張子はDBの original_filename 由来） */
function resolveVideoPath(videoId: string): string | null {
  // routes/videos.ts と同じ規約: ORIGINALS_DIR/<id><ext>
  const originalsDir = path.resolve(__dirname, '../storage/originals');
  const row = getVideo(videoId);
  if (!row) return null;
  const ext = path.extname(row.original_filename) || '.mp4';
  const p = path.join(originalsDir, `${videoId}${ext}`);
  return existsSync(p) ? p : null;
}

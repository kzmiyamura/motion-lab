/**
 * ThinkCentre 自宅サーバー（server/）との通信。
 *   VITE_HOME_SERVER_URL — Cloudflare Tunnel 経由の公開URL（末尾スラッシュなし）
 */

export class HomeServerApiError extends Error {
  /** HTTP ステータス（通信エラーなど、応答が無いときは未指定） */
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** ユーザーがアップロードを止めた（AbortSignal）。エラー表示は出さず、続きは次回に再開できる */
export class UploadAbortedError extends Error {
  constructor() { super('アップロードを中断しました'); this.name = 'AbortError'; }
}

/** 書き込み系APIの共有トークン（server 側の API_WRITE_TOKEN と同値を設定） */
const WRITE_TOKEN = (import.meta.env.VITE_HOME_SERVER_TOKEN ?? '') as string;

/** 書き込み系リクエストに付与する認証ヘッダ。トークン未設定時は空（サーバー側も素通し設定のはず） */
export function authHeaders(): Record<string, string> {
  return WRITE_TOKEN ? { Authorization: `Bearer ${WRITE_TOKEN}` } : {};
}

/** uploadVideoToHomeServer の進捗情報（googleDrive.ts の UploadStats と同構造） */
/**
 * 送信の状態。waiting-network = 電波待ち（オフライン）、retrying = 失敗して待ってから再試行、
 * confirming = 推定の上限に張り付いたまま 20 秒以上たち、届いたかサーバーの確認を待っている
 */
export type HomeUploadState = 'sending' | 'waiting-network' | 'retrying' | 'confirming';
/** 推定が上限に張り付いたままこの時間たったら、表示を「確認待ち」にする */
export const CONFIRMING_AFTER_MS = 20_000;

export interface HomeUploadStats {
  percent: number;
  loaded: number;
  total: number;
  speedBps: number;
  etaSec: number;
  /** 送信の状態（電波待ち・再試行を画面に出すため） */
  state: HomeUploadState;
  /** 再開したとき、すでに送信済みだった量（バイト）。新規は 0 */
  resumedBytes: number;
}

export interface HomeServerVideo {
  id: string;
  title: string;
  status: 'processing' | 'ready' | 'error';
  durationSec: number | null;
  thumbnailUrl: string | null;
  hlsUrl: string | null;
  errorMessage: string | null;
  /** 変換中の進捗 0〜99。取れないときは null/未指定（「変換中…」のまま） */
  progress?: number | null;
  folderId: string | null;
  /** 「今日の練習」⭐ を付けた日時（ISO）。付いていなければ null/未指定 */
  pinnedAt?: string | null;
  createdAt: string;
}

export interface HomeServerFolder {
  id: string;
  name: string;
  createdAt: string;
}

/** 再試行の待ち時間: 1 秒から倍々に増やし、上限 30 秒。あきらめずに何度でも再試行する */
export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 30_000;
export const retryDelayMs = (attempt: number) => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempt - 1));
/** 再試行しても直らない応答（認証・上限・セッション消失・チャンク不正）。これだけは打ち切る */
const FATAL_STATUS = new Set([400, 401, 403, 404, 413]);
/** 途中再開用: ファイルごとの uploadId を覚えておく localStorage キー */
const RESUME_KEY_PREFIX = 'motionlab-home-upload:';

function resumeKeyOf(file: File): string {
  return `${RESUME_KEY_PREFIX}${file.name}:${file.size}:${file.lastModified}`;
}

function loadResumeId(file: File): string | null {
  try { return localStorage.getItem(resumeKeyOf(file)); } catch { return null; }
}

function saveResumeId(file: File, uploadId: string | null): void {
  try {
    if (uploadId) localStorage.setItem(resumeKeyOf(file), uploadId);
    else localStorage.removeItem(resumeKeyOf(file));
  } catch { /* 保存できなくても再開できないだけ */ }
}

async function postJson<T>(url: string, body: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({})) as T;
  return { status: res.status, data };
}

/** 送信が進まないまま この時間が過ぎたら、そのチャンクを打ち切って送り直す */
const CHUNK_STALL_MS = 60_000;

/** 1チャンクを XHR で PUT する（進捗取得のため fetch ではなく XHR） */
function putChunk(url: string, blob: Blob, onLoaded: (loaded: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new UploadAbortedError()); return; }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    const auth = authHeaders();
    if (auth.Authorization) xhr.setRequestHeader('Authorization', auth.Authorization);

    // 回線が詰まって進捗が止まったまま待ち続けないよう、無進捗を監視する。
    // ただし iOS Safari は送信バッファに積んだ時点で loaded=全量を報告し、その後は実送信が終わるまで
    // progress が来ない。全量報告後も監視すると正常な送信を打ち切ってしまうので、全量報告後は監視しない
    let lastProgressAt = Date.now();
    let fullyReported = false;
    let stalled = false;
    const watchdog = setInterval(() => {
      if (!fullyReported && Date.now() - lastProgressAt > CHUNK_STALL_MS) {
        stalled = true;
        xhr.abort();
      }
    }, 5000);
    let userAborted = false;
    const onAbortSignal = () => { userAborted = true; xhr.abort(); };
    signal?.addEventListener('abort', onAbortSignal);
    const finish = (fn: () => void) => { clearInterval(watchdog); signal?.removeEventListener('abort', onAbortSignal); fn(); };

    xhr.upload.addEventListener('progress', e => {
      lastProgressAt = Date.now();
      if (e.loaded >= blob.size) fullyReported = true;
      onLoaded(e.loaded);
    });
    xhr.addEventListener('load', () => finish(() => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new HomeServerApiError(`アップロード失敗: HTTP ${xhr.status}`, xhr.status));
    }));
    xhr.addEventListener('error', () => finish(() =>
      reject(new HomeServerApiError('アップロード中にネットワークエラーが発生しました')),
    ));
    xhr.addEventListener('abort', () => finish(() =>
      reject(userAborted
        ? new UploadAbortedError()
        : new HomeServerApiError(stalled ? '送信が1分以上進まなかったため中断しました' : 'アップロードが中断されました')),
    ));
    xhr.send(blob);
  });
}

/** 中止できる待ち */
function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new UploadAbortedError()); return; }
    const onAbort = () => { clearTimeout(t); reject(new UploadAbortedError()); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/** オンラインに戻る（online イベント）まで待つ。中止できる */
function waitOnline(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new UploadAbortedError()); return; }
    const cleanup = () => { window.removeEventListener('online', onOnline); signal?.removeEventListener('abort', onAbort); };
    const onOnline = () => { cleanup(); resolve(); };
    const onAbort = () => { cleanup(); reject(new UploadAbortedError()); };
    window.addEventListener('online', onOnline);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * send が成功するまで、あきらめずに何度でも送り直す（電波の悪い場所向け）。
 * - オフライン（navigator.onLine === false）の間は送らずに待ち、online イベントで即座に再開する。
 * - 失敗したら待ち時間を倍々に増やして（上限 30 秒）再試行する。回数の上限は無い。
 * - 認証・上限・セッション消失など、再試行しても直らない応答（FATAL_STATUS）だけは打ち切る。
 * - signal が中止されたら UploadAbortedError で止まる。
 */
export async function sendWithRetry(
  send: () => Promise<void>,
  opts: { signal?: AbortSignal; onState?: (s: HomeUploadState) => void } = {},
): Promise<void> {
  const { signal, onState } = opts;
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) throw new UploadAbortedError();
    if (!isOnline()) {
      onState?.('waiting-network');
      await waitOnline(signal);
      attempt = 0;
    }
    onState?.('sending');
    try {
      await send();
      return;
    } catch (e) {
      if (signal?.aborted || e instanceof UploadAbortedError) throw new UploadAbortedError();
      if (e instanceof HomeServerApiError && e.status !== undefined && FATAL_STATUS.has(e.status)) throw e;
      attempt++;
      if (!isOnline()) continue;              // 電波が切れたのなら、上で戻るのを待つ
      onState?.('retrying');
      await waitMs(retryDelayMs(attempt), signal);
    }
  }
}

/** sendWithRetry で結果を返せるようにしたもの（開始・結合の POST 用） */
async function retryRequest<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const box: { v?: T } = {};
  await sendWithRetry(async () => { box.v = await fn(); }, { signal });
  return box.v as T;
}

/** 送信中に画面を消させない（Screen Wake Lock）。表示に戻ったら取り直す。戻り値で解放。非対応の端末では何もしない */
export function keepScreenAwake(): () => void {
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return () => {};
  let sentinel: WakeLockSentinel | null = null;
  let released = false;
  const acquire = async () => {
    if (released || sentinel) return;
    try {
      const s = await navigator.wakeLock.request('screen');
      if (released) { void s.release().catch(() => {}); return; }
      sentinel = s;
      s.addEventListener('release', () => { if (sentinel === s) sentinel = null; });
    } catch { /* 権限拒否・省電力モードなど。送信は続ける */ }
  };
  const onVisible = () => { if (document.visibilityState === 'visible') void acquire(); };
  document.addEventListener('visibilitychange', onVisible);
  void acquire();
  return () => {
    released = true;
    document.removeEventListener('visibilitychange', onVisible);
    void sentinel?.release().catch(() => {});
    sentinel = null;
  };
}

/**
 * ファイルの指紋: 先頭 1MB・末尾 1MB・サイズから作る SHA-256（16 進）。
 * 写真から選び直すと lastModified や名前が変わっても、同じ動画なら同じ値になる。作れない環境では undefined。
 */
export async function fileFingerprint(file: Blob): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return undefined;
    const MB = 1024 * 1024;
    const head = await file.slice(0, MB).arrayBuffer();
    const tail = await file.slice(Math.max(0, file.size - MB)).arrayBuffer();
    const buf = new Uint8Array(8 + head.byteLength + tail.byteLength);
    new DataView(buf.buffer).setBigUint64(0, BigInt(file.size));
    buf.set(new Uint8Array(head), 8);
    buf.set(new Uint8Array(tail), 8 + head.byteLength);
    const digest = new Uint8Array(await subtle.digest('SHA-256', buf));
    return [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

export interface UploadOptions {
  /** 中止（ユーザーのキャンセル）。受信済みの分は残るので、同じファイルで続きから再開できる */
  signal?: AbortSignal;
  /** セッション（uploadId）が決まったとき。再読み込み後の再開用の記録に使う */
  onSession?: (uploadId: string) => void;
}

/**
 * 動画ファイルを ThinkCentre サーバーへ分割アップロードする。
 * relay（Cloudflare Pages）の 100MB/リクエスト上限を避けるため、サーバー指定のサイズ（4MB）に分けて送る。
 * チャンクはあきらめずに何度でも送り直し（上限 30 秒の指数待ち）、電波が無い間は待つ。
 * 同じファイルを選び直せば受信済みの分を飛ばして再開する（localStorage の鍵、無ければファイルの指紋でサーバーが照合）。
 * @returns アップロードされた動画の id
 */
export async function uploadVideoToHomeServer(
  baseUrl: string,
  file: File,
  onProgress?: (stats: HomeUploadStats) => void,
  options: UploadOptions = {},
): Promise<string> {
  const { signal } = options;
  if (signal?.aborted) throw new UploadAbortedError();
  const releaseWake = keepScreenAwake();
  try {
    return await uploadInner(baseUrl, file, onProgress, options);
  } finally {
    releaseWake();
  }
}

async function uploadInner(
  baseUrl: string,
  file: File,
  onProgress: ((stats: HomeUploadStats) => void) | undefined,
  { signal, onSession }: UploadOptions,
): Promise<string> {
  // 1. 前回の続きがあれば再開、無ければ新規開始（サーバーも同じファイルの未完了を探して返す）
  let uploadId = loadResumeId(file);
  let chunkSize = 0;
  let totalChunks = 0;
  let received = new Set<number>();
  if (uploadId) {
    const res = await fetch(`${baseUrl}/api/uploads/${uploadId}`, { signal }).catch(() => null);
    if (res?.ok) {
      const data = await res.json() as { chunkSize: number; totalChunks: number; receivedChunks: number[] };
      ({ chunkSize, totalChunks } = data);
      received = new Set(data.receivedChunks);
    } else {
      uploadId = null;
    }
  }
  if (signal?.aborted) throw new UploadAbortedError();
  if (!uploadId) {
    const fingerprint = await fileFingerprint(file);
    // 開始の POST も、電波が悪くても粘る（致命的な応答だけ打ち切る）
    type StartData = { uploadId?: string; chunkSize?: number; totalChunks?: number; receivedChunks?: number[]; resumed?: boolean; message?: string; error?: string };
    const { status, data } = await retryRequest(async () => {
      let r;
      try {
        r = await postJson<StartData>(
          `${baseUrl}/api/uploads`,
          { filename: file.name, title: file.name, size: file.size, ...(fingerprint ? { fingerprint } : {}) },
        );
      } catch {
        throw new HomeServerApiError('アップロードの開始で通信エラーが発生しました');
      }
      if (r.status >= 500) throw new HomeServerApiError(`アップロード開始に失敗しました: HTTP ${r.status}`, r.status);
      return r;
    }, signal);
    if (status < 200 || status >= 300 || !data.uploadId || !data.chunkSize || !data.totalChunks) {
      throw new HomeServerApiError(data.message ?? `アップロード開始に失敗しました: HTTP ${status}`, status);
    }
    uploadId = data.uploadId;
    chunkSize = data.chunkSize;
    totalChunks = data.totalChunks;
    // 古いサーバーは receivedChunks を返さない（= 新規）
    received = new Set(Array.isArray(data.receivedChunks) ? data.receivedChunks : []);
    saveResumeId(file, uploadId);
  }
  const id = uploadId as string;
  onSession?.(id);

  // 2. 未受信のチャンクを順に送る
  const startTime = Date.now();
  const alreadyLoaded = [...received].reduce(
    (sum, i) => sum + Math.min(chunkSize, file.size - i * chunkSize), 0,
  );
  const resumedBytes = alreadyLoaded;
  let doneBytes = alreadyLoaded;
  // 表示は後戻りさせない。iOS Safari はチャンクを送信バッファに積んだ時点で全量を報告し、
  // 送り直し（再試行）が入るとそのチャンクの先頭まで戻るため、そのままだとバーが 0 に戻って見える
  let shownLoaded = alreadyLoaded;
  // iOS Safari はチャンクを送信バッファに積んだ瞬間に loaded=全量を報告し、実送信が終わるまで
  // 何も来ない。報告をそのまま使うとバーが 1 チャンク分先へ飛んで止まって見えるので、
  // 送信中の量は「実測の速さ × 経過時間」で上限をかけ、タイマーで少しずつ進める
  let chunkSize_ = 0;
  let chunkStart = Date.now();
  let lastInFlight = 0;
  let state: HomeUploadState = 'sending';
  let cappedSince: number | null = null;
  let sentBytes = 0;   // この回に送り終えたバイト数（速さの実測用）
  let sentMs = 0;
  const estimateInFlight = (reported: number) => {
    const elapsed = Date.now() - chunkStart;
    const cap = sentMs > 0
      ? (sentBytes / sentMs) * elapsed                            // 実測の速さで送れたはずの量
      : chunkSize_ * (1 - Math.exp(-elapsed / 60_000));           // まだ実測が無い: 1 分程度で近づく
    return Math.min(reported, cap, chunkSize_ * 0.98);
  };
  const report = (inFlight: number) => {
    lastInFlight = inFlight;
    const est = estimateInFlight(inFlight);
    shownLoaded = Math.max(shownLoaded, doneBytes + est);
    // 推定が上限（チャンクの 98%）に張り付いている間は、止まって見える。20 秒続いたら「確認待ち」と出す
    const capped = chunkSize_ > 0 && est >= chunkSize_ * 0.98 - 1;
    if (!capped) cappedSince = null;
    else if (cappedSince === null) cappedSince = Date.now();
    const shownState: HomeUploadState =
      state === 'sending' && cappedSince !== null && Date.now() - cappedSince >= CONFIRMING_AFTER_MS ? 'confirming' : state;
    const loaded = shownLoaded;
    const elapsedSec = (Date.now() - startTime) / 1000;
    const speedBps = elapsedSec > 0 ? (loaded - alreadyLoaded) / elapsedSec : 0;
    onProgress?.({
      percent: Math.min(99, Math.round((loaded / file.size) * 100)), // 100% は結合完了後
      loaded,
      total: file.size,
      speedBps,
      etaSec: speedBps > 0 ? (file.size - loaded) / speedBps : 0,
      state: shownState,
      resumedBytes,
    });
  };
  const setState = (s: HomeUploadState) => { if (state !== s) { state = s; report(lastInFlight); } };
  report(0);
  const ticker = setInterval(() => report(lastInFlight), 1000);

  try {
    for (let i = 0; i < totalChunks; i++) {
      if (received.has(i)) continue;
      const blob = file.slice(i * chunkSize, Math.min(file.size, (i + 1) * chunkSize));
      chunkSize_ = blob.size;
      await sendWithRetry(() => {
        chunkStart = Date.now();
        lastInFlight = 0;
        cappedSince = null;
        return putChunk(`${baseUrl}/api/uploads/${uploadId}/chunks/${i}`, blob, report, signal);
      }, { signal, onState: s => { if (s !== 'sending') report(0); setState(s); } });
      sentBytes += blob.size;
      sentMs += Date.now() - chunkStart;
      doneBytes += blob.size;
      lastInFlight = 0;
      report(0);
    }
  } finally {
    clearInterval(ticker);
  }

  // 3. サーバー側で結合して登録（ここも電波が悪くても粘る）
  const { status, data } = await retryRequest(async () => {
    let r;
    try {
      r = await postJson<{ id?: string; error?: string }>(`${baseUrl}/api/uploads/${uploadId}/complete`, {});
    } catch {
      throw new HomeServerApiError('保存の仕上げで通信エラーが発生しました');
    }
    // 結合そのものの失敗（500）は繰り返しても直らないので打ち切る。ゲートウェイの一時的な失敗だけ送り直す
    if (r.status === 502 || r.status === 503 || r.status === 504 || (r.status >= 520 && r.status <= 524)) {
      throw new HomeServerApiError(`保存の仕上げに失敗しました: HTTP ${r.status}`, r.status);
    }
    return r;
  }, signal);
  if (status < 200 || status >= 300 || !data.id) {
    throw new HomeServerApiError(`保存の仕上げに失敗しました: ${data.error ?? `HTTP ${status}`}`, status);
  }
  saveResumeId(file, null);
  onProgress?.({ percent: 100, loaded: file.size, total: file.size, speedBps: 0, etaSec: 0, state: 'sending', resumedBytes });
  return data.id;
}

export async function listHomeServerVideos(baseUrl: string): Promise<HomeServerVideo[]> {
  const res = await fetch(`${baseUrl}/api/videos`);
  if (!res.ok) throw new HomeServerApiError(`一覧取得に失敗しました: HTTP ${res.status}`);
  const data = await res.json() as { videos: HomeServerVideo[] };
  return data.videos ?? [];
}

/** 1 本だけ取得。サーバーに無い（消された）ときは null。通信エラーは例外 */
export async function getHomeServerVideo(baseUrl: string, id: string): Promise<HomeServerVideo | null> {
  const res = await fetch(`${baseUrl}/api/videos/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new HomeServerApiError(`動画の取得に失敗しました: HTTP ${res.status}`);
  return await res.json() as HomeServerVideo;
}

export function resolveHomeServerUrl(baseUrl: string, path: string | null): string | null {
  if (!path) return null;
  return `${baseUrl}${path}`;
}

export async function deleteHomeServerVideo(baseUrl: string, id: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/videos/${id}`, { method: 'DELETE', headers: authHeaders() });
  if (!res.ok) throw new HomeServerApiError(`削除に失敗しました: HTTP ${res.status}`);
}

export async function updateHomeServerVideo(
  baseUrl: string,
  id: string,
  fields: { title?: string; folderId?: string | null; pinned?: boolean },
): Promise<void> {
  const res = await fetch(`${baseUrl}/api/videos/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(fields),
  });
  if (!res.ok) throw new HomeServerApiError(`更新に失敗しました: HTTP ${res.status}`);
}

export async function listHomeServerFolders(baseUrl: string): Promise<HomeServerFolder[]> {
  const res = await fetch(`${baseUrl}/api/folders`);
  if (!res.ok) throw new HomeServerApiError(`フォルダ一覧の取得に失敗しました: HTTP ${res.status}`);
  const data = await res.json() as { folders: HomeServerFolder[] };
  return data.folders ?? [];
}

export async function createHomeServerFolder(baseUrl: string, name: string): Promise<HomeServerFolder> {
  const res = await fetch(`${baseUrl}/api/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new HomeServerApiError(`フォルダ作成に失敗しました: HTTP ${res.status}`);
  return res.json();
}

export async function deleteHomeServerFolder(baseUrl: string, id: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/folders/${id}`, { method: 'DELETE', headers: authHeaders() });
  if (!res.ok) throw new HomeServerApiError(`フォルダ削除に失敗しました: HTTP ${res.status}`);
}

export interface RotationSample {
  t: number;
  angleDeg: number;
}

export interface RotationAnalysis {
  status: 'processing' | 'ready' | 'error';
  fps: number | null;
  totalFrames: number | null;
  detectedFrames: number | null;
  samples: RotationSample[] | null;
  errorMessage: string | null;
  updatedAt: string;
}

/** 回転角度解析を開始する（ThinkCentre上でPythonが実行される。数十秒〜かかる） */
export async function startRotationAnalysis(baseUrl: string, videoId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/videos/${videoId}/analyze`, { method: 'POST' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string; message?: string };
    throw new HomeServerApiError(body.message ?? body.error ?? `解析開始に失敗しました: HTTP ${res.status}`);
  }
}

/** null は「まだ一度も解析していない」（404） */
export async function fetchRotationAnalysis(baseUrl: string, videoId: string): Promise<RotationAnalysis | null> {
  const res = await fetch(`${baseUrl}/api/videos/${videoId}/analysis`);
  if (res.status === 404) return null;
  if (!res.ok) throw new HomeServerApiError(`解析結果の取得に失敗しました: HTTP ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// フォルダ別MD解析指示書パイプライン（docs/folder-analysis-detailed-design.md §9.1）
// ---------------------------------------------------------------------------

export interface FolderSpec {
  markdown: string;
  preset: string;
  version: number;
}

export interface AnalysisJob {
  id: string;
  videoId: string;
  status: 'queued' | 'running' | 'done' | 'error';
  preset: string;
  retryCount: number;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** 実行中の進捗 0〜99（取れなければ null/未指定） */
  progress?: number | null;
  /** 待ちのとき、先に処理される件数（実行中 + 先に積まれた待ち） */
  queueAhead?: number | null;
}

export interface AnalysisJobDetail extends AnalysisJob {
  reportMd: string | null;
  resultJson: string | null;
  specSnapshot: string;
}

/** null は「指示書がまだ無い」（404） */
export async function getFolderSpec(baseUrl: string, folderId: string): Promise<FolderSpec | null> {
  const res = await fetch(`${baseUrl}/api/folders/${folderId}/spec`);
  if (res.status === 404) return null;
  if (!res.ok) throw new HomeServerApiError(`指示書の取得に失敗しました: HTTP ${res.status}`);
  return res.json();
}

export async function putFolderSpec(baseUrl: string, folderId: string, markdown: string): Promise<FolderSpec> {
  const res = await fetch(`${baseUrl}/api/folders/${folderId}/spec`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ markdown }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new HomeServerApiError(body.error ?? `指示書の保存に失敗しました: HTTP ${res.status}`);
  }
  return res.json();
}

export async function reanalyzeVideo(baseUrl: string, videoId: string): Promise<{ jobId: string }> {
  const res = await fetch(`${baseUrl}/api/videos/${videoId}/reanalyze`, { method: 'POST', headers: authHeaders() });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new HomeServerApiError(body.error ?? `再解析の開始に失敗しました: HTTP ${res.status}`);
  }
  return res.json();
}

export async function reanalyzeFolder(baseUrl: string, folderId: string): Promise<{ jobIds: string[] }> {
  const res = await fetch(`${baseUrl}/api/folders/${folderId}/reanalyze`, { method: 'POST', headers: authHeaders() });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new HomeServerApiError(body.error ?? `再解析の開始に失敗しました: HTTP ${res.status}`);
  }
  return res.json();
}

export async function listVideoJobs(baseUrl: string, videoId: string): Promise<AnalysisJob[]> {
  const res = await fetch(`${baseUrl}/api/videos/${videoId}/jobs`);
  if (!res.ok) throw new HomeServerApiError(`ジョブ一覧の取得に失敗しました: HTTP ${res.status}`);
  const data = await res.json() as { jobs: AnalysisJob[] };
  return data.jobs ?? [];
}

/** ライブラリのカード1枚分のジョブ状況。latest は最新ジョブ、lastDone は最新の成功ジョブ（無ければ undefined） */
export interface VideoJobSummary {
  latest: AnalysisJob;
  lastDone: AnalysisJob | undefined;
}

/** listVideoJobs の結果（新しい順）から、最新ジョブと最新の成功ジョブを取り出す。ジョブが無ければ undefined */
export function summarizeVideoJobs(jobs: AnalysisJob[]): VideoJobSummary | undefined {
  if (jobs.length === 0) return undefined;
  return { latest: jobs[0], lastDone: jobs.find(j => j.status === 'done') };
}

/** Claude のレート制限・使用量上限（429 / session limit 等）による失敗か */
export function isRateLimitError(message: string | null): boolean {
  return message != null && /レート制限|上限|rate.?limit|usage limit|session limit|\b429\b/i.test(message);
}

/**
 * 最新ジョブが成功していないが前回の成功結果を表示しているときの注記。
 * 最新ジョブ自体が成功なら null
 */
export function staleReportNote(latest: AnalysisJob): string | null {
  if (latest.status === 'queued') return `再解析待ち${latest.queueAhead ? `（あと${latest.queueAhead}件）` : ''}（前回の結果を表示中）`;
  if (latest.status === 'running') return `再解析中${latest.progress != null ? ` ${latest.progress}%` : '…'}（前回の結果を表示中）`;
  if (latest.status === 'error') {
    return isRateLimitError(latest.errorMessage)
      ? '再解析は上限で失敗（前回の結果を表示中）'
      : '再解析は失敗（前回の結果を表示中）';
  }
  return null;
}

export async function getJobDetail(baseUrl: string, jobId: string): Promise<AnalysisJobDetail> {
  const res = await fetch(`${baseUrl}/api/jobs/${jobId}`);
  if (!res.ok) throw new HomeServerApiError(`ジョブの取得に失敗しました: HTTP ${res.status}`);
  return res.json();
}

// --- URL からの動画取り込み（取込タブ）。パスワードはサーバーが持ち、ここでは毎回ヘッダで送るだけ ---

export interface CaptureItem {
  id: string;
  url: string;
  folderId: string | null;
  status: 'queued' | 'running' | 'done' | 'error';
  videoId: string | null;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

async function captureError(res: Response, fallback: string): Promise<HomeServerApiError> {
  const body = await res.json().catch(() => ({})) as { error?: string };
  return new HomeServerApiError(body.error ?? `${fallback}: HTTP ${res.status}`);
}

/** パスワードが正しいか確かめる（正しくなければ理由付きで throw） */
export async function loginCapture(baseUrl: string, password: string): Promise<void> {
  const res = await fetch(`${baseUrl}/api/captures/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) throw await captureError(res, '確認に失敗しました');
}

export async function listCaptures(baseUrl: string, password: string): Promise<CaptureItem[]> {
  const res = await fetch(`${baseUrl}/api/captures`, { headers: { 'X-Capture-Password': password } });
  if (!res.ok) throw await captureError(res, '取り込み一覧の取得に失敗しました');
  const data = await res.json() as { captures: CaptureItem[] };
  return data.captures ?? [];
}

export async function requestCapture(baseUrl: string, password: string, url: string, folderId: string | null): Promise<void> {
  const res = await fetch(`${baseUrl}/api/captures`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Capture-Password': password, ...authHeaders() },
    body: JSON.stringify({ url, folderId }),
  });
  if (!res.ok) throw await captureError(res, '取り込みの登録に失敗しました');
}

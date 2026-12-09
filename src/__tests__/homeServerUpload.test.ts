import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIRMING_AFTER_MS, HomeServerApiError, RETRY_MAX_MS, UploadAbortedError, fileFingerprint, keepScreenAwake,
  retryDelayMs, sendWithRetry, uploadVideoToHomeServer, type HomeUploadState, type HomeUploadStats,
} from '../engine/homeServer';
import { clearPendingUpload, loadPendingUpload, savePendingUpload } from '../engine/pendingUpload';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const setOnline = (v: boolean) => Object.defineProperty(navigator, 'onLine', { value: v, configurable: true });

describe('sendWithRetry: あきらめない再試行', () => {
  beforeEach(() => { vi.useFakeTimers(); setOnline(true); });
  afterEach(() => { vi.useRealTimers(); setOnline(true); });

  it('待ち時間は 1 秒から倍々、上限 30 秒', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(retryDelayMs)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    expect(RETRY_MAX_MS).toBe(30_000);
  });

  it('失敗が何回続いても投げずに送り直し、通ったら終わる（上限なし）', async () => {
    let calls = 0;
    const states: HomeUploadState[] = [];
    const send = vi.fn(async () => {
      calls++;
      if (calls <= 12) throw new HomeServerApiError('ネットワークエラー');
    });
    const p = sendWithRetry(send, { onState: s => states.push(s) });
    let settled = false;
    p.then(() => { settled = true; });
    for (let i = 0; i < 12; i++) await tick(30_000);
    await tick(0);
    expect(settled).toBe(true);
    expect(send).toHaveBeenCalledTimes(13);
    expect(states).toContain('retrying');
    expect(states[states.length - 1]).toBe('sending');
  });

  it('再試行の間隔は 1,2,4,8,16,30,30…秒', async () => {
    const times: number[] = [];
    const send = vi.fn(async () => { times.push(Date.now()); throw new HomeServerApiError('x'); });
    const ctrl = new AbortController();
    const p = sendWithRetry(send, { signal: ctrl.signal }).catch(() => {});
    for (let i = 0; i < 9; i++) await tick(30_000);
    ctrl.abort();
    await p;
    const gaps = times.slice(1).map((t, i) => t - times[i]).slice(0, 7);
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('認証・セッション消失などの致命的な応答（404 等）は打ち切る', async () => {
    const send = vi.fn(async () => { throw new HomeServerApiError('not found', 404); });
    await expect(sendWithRetry(send)).rejects.toBeInstanceOf(HomeServerApiError);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('オフラインの間は送らずに待ち、online イベントで即座に再開する', async () => {
    setOnline(false);
    const states: HomeUploadState[] = [];
    const send = vi.fn(async () => {});
    const p = sendWithRetry(send, { onState: s => states.push(s) });
    await tick(120_000);
    expect(send).not.toHaveBeenCalled();                    // 2 分待っても送らない
    expect(states).toEqual(['waiting-network']);
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await p;
    expect(send).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['waiting-network', 'sending']);
  });

  it('送信中に電波が切れて失敗したら、待ち時間ではなく online を待つ', async () => {
    let n = 0;
    const send = vi.fn(async () => {
      n++;
      if (n === 1) { setOnline(false); throw new HomeServerApiError('net'); }
    });
    const states: HomeUploadState[] = [];
    const p = sendWithRetry(send, { onState: s => states.push(s) });
    await tick(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await p;
    expect(send).toHaveBeenCalledTimes(2);
    expect(states).toContain('waiting-network');
  });

  it('キャンセル: 待ち時間の途中でも、電波待ちの途中でも止まる', async () => {
    const c1 = new AbortController();
    const p1 = sendWithRetry(async () => { throw new HomeServerApiError('x'); }, { signal: c1.signal });
    const r1 = expect(p1).rejects.toBeInstanceOf(UploadAbortedError);
    await tick(500);
    c1.abort();
    await r1;

    setOnline(false);
    const c2 = new AbortController();
    const p2 = sendWithRetry(async () => {}, { signal: c2.signal });
    const r2 = expect(p2).rejects.toMatchObject({ name: 'AbortError' });
    await tick(10_000);
    c2.abort();
    await r2;
  });
});

describe('keepScreenAwake: 画面を消させない', () => {
  afterEach(() => { delete (navigator as unknown as { wakeLock?: unknown }).wakeLock; });

  it('対応していない端末では何もしない', () => {
    expect(() => keepScreenAwake()()).not.toThrow();
  });

  it('取得し、表示に戻ったら取り直し、終わったら解放する', async () => {
    const sentinels: { release: ReturnType<typeof vi.fn>; fire: () => void }[] = [];
    const request = vi.fn(async () => {
      let onRelease: (() => void) | null = null;
      const s = {
        release: vi.fn(async () => { onRelease?.(); }),
        addEventListener: (_t: string, cb: () => void) => { onRelease = cb; },
        fire: () => onRelease?.(),
      };
      sentinels.push(s);
      return s;
    });
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
    const release = keepScreenAwake();
    await Promise.resolve(); await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    sentinels[0].fire();                                  // 裏に回って OS が解放した
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve(); await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(2);             // 表示に戻ったので取り直す
    release();
    expect(sentinels[1].release).toHaveBeenCalled();
  });
});

describe('fileFingerprint', () => {
  it('同じ中身なら同じ値（名前・更新日が違っても）、中身かサイズが違えば別の値', async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 251);
    const a = await fileFingerprint(new File([bytes], 'IMG_1.mov', { lastModified: 1 }));
    const b = await fileFingerprint(new File([bytes], 'copy.mov', { lastModified: 999 }));
    if (a === undefined) return;                          // この環境に crypto.subtle / Blob.arrayBuffer が無ければ検証しない
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toBe(a);
    expect(await fileFingerprint(new File([bytes.slice(0, bytes.length - 1)], 'x.mov'))).not.toBe(a);
  });
});

// ── uploadVideoToHomeServer 全体（XHR と fetch を差し替え）──
class FakeXhr {
  static all: FakeXhr[] = [];
  static onSend: (x: FakeXhr) => void = () => {};
  upload = { listeners: new Map<string, (e: unknown) => void>(), addEventListener(t: string, cb: (e: unknown) => void) { this.listeners.set(t, cb); } };
  listeners = new Map<string, () => void>();
  status = 0;
  aborted = false;
  url = '';
  blobSize = 0;
  open(_m: string, url: string) { this.url = url; FakeXhr.all.push(this); }
  setRequestHeader() {}
  addEventListener(t: string, cb: () => void) { this.listeners.set(t, cb); }
  send(blob: Blob) { this.blobSize = blob.size; FakeXhr.onSend(this); }
  abort() { this.aborted = true; this.listeners.get('abort')?.(); }
  reportProgress(loaded: number) { this.upload.listeners.get('progress')?.({ loaded }); }
  finish(status = 200) { this.status = status; this.listeners.get('load')?.(); }
}

describe('uploadVideoToHomeServer', () => {
  const MB = 1024 * 1024;
  let postBodies: Record<string, unknown>[];
  beforeEach(() => {
    vi.useFakeTimers();
    setOnline(true);
    FakeXhr.all = [];
    postBodies = [];
    localStorage.clear();
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.stubGlobal('crypto', {});            // 指紋は作らない（jsdom の Blob 読みはフェイクタイマーで止まるため）。指紋は別のテストで確かめる
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const json = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body });
      if (url.endsWith('/api/uploads')) {
        postBodies.push(JSON.parse(String(init?.body)));
        return json(201, { uploadId: 'up-1', chunkSize: 1 * MB, totalChunks: 3, receivedChunks: [0], resumed: true });
      }
      if (url.endsWith('/complete')) return json(202, { id: 'vid-1', status: 'processing' });
      return json(404, {});
    }));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('サーバーが返した receivedChunks から再開し（resumedBytes）、残りを送って完了する。古いサーバー（receivedChunks 無し）も動く', async () => {
    FakeXhr.onSend = x => { setTimeout(() => x.finish(200), 100); };
    const stats: HomeUploadStats[] = [];
    const file = new File([new Uint8Array(3 * MB)], 'a.mp4');
    const p = uploadVideoToHomeServer('http://h', file, s => stats.push(s));
    await tick(5000);
    expect(await p).toBe('vid-1');
    expect(FakeXhr.all.map(x => x.url.split('/').pop())).toEqual(['1', '2']);       // チャンク 0 は送らない
    expect(stats[0].resumedBytes).toBe(1 * MB);
    expect(stats[stats.length - 1].percent).toBe(100);

    // 古いサーバー: receivedChunks も resumed も無い応答
    FakeXhr.all = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const json = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body });
      if (url.endsWith('/api/uploads')) return json(201, { uploadId: 'up-2', chunkSize: 2 * MB, totalChunks: 2 });
      return json(202, { id: 'vid-2' });
    }));
    localStorage.clear();
    const stats2: HomeUploadStats[] = [];
    const p2 = uploadVideoToHomeServer('http://h', file, s => stats2.push(s));
    await tick(5000);
    expect(await p2).toBe('vid-2');
    expect(FakeXhr.all).toHaveLength(2);
    expect(stats2[0].resumedBytes).toBe(0);
  });

  it('通信エラーが続いてもあきらめず、電波が戻ったら続けて完了する', async () => {
    let n = 0;
    FakeXhr.onSend = x => {
      n++;
      if (n <= 6) setTimeout(() => x.listeners.get('error')?.(), 50);
      else setTimeout(() => x.finish(200), 50);
    };
    const file = new File([new Uint8Array(2 * MB)], 'b.mp4');
    const states = new Set<string>();
    const p = uploadVideoToHomeServer('http://h', file, s => states.add(s.state));
    for (let i = 0; i < 10; i++) await tick(30_000);
    expect(await p).toBe('vid-1');
    expect(states.has('retrying')).toBe(true);
  });

  it('キャンセルすると送信中の XHR を止め、AbortError で終わる（受信済みは残る）', async () => {
    FakeXhr.onSend = () => {};
    const ctrl = new AbortController();
    const file = new File([new Uint8Array(3 * MB)], 'c.mp4');
    const p = uploadVideoToHomeServer('http://h', file, undefined, { signal: ctrl.signal });
    const r = expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await tick(1000);
    expect(FakeXhr.all).toHaveLength(1);
    ctrl.abort();
    await r;
    expect(FakeXhr.all[0].aborted).toBe(true);
    expect(localStorage.length).toBeGreaterThan(0);        // 再開用の鍵は残す
  });

  it('推定が上限に張り付いたまま 20 秒たつと state が confirming になる', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const json = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body });
      if (url.endsWith('/api/uploads')) return json(201, { uploadId: 'up-3', chunkSize: 1 * MB, totalChunks: 2, receivedChunks: [], resumed: false });
      return json(202, { id: 'vid-1' });
    }));
    let n = 0;
    FakeXhr.onSend = x => {
      n++;
      if (n === 1) setTimeout(() => x.finish(200), 1000);      // 1 つ目は 1 秒で届く → 実測の速さができる
      else setTimeout(() => x.reportProgress(x.blobSize), 10);  // 2 つ目は全量報告のまま確認が来ない（iOS）
    };
    const stats: HomeUploadStats[] = [];
    const file = new File([new Uint8Array(2 * MB)], 'd.mp4');
    const p = uploadVideoToHomeServer('http://h', file, s => stats.push(s));
    p.catch(() => {});
    await tick(10_000);
    expect(stats[stats.length - 1].state).toBe('sending');      // まだ張り付いて間もない
    await tick(CONFIRMING_AFTER_MS + 2000);
    expect(stats[stats.length - 1].state).toBe('confirming');
    FakeXhr.all[1].finish(200);                                 // 届いたら元に戻って完了
    await tick(1000);
    expect(await p).toBe('vid-1');
  });
});

describe('pendingUpload（再読み込み後の再開の記録）', () => {
  beforeEach(() => localStorage.clear());
  it('保存・読み出し・消去。24 時間たったものは捨てる', () => {
    expect(loadPendingUpload()).toBeNull();
    savePendingUpload({ storedId: 3, uploadId: 'u', name: 'a.mp4', size: 10 }, 1000);
    expect(loadPendingUpload(2000)).toMatchObject({ storedId: 3, uploadId: 'u', name: 'a.mp4', size: 10 });
    expect(loadPendingUpload(1000 + 25 * 3600 * 1000)).toBeNull();
    savePendingUpload({ storedId: 3, uploadId: 'u', name: 'a.mp4', size: 10 });
    clearPendingUpload();
    expect(loadPendingUpload()).toBeNull();
  });
});

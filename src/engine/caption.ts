import {
  captionIndex, frameAt, frameCount, frameLabel, frameSpans, moveWindow,
  type FlipFrame, type FlipSource, type FrameSpan, type MoveWindow,
} from './flipView';
import { countAtTime, segIndexAt, type Timeline } from './practice';
import type { SheetRow } from './choreoSheet';

/**
 * 動画・コマ画像に重ねる解説の字（技名の大見出し・カウントの数字・足の説明）を決める純粋な関数。
 * 画像には焼き込まず、アプリ側の HTML で重ねる（カウントの位相を後で直しても自動で正しくなる）。
 * めくり（FlipView）と技クリップ（MoveClipPlayer）が同じ関数を使う = 同じ字が出る。
 */

export type Caption = {
  /** 技の頭（最初の約 1 拍）だけ: 技名。それ以外は空 */
  headline: string;
  /** 「2」「2&」。拍が分からなければ空 */
  count: string;
  /** 「男 右足」「通過」など。無ければ空 */
  label: string;
  /** 自信が低い行（カウントを薄く・「?」を付ける） */
  faint: boolean;
};

export const EMPTY_CAPTION: Caption = { headline: '', count: '', label: '', faint: false };

/** On2 で男が踏む足（1 左・2 右・3 左・5 右・6 左・7 右。女は逆。4・8 は踏まない）。前後は技しだいなので書かない */
const ON2_LEADER_LEG: Record<number, '左' | '右'> = { 1: '左', 2: '右', 3: '左', 5: '右', 6: '左', 7: '右' };

/** 密なコマ（flip[]）が無いときの足の説明（サーバーの flip[].label と同じ書き方「男 右足」） */
export function fallbackLegLabel(count: number, timing: 'on1' | 'on2'): string {
  if (timing !== 'on2') return '';
  const leg = ON2_LEADER_LEG[count];
  return leg ? `男 ${leg}足` : '';
}

/** 技の頭の約 1 拍（この間だけ技名の大見出しを出す） */
export function isHeadlineTime(t: number, winStart: number, beatSec: number): boolean {
  return t - winStart < beatSec - 1e-6;
}

/** 自信が低い行: row.uncertain、またはカウントが「1-8?」のように「?」付き（位相が暫定） */
export function isUncertainRow(row: Pick<SheetRow, 'counts'> & { uncertain?: boolean }): boolean {
  return !!row.uncertain || /[?？]/.test(row.counts);
}

/** 画面に出す数字の字（自信が低いときは「?」付き） */
export function countText(count: string, faint: boolean): string {
  return count && faint ? `${count}?` : count;
}

/** めくり: 今のコマ（idx）の字。見出しは技の頭の 1 拍の間 */
export function flipCaption(
  frames: FlipFrame[], spans: FrameSpan[], idx: number, row: SheetRow, win: MoveWindow, beatSec: number,
): Caption {
  if (frames.length === 0) return EMPTY_CAPTION;
  const cur = Math.min(Math.max(idx, 0), frames.length - 1);
  const capIdx = captionIndex(frames, cur); // 1/4 拍のコマは直前の拍の字を保つ
  const f = frames[capIdx];
  const spanStart = spans[cur]?.start ?? win.start;
  return {
    headline: isHeadlineTime(spanStart, win.start, beatSec) ? row.name : '',
    count: frameCount(f),
    label: frameLabel(f, capIdx, row.startPos),
    faint: isUncertainRow(row),
  };
}

/**
 * 技クリップ: 動画の時刻 t（メディア時刻。0.5 倍速でも同じ）の字。
 * 技の区間・拍は flipView の moveWindow / frameSpans と同じ計算（新しく位相を計算しない）。
 * 密なコマ（flip[]）があればその count/label（めくりと同じ字）、無ければ timeline の拍と On2 の足の表。
 */
export function clipCaption(
  tl: Timeline, t: number, flips: Map<number, FlipSource> | undefined, rows: SheetRow[] | undefined,
): Caption {
  const si = segIndexAt(tl, t);
  if (si < 0) {
    // 技の外（カウントインなど）: カウントの数字だけ
    return { ...EMPTY_CAPTION, count: String(countAtTime(tl, t)) };
  }
  const seg = tl.segs[si];
  const row = rows?.find(r => r.index === seg.index);
  const faint = row ? isUncertainRow(row) : false;
  const headline = isHeadlineTime(t, seg.start, tl.beatSec) ? (row?.name ?? seg.name) : '';
  const src = flips?.get(seg.index);
  if (src && src.kind === 'flip' && src.frames.length > 0 && row) {
    const win = moveWindow({ start: seg.start, end: seg.end, counts: row.counts }, tl.beatSec);
    const spans = frameSpans(src.frames, win, tl.beatSec);
    const i = frameAt(spans, t);
    const c = flipCaption(src.frames, spans, i, row, win, tl.beatSec);
    return { ...c, headline };
  }
  const n = countAtTime(tl, t);
  return { headline, count: String(n), label: fallbackLegLabel(n, tl.timing), faint };
}

// ─── 表示/非表示の記憶（localStorage。読めなくても動く） ───
export const CAPTION_KEY = 'motionlab.captions';

export function loadCaptionsOn(): boolean {
  try { return localStorage.getItem(CAPTION_KEY) !== 'off'; } catch { return true; }
}

export function saveCaptionsOn(on: boolean): void {
  try { localStorage.setItem(CAPTION_KEY, on ? 'on' : 'off'); } catch { /* 覚えられなくても動く */ }
}

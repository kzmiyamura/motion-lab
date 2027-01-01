import {
  captionIndex, frameAt, frameCount, frameLabel, frameSpans, moveWindow,
  type FlipFrame, type FlipSource, type FrameSpan, type MoveWindow,
} from './flipView';
import { countAtTime, segIndexAt, type Timeline } from './practice';
import { fmtRotations, turnWord, type SheetRow } from './choreoSheet';

/**
 * 動画・コマ画像に重ねる解説の字を決める純粋な関数（リーダー向け）。
 * 主役は「手の状態＋動き」（見出し = row.title、後半に終わりの手の状態）。細かい手の操作の文は出さない。カウントの数字は位相が動画によって外れることがあるので小さく添えるだけ。
 * ターンのある技は、回っている間だけ「どちらの手で・どっち回しか」の渦巻き矢印を重ねる。
 * 画像には焼き込まず、アプリ側の HTML/SVG で重ねる。めくり（FlipView）と技クリップ（MoveClipPlayer）が同じ関数を使う = 同じ字が出る。
 */

/** 渦巻き矢印の材料 */
export type SpiralInfo = {
  /** left = 反時計回り（上から見て左回り）、right = 時計回り */
  direction: 'left' | 'right';
  /** 「男 左手で レフトターン1½回転」 */
  label: string;
  /** 画面のどこに置くか（回る人の上半身のあたり）。分からなければ center */
  side: 'left' | 'center' | 'right';
};

export type Caption = {
  /** 技の頭（最初の約 1 拍）だけ: 技名。それ以外は空 */
  headline: string;
  /** 終わりの手の状態（技の後半だけ）。変わらない・分からなければ空 */
  action: string;
  /** 「2」「2&」。拍が分からなければ空（小さく添える） */
  count: string;
  /** 見どころの小さな説明（「通過」「回り始め」など）。足の説明（男 右足）は出さない */
  label: string;
  /** 自信が低い行（カウントを薄く・「?」を付ける） */
  faint: boolean;
  /** ターン中だけ: 渦巻き矢印 */
  spiral: SpiralInfo | null;
  /** 2 人とも回っているときの、もう 1 人の渦巻き */
  spiralOther?: SpiralInfo | null;
};

export const EMPTY_CAPTION: Caption = { headline: '', action: '', count: '', label: '', faint: false, spiral: null };

/** 技の頭の約 1 拍（この間だけ技名の大見出しを出す） */
export function isHeadlineTime(t: number, winStart: number, beatSec: number): boolean {
  return t - winStart < beatSec - 1e-6;
}

/** 自信が低い行: row.uncertain、またはカウントが「1-8?」のように「?」付き（位相が暫定） */
export function isUncertainRow(row: Pick<SheetRow, 'counts'> & { uncertain?: boolean; phaseConfirmed?: boolean }): boolean {
  if (row.phaseConfirmed) return false;   // 人が位相を確かめた動画は「?」を付けない
  return !!row.uncertain || /[?？]/.test(row.counts);
}

/** 画面に出す数字の字（自信が低いときは「?」付き） */
export function countText(count: string, faint: boolean): string {
  return count && faint ? `${count}?` : count;
}

// ─── 終わりの手の状態 ───

/** 画面に出す手の状態: 技の後半（5 拍目から）に「終わり：両手クロス（左手が上）」。入りの手は見出し（title）に出る */
export function shownAction(row: Pick<SheetRow, 'endHand'>, offsetSec: number, beatSec: number): string {
  return row.endHand && offsetSec >= 4 * beatSec - 1e-9 ? row.endHand : '';
}

// ─── 小さな説明 ───

/** 足の説明（「男 右足」「男 右足を後ろ」）と「&」だけの印は Aa では出さない */
export function isLegLabel(label: string): boolean {
  return label === '&' || /^男\s?[左右]足/.test(label);
}

function keyLabel(label: string): string {
  return isLegLabel(label) ? '' : label;
}

// ─── ターンの渦巻き ───

/** 行の頭から数えて、カウント c が何拍目か（0 始まり）。頭がカウント 1 なら c - 1、5 から始まる行ならカウント 2 は 5 拍目 */
export function beatOfCount(startCount: number, c: number): number {
  return (((c - startCount) % 8) + 8) % 8;
}

/** 前半・後半の境（女の位置が変わる前後）の頭からの拍数。1 から始まる行は 4 拍、5 から始まる行は通過の後（カウント 3）の 6 拍 */
function sideSplitBeats(startCount: number): number {
  return startCount === 1 ? 4 : beatOfCount(startCount, 3);
}

/** ターン中のコマの印（サーバーの flip[].label） */
const TURN_LABEL = /回り始め|回り中|回転中|向き直り/;

const HAND_OF_HOLD = { LR: '左', RR: '右', RL: '右', LL: '左' } as const;

/**
 * ターンの区間（メディア時刻 [s, e)）。ターンのコマの印があればその最初のコマから約 3.5 拍、
 * 無ければ技の 2〜5 拍目。ターンの無い行は null
 */
export function turnRange(
  row: Pick<SheetRow, 'diagram'> & { startCount?: number }, frames: FlipFrame[] | null, spans: FrameSpan[] | null, win: MoveWindow, beatSec: number,
): [number, number] | null {
  if (!row.diagram?.turn) return null;
  const b2 = beatOfCount(row.startCount ?? 1, 2);   // カウント 2 = ターンの始まり（1 始まりの行は 1 拍目、5 始まりは 5 拍目）
  let s = win.start + b2 * beatSec;
  let e = s + 4 * beatSec;
  if (frames && spans) {
    const i = frames.findIndex(f => TURN_LABEL.test(f.label ?? ''));
    if (i >= 0 && spans[i]) { s = spans[i].start; e = s + 3.5 * beatSec; }
  }
  return [Math.max(s, win.start), win.end > win.start ? Math.min(e, win.end) : e];
}

/** 渦巻きの説明。手は男の手が先（LR = 男左×女右）。つなぎ方が分からなければ手は書かない */
export function spiralInfo(row: Pick<SheetRow, 'diagram'> & { startCount?: number }, offsetSec: number, beatSec: number): SpiralInfo | null {
  const dg = row.diagram;
  const turn = dg?.turn;
  if (!dg || !turn || !turn.direction) return null;
  const rot = turn.rotations ? `${fmtRotations(turn.rotations)}回転` : '';
  const word = turnWord(turn, dg.move);
  const first = offsetSec < sideSplitBeats(row.startCount ?? 1) * beatSec;
  const fSide = (first ? dg.followerStart : dg.followerEnd) ?? dg.followerStart ?? dg.followerEnd;
  const opposite = (s: 'left' | 'right') => (s === 'left' ? 'right' : 'left');
  let label: string;
  let side: SpiralInfo['side'] = 'center';
  if (turn.by === 'leader') {
    label = `男が${word}${rot}`;
    side = fSide ? opposite(fSide) : 'center';
  } else if (turn.by === 'both') {
    label = `2人とも${word}${rot}`;
  } else {
    const hand = dg.hold && !dg.handVaries ? `男 ${HAND_OF_HOLD[dg.hold]}手で ` : '';
    label = `${hand}${word}${rot}`;
    side = fSide ?? 'center';
  }
  if (turn.plain) label = turn.plain;
  return { direction: turn.direction, label, side };
}

/** コマに測った向きがあれば、渦巻きはそのコマで実際に回っている人に出す（1 行に 2 つ以上のターンがあっても、向きと人がずれない） */
function measuredSpirals(f: FlipFrame): Pick<Caption, 'spiral' | 'spiralOther'> {
  const [a = null, b = null] = (f.spin ?? []).map((s): SpiralInfo => ({
    direction: s.dir, label: `${s.by === 'leader' ? '男' : '女'} ${s.dir === 'left' ? '左' : '右'}回り`, side: s.side ?? 'center',
  }));
  return b ? { spiral: a, spiralOther: b } : { spiral: a };
}

/** 渦巻き矢印の線（SVG の path。中心 (0,0)、半径 rMax まで）と矢じり。direction=left は反時計回りに外へ巻く */
export function spiralGeometry(direction: 'left' | 'right', turns = 1.75, rMax = 40, steps = 90): {
  d: string; head: string; points: [number, number][];
} {
  const sign = direction === 'right' ? 1 : -1; // SVG は y が下向き: 角度が増える向き = 時計回り
  const pts: [number, number][] = [];
  const total = turns * 2 * Math.PI;
  for (let i = 0; i <= steps; i++) {
    const th = (i / steps) * total;
    const r = 4 + (rMax - 4) * (i / steps);
    const a = sign * th - Math.PI / 2;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const d = pts.map((p, i) => `${i ? 'L' : 'M'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  // 矢じり: 終点で進行方向に向ける
  const [x1, y1] = pts[pts.length - 3];
  const [x2, y2] = pts[pts.length - 1];
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const L = 13, W = 8;
  const bx = x2 - L * Math.cos(ang), by = y2 - L * Math.sin(ang);
  const nx = -Math.sin(ang), ny = Math.cos(ang);
  const f = (v: number) => v.toFixed(1);
  const head = `${f(x2 + 3 * Math.cos(ang))},${f(y2 + 3 * Math.sin(ang))} ${f(bx + W * nx)},${f(by + W * ny)} ${f(bx - W * nx)},${f(by - W * ny)}`;
  return { d, head, points: pts };
}

// ─── めくり・クリップ ───

/** めくり: 今のコマ（idx）の字。見出しは技の頭の 1 拍の間 */
export function flipCaption(
  frames: FlipFrame[], spans: FrameSpan[], idx: number, row: SheetRow, win: MoveWindow, beatSec: number,
): Caption {
  if (frames.length === 0) return EMPTY_CAPTION;
  const cur = Math.min(Math.max(idx, 0), frames.length - 1);
  const capIdx = captionIndex(frames, cur); // 1/4 拍のコマは直前の拍の字を保つ
  const f = frames[capIdx];
  const spanStart = spans[cur]?.start ?? win.start;
  const off = spanStart - win.start;
  const range = turnRange(row, frames, spans, win, beatSec);
  const inTurn = !!range && spanStart >= range[0] - 1e-6 && spanStart < range[1];
  return {
    headline: isHeadlineTime(spanStart, win.start, beatSec) ? row.title ?? row.name : '',
    action: shownAction(row, off, beatSec),
    count: row.countUnknown ? '' : frameCount(f),
    label: f.spin && TURN_LABEL.test(f.label ?? '') ? '' : keyLabel(frameLabel(f, capIdx, row.startPos)),   // 回る向きは渦巻きの字と同じなので重ねない
    faint: isUncertainRow(row),
    ...(frames[cur].spin ? measuredSpirals(frames[cur]) : { spiral: inTurn ? spiralInfo(row, off, beatSec) : null }),
  };
}

/**
 * 技クリップ: 動画の時刻 t（メディア時刻。0.5 倍速でも同じ）の字。
 * 技の区間・拍は flipView の moveWindow / frameSpans と同じ計算（新しく位相を計算しない）。
 * 密なコマ（flip[]）があればその count/label（めくりと同じ字）、無ければ timeline の拍だけ。
 */
export function clipCaption(
  tl: Timeline, t: number, flips: Map<number, FlipSource> | undefined, rows: SheetRow[] | undefined,
): Caption {
  const si = segIndexAt(tl, t);
  if (si < 0) {
    // 技の外（カウントインなど）: カウントの数字だけ
    return { ...EMPTY_CAPTION, count: rows?.some(r => r.countUnknown) ? '' : String(countAtTime(tl, t)) };
  }
  const seg = tl.segs[si];
  const row = rows?.find(r => r.index === seg.index);
  const faint = row ? isUncertainRow(row) : false;
  const headline = isHeadlineTime(t, seg.start, tl.beatSec) ? (row?.title ?? row?.name ?? seg.name) : '';
  const src = flips?.get(seg.index);
  if (src && src.kind === 'flip' && src.frames.length > 0 && row) {
    const win = moveWindow({ start: seg.start, end: seg.end, counts: row.counts, beats: row.beats }, tl.beatSec);
    const spans = frameSpans(src.frames, win, tl.beatSec, row.startCount ?? 1);
    const i = frameAt(spans, t);
    const c = flipCaption(src.frames, spans, i, row, win, tl.beatSec);
    // 動作と渦巻きは「いまの時刻」で判定（コマの頭ではなく）
    const range = turnRange(row, src.frames, spans, win, tl.beatSec);
    const inTurn = !!range && t >= range[0] && t < range[1];
    return {
      ...c, headline,
      action: shownAction(row, t - win.start, tl.beatSec),
      ...(src.frames[i]?.spin ? {} : { spiral: inTurn ? spiralInfo(row, t - win.start, tl.beatSec) : null }),
    };
  }
  const n = countAtTime(tl, t);
  const off = t - seg.start;
  const range = row ? turnRange(row, null, null, { start: seg.start, end: seg.end }, tl.beatSec) : null;   // 印が無いとき: カウント 2 から 4 拍
  const inTurn = !!range && t >= range[0] && t < range[1];
  return {
    headline,
    action: row ? shownAction(row, off, tl.beatSec) : '',
    count: row?.countUnknown ? '' : String(n),
    label: '',
    faint,
    spiral: row && inTurn ? spiralInfo(row, off, tl.beatSec) : null,
  };
}

// ─── 表示/非表示の記憶（localStorage。読めなくても動く） ───
export const CAPTION_KEY = 'motionlab.captions';

export function loadCaptionsOn(): boolean {
  try { return localStorage.getItem(CAPTION_KEY) !== 'off'; } catch { return true; }
}

export function saveCaptionsOn(on: boolean): void {
  try { localStorage.setItem(CAPTION_KEY, on ? 'on' : 'off'); } catch { /* 覚えられなくても動く */ }
}

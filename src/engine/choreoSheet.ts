import { effectiveSides } from './noPass';
import { endHandLabel, HAND_CONFLICT_NOTE, handStates, HOLD_STATE, titleWithHand } from './handState';
import { plainMove } from './plainMove';
import { MOVE_LABEL, type RoutineHold, type RoutineMove, type RoutineMoveId } from './routineClip';

/**
 * 解析結果（result.json の routine.moves）→「振付シート」の行。
 *
 * 動画を見なくてもペアが踊れるよう、1行 = 1技 で「技名・カウントごとに男女が何をするか・写真」を出す。
 * 記号（男右×女右・↺）は読めないので、手・回転・通る側も普通の言葉にする。長い文章は出さない
 * （詳細は report.md 側に残し、折りたたんで見せる）。
 * 行の index は routine.moves の位置そのまま（サーバーの move_frames/index.json の index と対応する）。
 * サーバー（normalize_routine.py）が技の頭を 8 カウントの格子に寄せ、steps を付けてある前提。
 */

/** カウントごとの男女の動き（例: 1-2-3 / 男「左手を上げる」/ 女「前へ」） */
export type SheetStep = { count: string; leader: string; follower: string };

export type SheetRow = {
  /** routine.moves の 0 始まりの位置 */
  index: number;
  /** 表示番号（1 始まり） */
  no: number;
  start: number | null;
  /** 技の終わり（次の技の頭。無ければ counts × 拍） */
  end: number | null;
  time: string;
  /** 表示用のカウント範囲。1 始まりの行は「1-8」、5 から始まる行は「5-4」（5-6-7-8-1-2-3-4） */
  counts: string;
  /** 行の頭のカウント（routine.moves[].startCount。5 から始まる行は 5。無ければ 1） */
  startCount?: number;
  /** 技の種類（routine.moves[].move。'basic' など）。解説の文字を出すかの判定に使う */
  move?: string;
  /** 人が映像で確かめた位相（grid.phaseSource / downbeatSource が manual）。カウントの「?」を出さない */
  phaseConfirmed?: boolean;
  /** カウントの「1」の位置が分からない動画（無音で推定だけ）。当て推量の数字・足は出さない（counts も空） */
  countUnknown?: boolean;
  /** 行のカウント数（8 / 16…）。無ければ counts の文字から読む */
  beats?: number;
  name: string;
  /** 見出し: 手の状態＋動き（「両手クロス（右手が上）で ライトターン」）。手が分からなければ name と同じ */
  title?: string;
  /** 終わりの手の状態（「終わり：両手クロス（左手が上）」）。入りと同じ・分からなければ null */
  endHand?: string | null;
  /** ふつうの言葉で書く行（plainMove.ts）の、手の文。これがある行は記号の多い状態の帯などを出さない */
  plainHands?: string;
  /** 誰が何をするかの文（routine.moves[].story。続き写真で読んだ新しい解析だけ）。これがある行は「?」でなく文の「たぶん」で伝える */
  story?: StoryLine[];
  /** 手の状態と回転が規則に合わないときの注意 */
  handNote?: string | null;
  /** 技の頭の立ち位置（動画の画面の左右そのまま）: 「立ち位置：男が右」。分からなければ null */
  startPos: string | null;
  steps: SheetStep[];
  /** 例: 右手同士 / 左手同士 → 右手同士 */
  hold: string | null;
  /** 例: 女: レフトターン1½回転（反時計回り） */
  turn: string | null;
  /** 同じ行で男も回ったときの短い 1 行（例: 男も: レフトターン1回転）。無ければ null */
  leaderTurn: string | null;
  /** 例: 女が男の左側を通る */
  pass: string | null;
  /** 推定で埋めた・自信が低い行（「?」バッジを出す） */
  uncertain: boolean;
  /** 上から見た図（2人の立ち位置・女性の通り道・回る向き）。何も起きない技は null */
  diagram: MoveDiagramData | null;
};

/** カウント範囲の文字。start=1 は「1-8」、start=5 の 8 カウントは「5-4」、16 カウントは「5-4（16）」 */
export function countsLabel(startCount: number, counts: number): string {
  if (startCount === 1) return `1-${counts}`;
  const last = ((startCount - 1 + counts - 1) % 8) + 1;
  return counts > 8 ? `${startCount}-${last}（${counts}）` : `${startCount}-${last}`;
}

export type ChoreoSheetData = {
  /** 見出し行の要素（On1 / BPM 96 / 男＝右スタート） */
  header: string[];
  rows: SheetRow[];
  /** 見出しの下に1回だけ出す凡例（右回り/左回り・インサイド/アウトサイドの基準） */
  legend: string;
  /** 1拍の秒数（動画をカウント付きで流すのに使う）。分からなければ null */
  beatSec: number | null;
};

const LOW_CONFIDENCE = 0.4;

/** 秒 → m:ss */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 回転数を ½ 刻みで（1.5 → 1½、0.5 → ½） */
export function fmtRotations(n: number): string {
  const half = Math.round(n * 2) / 2;
  const whole = Math.floor(half);
  const frac = half - whole >= 0.5 ? '½' : '';
  return whole === 0 ? (frac || '0') : `${whole}${frac}`;
}

/** 手の状態（変わるときは「A → B」。ターンで交差が変わることもあるので「持ち替え」とは書かない） */
export function holdLabel(start?: RoutineHold | null, end?: RoutineHold | null): string | null {
  const a = start ? HOLD_STATE[start] ?? null : null;
  const b = end ? HOLD_STATE[end] ?? null : null;
  return a && b && a !== b ? `${a} → ${b}` : a ?? b;
}

/**
 * 回る向きの決まり（見出しの凡例に出す。サーバーの normalize_routine.py・analyze_pair の spin と同じ）:
 * 右回り = 回る人自身の右へ = 真上から見て時計回り。
 * 女性のターンのインサイド/アウトサイドは向きだけで決まる（左回り = インサイド・右回り = アウトサイド。つなぎ手が
 * 変わっても同じ）。サルサの主流（Dance Dojo）の呼び方で、腕の通り道で呼ぶ流儀は少数派
 * （docs/salsa-knowledge/on2-timing-and-terms.md §3）。流派で揺れるので左回り/右回りを主に書き、名前は添えるだけ
 */
export const TURN_LEGEND = 'ライトターン＝回る人自身の右回り（上から見て時計回り）。CBL に付くときは、女性の左回り＝インサイド、右回り＝アウトサイド。クロスの「右手が上」は男の右手';

type TurnLike = NonNullable<RoutineMove['turn']> & { kind?: 'inside' | 'outside' | null };
export type TurnKind = 'inside' | 'outside';

/**
 * 女性のターンのインサイド/アウトサイド。向きだけで決める（左回り＝インサイド・右回り＝アウトサイド）。
 * つなぐ手は見ない（以前のサーバーが女性の左手のとき逆にして付けた turn.kind も、向きがあれば向きで決め直す）。
 * 向きが分からなければサーバーの turn.kind、それも無ければ null。引数の手は呼び出し側の互換のため残す
 */
export function turnKind(turn: { by: string; direction?: 'left' | 'right' | null; kind?: TurnKind | null } | null | undefined, _holdStart?: RoutineHold | null, _holdEnd?: RoutineHold | null): TurnKind | null {
  if (!turn || (turn.by !== 'follower' && turn.by !== 'both')) return null;
  if (turn.direction === 'left') return 'inside';
  if (turn.direction === 'right') return 'outside';
  return turn.kind === 'inside' || turn.kind === 'outside' ? turn.kind : null;
}

const DIR_CLOCK = { right: '時計回り', left: '反時計回り' } as const;
const KIND_WORD: Record<TurnKind, string> = { inside: 'インサイドターン', outside: 'アウトサイドターン' };
const TURN_WORD = { right: 'ライトターン', left: 'レフトターン' } as const;
/** 女性が反対側へ抜ける技（sheetState の CBL_MOVES と同じ） */
const PASS_MOVES = new Set(['cbl', 'cbl_inside_turn', 'cbl_outside_turn', 'reverse_cbl']);

/**
 * ターンの呼び方（ユーザーと決めた言い方）: 単独なら回る人自身の向きでライトターン/レフトターン、
 * CBL に付く女性のターンはインサイドターン/アウトサイドターン。向きが分からなければ「ターン」
 */
export function turnWord(turn: { by: string; direction?: 'left' | 'right' | null; kind?: TurnKind | null }, move?: unknown): string {
  if (PASS_MOVES.has(String(move))) {
    const kind = turnKind(turn);
    if (kind) return KIND_WORD[kind];
  }
  return turn.direction === 'left' || turn.direction === 'right' ? TURN_WORD[turn.direction] : 'ターン';
}

/** 回転の説明: 「女: ライトターン3回転（時計回り）」「女: インサイドターン1½回転（反時計回り）」 */
export function turnLabel(turn: TurnLike | null | undefined, move?: unknown): string | null {
  if (!turn) return null;
  const who = turn.by === 'leader' ? '男' : turn.by === 'both' ? '2人とも' : '女';
  const n = typeof turn.rotations === 'number' && turn.rotations > 0 ? `${fmtRotations(turn.rotations)}回転` : '';
  const d = turn.direction === 'left' || turn.direction === 'right' ? `（${DIR_CLOCK[turn.direction]}）` : '';
  return `${who}: ${turnWord(turn, move)}${n}${d}`;
}

/**
 * 同じ行で男も回ったとき（routine.moves[].leaderTurn）の短い 1 行: 「男も: レフトターン1回転」。
 * 行の主のターン（turn）は女性のターンで、男のターンはこちらに添える
 */
export function leaderTurnLabel(lt: RoutineMove['leaderTurn']): string | null {
  if (!lt || typeof lt !== 'object') return null;
  const d = lt.direction === 'left' || lt.direction === 'right' ? TURN_WORD[lt.direction] : 'ターン';
  const n = typeof lt.rotations === 'number' && lt.rotations > 0 ? `${fmtRotations(lt.rotations)}回転` : '';
  return `男も: ${d}${n}`;
}

/** 行の「回転」の 1 行。2 人同時でも回数か向きが違えば「2人とも」とは書かず、女と男を分ける */
export function rowTurnLabel(m: Pick<RoutineMove, 'turn' | 'leaderTurn' | 'move'>): string | null {
  const t = m.turn as TurnLike | null | undefined, l = m.leaderTurn;
  if (t?.by !== 'both' || !l || typeof l !== 'object' || (l.direction === t.direction && l.rotations === t.rotations)) return turnLabel(t, m.move);
  const man = turnLabel({ by: 'leader', direction: l.direction, rotations: l.rotations } as TurnLike);
  return `${turnLabel({ ...t, by: 'follower' }, m.move)}／${man}`;
}

const SIDE_WORD = { left: '左', right: '右' } as const;

/** 通る側（男の体から見て）と、画面の上での動き（「画面右→左」） */
export function passLabel(p: RoutineMove['passSide'], sides?: MoveSides | null): string | null {
  const from = sides?.followerStart, to = sides?.followerEnd;
  const screen = from && to && from !== to ? `（画面${SIDE_WORD[from]}→${SIDE_WORD[to]}）` : '';
  if (p === 'left') return `女が男の左側を通る${screen}`;
  if (p === 'right') return `女が男の右側を通る${screen}`;
  if (p === 'return') return '行って戻る';
  if (screen) return `女が反対側へ${screen}`;
  return null;
}

/** サーバー（normalize_routine.py）が tracks.json から付けた立ち位置: 女性が画面の左右どちらで始まり・終わるか */
export type MoveSides = { followerStart?: 'left' | 'right' | null; followerEnd?: 'left' | 'right' | null; swapAt?: number[] };

/** 上から見た図の材料 */
export type MoveDiagramData = {
  /** 技の id（MoveDiagram が NO_PASS_MOVES で通過の描き方を決める）。古いデータには無い */
  move?: string;
  /** 女性の画面上の位置（始まり・終わり）。分からなければ null（図は女＝右で描く） */
  followerStart: 'left' | 'right' | null;
  followerEnd: 'left' | 'right' | null;
  pass: 'left' | 'right' | 'return' | null;
  turn: { by: 'leader' | 'follower' | 'both'; direction: 'left' | 'right' | null; rotations: number | null; kind: TurnKind | null; word?: string; /** ふつうの言葉の行: 図と渦巻きに出す文（「女性が右に、たぶん2回転」） */ plain?: string } | null;
  /** つないでいる手（男の手が先: LR = 男左×女右）。片手のときだけ */
  hold: 'LR' | 'RR' | 'RL' | 'LL' | null;
  /** 技の途中で手が替わる（どちらの手で回すかを、この欄からは言えない） */
  handVaries?: boolean;
  /** 女性が男性の脇を 2 回通る（行って、戻る） */
  twice?: boolean;
  /** 図の下に出す説明（回転は turnLabel と同じ言い方） */
  caption: string;
};

function sideOf(v: unknown): 'left' | 'right' | null {
  return v === 'left' || v === 'right' ? v : null;
}

/**
 * 反対側へ通り抜けるときの半回転は、通り抜けの一部でターンとは呼ばない（CBL の途中の向き直り。2027-01-01 ユーザー）。
 * 技名がターン（cbl_inside_turn など）の行はそのまま
 */
export function isPassHalfTurn(m: Pick<RoutineMove, 'move' | 'passSide' | 'turn'>): boolean {
  const t = m.turn;
  const passing = m.move === 'cbl' || m.move === 'reverse_cbl' || m.passSide === 'left' || m.passSide === 'right';
  return !!t && t.by === 'follower' && typeof t.rotations === 'number' && t.rotations <= 0.5
    && passing && !/_turn$/.test(String(m.move));
}

/** 行の図。パスも回転も立ち位置も無い技（ベーシック・シャイン等）は null */
export function diagramFor(m: RoutineMove & { sides?: MoveSides | null; story?: unknown }): MoveDiagramData | null {
  // 女性が反対側へ抜けない技（ベーシック等）は、CV の立ち位置が入れ替わって見えても通過を描かない
  const sides = effectiveSides(m.move, m.sides ?? null) ?? null;
  const fs = sideOf(sides?.followerStart), fe = sideOf(sides?.followerEnd);
  const t = isPassHalfTurn(m) ? null : m.turn as TurnLike | null | undefined;
  const pass = m.passSide === 'left' || m.passSide === 'right' || m.passSide === 'return' ? m.passSide : null;
  const swapped = !!fs && !!fe && fs !== fe;
  if (!t && !pass && !swapped) return null;
  const turn = t ? {
    by: t.by,
    direction: t.direction === 'left' || t.direction === 'right' ? t.direction : null,
    rotations: typeof t.rotations === 'number' && t.rotations > 0 ? t.rotations : null,
    kind: turnKind(t, m.holdStart, m.holdEnd),
    word: turnWord(t, m.move),
  } : null;
  const oneHand = (h?: RoutineHold | null) => (h === 'LR' || h === 'RR' || h === 'RL' || h === 'LL' ? h : null);
  const twice = (pass === 'left' || pass === 'right') && fs === fe && /CBL(?:を2回|×2)/.test(String(m.name ?? ''));
  const parts = [twice ? `女が男の${SIDE_WORD[pass as 'left' | 'right']}側を2回通る` : passLabel(pass, sides), turnLabel(t, m.move)].filter(Boolean);
  // 流れで読んだ行は途中の持ち替えまで文にある。図の手は始まりの手だけにする
  const read = !!m.story && typeof m.story === 'object';
  return {
    move: String(m.move ?? ''), followerStart: fs, followerEnd: fe, pass, turn,
    hold: read ? oneHand(m.holdStart) : oneHand(m.holdStart) ?? oneHand(m.holdEnd),
    ...(read && m.holdStart !== m.holdEnd ? { handVaries: true } : {}),
    ...(twice ? { twice: true } : {}),
    caption: parts.join(' ／ '),
  };
}

const FACING_WORD: Record<string, string> = {
  face: '向かい合う', shadow_f: '女性が前で同じ向き', shadow_m: '男性が前で同じ向き', back: '背中合わせ', side: '横並び',
};
/** 測った 2 人の並び方（routine.moves[].facing。normalize_routine の apply_path）→ 言葉。回っている途中・記録なしは null */
const facingWord = (v: unknown): string | null => (typeof v === 'string' ? FACING_WORD[v] ?? null : null);

/** 立ち位置（画面の左右。女性の側から）: left → 「立ち位置：男が右」。「男右」だけだと手のことに読めるので言葉を付ける */
export function startPosLabel(followerSide: 'left' | 'right' | null): string | null {
  if (followerSide === 'left') return '立ち位置：男が右';
  if (followerSide === 'right') return '立ち位置：男が左';
  return null;
}

const IN_PLACE_TURNS = new Set(['right_turn', 'left_turn', 'inside_turn', 'outside_turn']);
const CBL_TURNS: Record<string, string> = { cbl_inside_turn: 'CBL', cbl_outside_turn: 'CBL', reverse_cbl: '逆CBL' };

/** 技名の回転数（1 回は付けない）: 2 → 「×2」、1.5 → 「×1½」（サーバーの rot_suffix と同じ） */
function rotSuffix(n: unknown): string {
  return typeof n === 'number' && n > 1 ? `×${fmtRotations(n)}` : '';
}

/**
 * 回る技の名前をダンサーの言い方で: 「ライトターン×2」「男のライトターン」「CBL＋インサイドターン×1½」（呼び方は turnWord）。
 * 向きが分からない・回る技でなければ null（元の名前のまま）
 */
export function dancerTurnName(m: Pick<RoutineMove, 'move' | 'turn' | 'holdStart' | 'holdEnd'>): string | null {
  const t = m.turn as TurnLike | null | undefined;
  if (!t || typeof t !== 'object' || (t.direction !== 'left' && t.direction !== 'right')) return null;
  const n = rotSuffix(t.rotations);
  const move = String(m.move);
  const inPlace = IN_PLACE_TURNS.has(move);
  if (move === 'leader_turn' || t.by === 'leader') {
    return move === 'leader_turn' || inPlace ? `男の${TURN_WORD[t.direction]}${n}` : null;
  }
  if (inPlace) return `${t.by === 'both' ? '2人で' : ''}${TURN_WORD[t.direction]}${n}`;
  return CBL_TURNS[move] ? `${CBL_TURNS[move]}＋${turnWord(t, move)}${n}` : null;
}

function isUncertain(m: RoutineMove, rawName: string): boolean {
  if (m.evidence === 'inferred' || m.confidence === 'doubtful') return true;
  if (typeof m.confidence === 'number' && m.confidence < LOW_CONFIDENCE) return true;
  return /[?？]$/.test(rawName);
}

/**
 * 「×2」「×1½」では何の数か伝わらない（2027-01-01 ユーザー）ので、回る技は「（2回転）」「（1回転半）」、
 * 回らない技の繰り返しは「CBLを2回」と書く
 */
export function spellRotations(name: string): string {
  return name.replace(/^(.*)×(\d*)(½?)$/, (all, base: string, n: string, half: string) => {
    if (!n && !half) return all;
    if (!half && !/ターン|インサイド|アウトサイド|レフト|ライト|回り/.test(base)) return `${base}を${n}回`;
    return `${base}（${n ? `${n}回転${half ? '半' : ''}` : '半回転'}）`;
  });
}

/** 続き写真で読んだ行の技名を、ダンサーのふだんの言い方に: 「レフト1回→ライト3回」→「レフトターン1回→ライトターン3回」 */
export function spokenName(name: string): string {
  return spellRotations(name)
    .replace(/左回りターン/g, 'レフトターン').replace(/右回りターン/g, 'ライトターン')
    .replace(/(レフト|ライト|インサイド|アウトサイド)(?!ターン)/g, '$1ターン')
    .replace(/CBL(?=インサイド|アウトサイド)/g, 'CBL＋')
    .replace(/男性?の?(?=レフト|ライト)/g, '男性の');
}

export type StoryLine = { label: '入り方' | '男性' | '女性'; text: string };

/** routine.moves[].story → 画面の行。中身が無ければ空 */
export function storyLines(raw: unknown): StoryLine[] {
  if (!raw || typeof raw !== 'object') return [];
  const o = raw as Record<string, unknown>;
  return ([['入り方', o.entry], ['男性', o.leader], ['女性', o.follower]] as const)
    .filter((x): x is readonly [StoryLine['label'], string] => typeof x[1] === 'string' && x[1].trim() !== '')
    .map(([label, text]) => ({ label, text: text.trim() }));
}

function parseSteps(raw: unknown): SheetStep[] {
  if (!Array.isArray(raw)) return [];
  const out: SheetStep[] = [];
  for (const s of raw.slice(0, 2)) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const step = { count: str(o.count), leader: str(o.leader), follower: str(o.follower) };
    if (step.count && (step.leader || step.follower)) out.push(step);
  }
  return out;
}

type ResultLike = {
  leader?: { side?: string | null } | null;
  style?: { onBeat?: string } | null;
  routine?: {
    timing?: string; bpm?: number | null; bpmSource?: string;
    grid?: { beatSec?: number; provisional?: boolean; phaseSource?: string; downbeatSource?: string } | null;
    moves?: unknown[];
  } | null;
  beatGrid?: { bpm?: number } | null;
};

/** result.json の文字列から振付シートを作る。routine.moves が無ければ null */
export function parseChoreoSheet(resultJson: string | null): ChoreoSheetData | null {
  if (!resultJson) return null;
  let d: ResultLike;
  try { d = JSON.parse(resultJson) as ResultLike; } catch { return null; }
  const moves = d?.routine?.moves;
  if (!Array.isArray(moves) || moves.length === 0) return null;

  const header: string[] = [];
  const timing = d.routine?.timing ?? d.style?.onBeat;
  // ユーザーの動画は基本 On2。On1 と決まったときだけ On1、無い・unclear は On2（サーバーの normalize と同じ既定）
  header.push(timing === 'on1' ? 'On1' : 'On2');
  const bpm = d.routine?.bpm ?? d.beatGrid?.bpm;
  const hasBpm = typeof bpm === 'number' && bpm > 0;
  // 位相を確定できず暫定の格子を使ったとき（無音で入れ替わりが少ない動画。grid.provisional）は、「1」の位置が当て推量なのでカウントを出さない
  const phaseConfirmed = d.routine?.grid?.phaseSource === 'manual' || d.routine?.grid?.downbeatSource === 'manual';
  const provisional = d.routine?.grid?.provisional === true && !phaseConfirmed;
  if (hasBpm) header.push(d.routine?.bpmSource === 'routine' || provisional ? `テンポ≈${Math.round(bpm)}（推定）` : `BPM ${Math.round(bpm)}`);
  if (d.leader?.side === 'right') header.push('男＝右スタート');
  else if (d.leader?.side === 'left') header.push('男＝左スタート');

  const gridBeat = d.routine?.grid?.beatSec;
  const beatSec = typeof gridBeat === 'number' && gridBeat > 0 ? gridBeat : hasBpm ? 60 / bpm : null;

  const rows: SheetRow[] = [];
  // 女性の画面の側（立ち位置）: その行の sides.followerStart、無ければ前の行の終わり、最初は男の側の反対
  let followerSide: 'left' | 'right' | null =
    d.leader?.side === 'right' ? 'left' : d.leader?.side === 'left' ? 'right' : null;
  moves.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as RoutineMove & { steps?: unknown; sides?: MoveSides | null };
    const sidesEff = effectiveSides(m.move, m.sides);   // 抜けない技は終わりの側 = 始まりの側
    const fs = sideOf(sidesEff?.followerStart), fe = sideOf(sidesEff?.followerEnd);
    if (fs) followerSide = fs;
    const startPos = startPosLabel(followerSide);
    // 終わりの側: 見えていればそれ、無ければ通過する技（CBL 系・男の左右を通る）なら反対側へ
    if (fe) followerSide = fe;
    else if (followerSide && (PASS_MOVES.has(String(m.move)) || m.passSide === 'left' || m.passSide === 'right')) {
      followerSide = followerSide === 'left' ? 'right' : 'left';
    }
    const rawName = (typeof m.name === 'string' && m.name.trim())
      || MOVE_LABEL[m.move as RoutineMoveId] || String(m.move ?? '技');
    const counts = typeof m.counts === 'number' && m.counts > 0 ? m.counts : 8;
    const start = typeof m.start === 'number' ? m.start : null;
    const rawSc = (m as { startCount?: unknown }).startCount;
    const startCount = typeof rawSc === 'number' && rawSc >= 1 && rawSc <= 8 ? Math.round(rawSc) : 1;
    const next = moves.slice(index + 1).find(x => typeof (x as RoutineMove)?.start === 'number') as RoutineMove | undefined;
    let end: number | null = null;
    if (start !== null) {
      if (next?.start !== undefined && next.start > start) end = next.start;
      else if (beatSec) end = start + counts * beatSec;
    }
    const name = spellRotations(dancerTurnName(m) ?? rawName.replace(/\s*[?？]$/, ''));
    const hands = handStates(m);
    const plain = plainMove(m);
    const story = storyLines((m as { story?: unknown }).story);
    const unsure = isUncertain(m, rawName) || hands.conflict;
    const maybe = story.length > 0 && unsure ? 'たぶん ' : '';
    // 入り方が分かっていれば手の状態より先に言う（「オープンブレイクからの逆CBL」。手の状態は下の手の欄に出る）
    const entry = (m as { entryMove?: unknown }).entryMove, openBreak = entry === 'open_break';
    // 前の技の手で始まっても、組んでから通す行は「クローズドで CBL」（「左手同士で CBL」だと、左手をつないだまま通したように読める）
    const startHand = hands.start === 'none' ? null : entry === 'closed' ? 'closed' : hands.start;
    const said = spokenName(rawName.replace(/\s*[?？]$/, ''));
    // 「組んで右回りに1周」のように動作で始まる名前は「〜から、組んで…」
    const from = !openBreak ? '' : /^[^A-Za-zァ-ヶ→]*?(?:て|で|まま)/.test(said) ? 'オープンブレイクから、' : 'オープンブレイクからの';
    const spoken = from + said;
    const facing = (m as { facing?: { start?: unknown; end?: unknown } | null }).facing;
    const facing0 = facingWord(facing?.start), facing1 = facing?.end === 'face' ? null : facingWord(facing?.end);
    const endHand = plain ? null : endHandLabel(hands);
    const diagram = diagramFor(m);
    if (plain && diagram?.turn) { diagram.turn.plain = plain.move; diagram.caption = ''; }
    // 「レフトターン1回→ライトターン3回」のように向きの違うターンが続く行は、図にも全部書く（turn に入るのは最後の 1 つだけ）
    else if (story.length && diagram?.turn?.by === 'follower' && !diagram.pass && /^(?:(?:レフト|ライト)ターン\d*回?→?){2,}$/.test(spoken)) {
      diagram.turn.plain = spoken; diagram.caption = `女: ${spoken}`;
    }
    rows.push({
      index,
      no: index + 1,
      start,
      end,
      time: start === null ? '' : fmtClock(start),
      counts: provisional ? '' : countsLabel(startCount, counts),
      startCount,
      beats: counts,
      move: typeof m.move === 'string' ? m.move : undefined,
      ...(phaseConfirmed ? { phaseConfirmed: true } : {}),
      ...(provisional ? { countUnknown: true } : {}),
      name: plain?.move ?? (story.length ? spoken : name),
      title: plain?.move ?? (!story.length ? (openBreak ? 'オープンブレイクからの ' : '') + titleWithHand(name, m.move, hands.start)
        : maybe + (openBreak ? spoken : titleWithHand(spoken, m.move, startHand))),
      endHand: endHand && facing1 ? `${endHand}（${facing1}）` : endHand,
      ...(plain ? { plainHands: plain.hands } : {}),
      ...(story.length ? { story } : {}),
      handNote: hands.conflict ? HAND_CONFLICT_NOTE : null,
      startPos: startPos && facing0 ? `${startPos}（${facing0}）` : startPos,
      // 「2で…」の数字も当て推量になる。流れで読んだ行に技の型どおりの手順を並べると、文と食い違う
      steps: provisional || (story.length && (m as { stepsSource?: unknown }).stepsSource === 'template') ? [] : parseSteps(m.steps),
      hold: plain?.hands ?? holdLabel(hands.start, hands.end),
      turn: isPassHalfTurn(m) ? null : rowTurnLabel(m),
      leaderTurn: story.length ? null : leaderTurnLabel(m.leaderTurn),   // 流れで読んだ行は「男性」の文に書いてある
      pass: passLabel(m.passSide, sidesEff),
      uncertain: !plain && !story.length && unsure,   // ふつうの言葉の行は文の中の「たぶん」で伝える
      diagram,
    });
  });
  return rows.length ? { header, rows, beatSec, legend: TURN_LEGEND } : null;
}

/** 技1つ分の写真。v2 は1コマずつ（frames）、v1（古いジョブ）は横に並べた帯（strip）だけ */
/** count = 技の頭から数えた拍（1〜8）、label = そのコマの説明（「通過」「右回り中」等）。古い index.json には無い */
export type MoveShot = { t: number | null; url: string; count?: number; label?: string };
export type MoveFrameSet = { strip: string | null; frames: MoveShot[] };

/**
 * サーバーの out/move_frames/index.json → 行 index ごとの写真。
 * v2: moves[].frames = [{t, url, count?, label?}]（主ペアを切り取った1コマずつ。見どころの瞬間とその拍・説明）＋ url（帯）。
 * v1: url（帯）だけ。
 * routine が書き直されて画像が古くなっている行（開始時刻が合わない）は使わない
 */
export function parseMoveFrames(json: unknown, rows: SheetRow[]): Map<number, MoveFrameSet> {
  const out = new Map<number, MoveFrameSet>();
  const list = (json as { moves?: unknown })?.moves;
  if (!Array.isArray(list)) return out;
  const byIndex = new Map(rows.map(r => [r.index, r]));
  for (const e of list as { index?: unknown; start?: unknown; url?: unknown; frames?: unknown }[]) {
    if (typeof e?.index !== 'number') continue;
    const row = byIndex.get(e.index);
    if (!row) continue;
    if (typeof e.start === 'number' && row.start !== null && Math.abs(e.start - row.start) > 0.05) continue;
    const frames: MoveShot[] = [];
    if (Array.isArray(e.frames)) {
      for (const f of e.frames as { t?: unknown; url?: unknown; count?: unknown; label?: unknown }[]) {
        if (typeof f?.url !== 'string') continue;
        const shot: MoveShot = { t: typeof f.t === 'number' ? f.t : null, url: f.url };
        if (typeof f.count === 'number' && f.count >= 1 && f.count <= 8) shot.count = f.count;
        if (typeof f.label === 'string' && f.label.trim()) shot.label = f.label.trim();
        frames.push(shot);
      }
    }
    const strip = typeof e.url === 'string' ? e.url : null;
    if (!strip && frames.length === 0) continue;
    out.set(e.index, { strip, frames });
  }
  return out;
}

/** 写真の URL を差し替える（サーバー相対パス → 絶対 URL） */
export function mapFrameUrls(set: MoveFrameSet, fn: (url: string) => string): MoveFrameSet {
  return { strip: set.strip ? fn(set.strip) : null, frames: set.frames.map(f => ({ ...f, url: fn(f.url) })) };
}

/** index.json がまだ作成途中か（サーバーは1枚できるごとに complete:false で書き直す。古い形式は完成扱い） */
export function moveFramesPending(json: unknown): boolean {
  return (json as { complete?: unknown })?.complete === false;
}

/** 動画の t 秒が、技の頭（カウント1）から数えて何カウント目か（1〜8） */
export function countAt(t: number, start: number, beatSec: number): number {
  const k = Math.floor((t - start) / beatSec + 1e-6);
  return ((k % 8) + 8) % 8 + 1;
}

/** 見出しの下に出すサマリの最大文字数（スマホで 2 行程度） */
export const SUMMARY_MAX_CHARS = 60;

/**
 * 新形式の report.md（「## 詳細（根拠）」を持つもの）の冒頭サマリを、短い1行にする。
 * 題の下・最初の ## の前の最初の段落から、文（。！？ で終わる。半角の ? は技名の「推定」印なので区切りにしない）を頭から SUMMARY_MAX_CHARS 字まで取る。
 * 文の途中では切らない。最初の文だけで長すぎるときは出さない（空配列）。
 * 以前は3行まで丸ごと出していて、長い段落が折り返して文の切れ端のように見えていた。
 * 旧形式のレポートは冒頭が長いので出さない
 */
export function reportSummary(md: string | null): string[] {
  if (!md || !/^##\s+詳細/m.test(md)) return [];
  let first = '';
  for (const line of md.split('\n')) {
    const t = line.trim();
    if (/^##\s/.test(t)) break;
    if (!t || /^#\s/.test(t)) continue;
    first = t.replace(/^>\s*/, '');
    break;
  }
  if (!first) return [];
  const sentences = first.match(/[^。！？]+[。！？]+|[^。！？]+$/g) ?? [];
  let out = '';
  for (const s of sentences) {
    const next = out + s.trim();
    if (next.length > SUMMARY_MAX_CHARS) break;
    out = next;
  }
  return out ? [out] : [];
}

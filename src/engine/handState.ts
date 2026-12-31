import type { RoutineHold, RoutineMove } from './routineClip';

/**
 * 手の状態。技は「手の状態＋動き」で書く（2026-12-18 にユーザーと決めた定義）:
 * - 順手 = 無理のない持ち方。手首はいつも順手（回るときは手の中で滑る）
 * - クロス = 両手が交差。男の右手が上か左手が上かを分ける。ねじれとは別
 * - ねじれ = 腕どうしが巻き付いた状態
 * - 女性が回ると腕の交差が変わる: クロス（右手が上）→ ライトターン → クロス（左手が上）、
 *   両手・順手 → ターン → ねじれ
 */
export const HOLD_STATE: Record<RoutineHold, string> = {
  LR: '男の左手×女の右手',
  RR: '右手同士',
  RL: '男の右手×女の左手',
  LL: '左手同士',
  double: '両手・順手',
  cross: '両手クロス',
  cross_R: '両手クロス（右手が上）',
  cross_L: '両手クロス（左手が上）',
  twist: '両手ねじれ',
  closed: 'クローズド',
  none: '手を離す',
};

export function holdOf(v: unknown): RoutineHold | null {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(HOLD_STATE, v) ? v as RoutineHold : null;
}

/** 腕の交差の段（右手が上のクロス = +1、順手 = 0、左手が上のクロス = −1）。女性の半回転で 1 段動く（ライト = −、レフト = +） */
const CROSS_LEVEL: Partial<Record<RoutineHold, number>> = { double: 0, cross_R: 1, cross_L: -1 };
/** 位置の入れ替わらない、女性のその場のターン（CBL は男も向きを変えるので規則を当てない） */
const IN_PLACE = new Set(['right_turn', 'left_turn', 'inside_turn', 'outside_turn']);

/**
 * 入りの手の状態と女性のターンから決まる、終わりの手の状態。
 * 'over' = ねじれ（2 段）を超える（途中で手を離すか持ち替えていないと起きない）。決められなければ null
 */
export function holdAfterTurn(m: Pick<RoutineMove, 'move' | 'turn' | 'holdStart' | 'leaderTurn'>): RoutineHold | 'over' | null {
  const t = m.turn;
  const from = m.holdStart ? CROSS_LEVEL[m.holdStart] : undefined;
  if (from === undefined || !t || t.by !== 'follower' || m.leaderTurn || !IN_PLACE.has(String(m.move))) return null;
  if ((t.direction !== 'left' && t.direction !== 'right') || typeof t.rotations !== 'number' || !(t.rotations > 0)) return null;
  const level = from + (t.direction === 'left' ? 1 : -1) * Math.round(t.rotations * 2);
  if (Math.abs(level) > 2) return 'over';
  return level === 0 ? 'double' : level === 1 ? 'cross_R' : level === -1 ? 'cross_L' : 'twist';
}

const TWO_HANDS = new Set<RoutineHold>(['double', 'cross', 'cross_R', 'cross_L', 'twist']);

export type HandStates = {
  start: RoutineHold | null;
  end: RoutineHold | null;
  /** 両手のまま回ったはずなのに、入り・終わりの手と回転が規則に合わない（向き・回数の読み違いか、持ち替えの見落とし） */
  conflict: boolean;
};

/** 行の入りと終わりの手の状態。終わりが「クロス」としか読めていなければ、規則で決まる方（右手/左手が上）まで書く */
export function handStates(m: Pick<RoutineMove, 'move' | 'turn' | 'holdStart' | 'holdEnd' | 'leaderTurn'>): HandStates {
  const start = holdOf(m.holdStart), end = holdOf(m.holdEnd);
  const after = holdAfterTurn(m);
  if (!after || !end || !TWO_HANDS.has(end)) return { start, end, conflict: false };   // 片手・離した = 途中で手が変わった。規則の外
  if (end === 'cross' && (after === 'cross_R' || after === 'cross_L')) return { start, end: after, conflict: false };
  return { start, end, conflict: after !== end };
}

/** 技名に手の状態がもう入っている（「クローズドでベーシック」「組んだまま揺れる」等） */
const NAME_HAS_HAND = /クローズド|組んだまま|両手|片手|クロス(?!ボディ)|手を離|手をつな|右手|左手|持ち替え/;
/** 手をつながない・手の状態を付けても意味の無い技 */
const NO_HAND_MOVES = new Set(['shine', 'hand_change']);

/** 見出し: 「両手クロス（右手が上）で ライトターン」。手が分からなければ技名だけ */
export function titleWithHand(name: string, move: unknown, start: RoutineHold | null): string {
  if (!start || NO_HAND_MOVES.has(String(move)) || NAME_HAS_HAND.test(name)) return name;
  return start === 'none' ? `手を離して ${name}` : `${HOLD_STATE[start]}で ${name}`;
}

/** 終わりの手の状態: 「終わり：両手クロス（左手が上）」。入りと同じ・分からなければ null */
export function endHandLabel(h: HandStates): string | null {
  return h.end && h.end !== h.start ? `終わり：${HOLD_STATE[h.end]}` : null;
}

export const HAND_CONFLICT_NOTE = '手の状態と回転が合わない（回る向き・回数の読み違いか、持ち替えの見落とし）';

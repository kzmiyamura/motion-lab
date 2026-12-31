import { holdOf } from './handState';
import type { RoutineHold, RoutineMove } from './routineClip';

/**
 * 技を「ふつうの言葉」の短い文で書く（2026-12-31 からの試し）。
 * routine.moves[].plainText が true の行だけに使う。まず 1 技で試し、ほかの行の書き方は変えない。
 * - 回る人・向き・回数が分からないときは推測で埋めず「分からない」と書く
 * - 自信が無いところは「?」ではなく「たぶん」（turn.rotationsUnsure / holdUnsure）
 */
export type PlainMove = {
  /** 動き: 「女性が右に、たぶん2回転」 */
  move: string;
  /** 手: 「右手どうしをつないで始め、最後も右手どうし」。手が分からなければ「つないでいる手は分からない」 */
  hands: string;
};

type PlainInput = Pick<RoutineMove, 'turn' | 'holdStart' | 'holdEnd'> & { plainText?: unknown; holdUnsure?: unknown };

const HAND_WORDS: Record<RoutineHold, string> = {
  LR: '男性の左手と女性の右手',
  RL: '男性の右手と女性の左手',
  RR: '右手どうし',
  LL: '左手どうし',
  double: '両手',
  cross: '交差した両手',
  cross_R: '男性の右手を上に交差した両手',
  cross_L: '男性の左手を上に交差した両手',
  twist: '腕が巻き付いた両手',
  closed: '組んだ形',
  none: '手を離した形',
};

/** 回転数: 2 → 「2回転」、1.5 → 「1回転半」、0.5 → 「半回転」 */
function rotationWords(n: number): string {
  const half = Math.round(n * 2) / 2;
  const whole = Math.floor(half);
  if (half === whole) return `${whole}回転`;
  return whole === 0 ? '半回転' : `${whole}回転半`;
}

function moveWords(turn: PlainInput['turn']): string | null {
  if (!turn || typeof turn !== 'object') return null;
  const who = turn.by === 'follower' ? '女性が' : turn.by === 'leader' ? '男性が' : turn.by === 'both' ? '2人とも' : 'どちらが回るかは分からないが、';
  const dir = turn.direction === 'right' ? '右に' : turn.direction === 'left' ? '左に' : '';
  const known = typeof turn.rotations === 'number' && turn.rotations >= 0.25;
  const maybe = (turn as { rotationsUnsure?: unknown }).rotationsUnsure === true ? 'たぶん' : '';
  const count = known ? `${maybe}${rotationWords(turn.rotations!)}` : '回る（回数は分からない）';
  const sep = dir && maybe && known ? '、' : '';
  return `${who}${dir}${sep}${count}${dir ? '' : '（向きは分からない）'}`;
}

function startWords(h: RoutineHold): string {
  return h === 'closed' ? '組んだ形で始め' : h === 'none' ? '手を離して始め' : `${HAND_WORDS[h]}をつないで始め`;
}

function handWords(m: PlainInput): string {
  const a = holdOf(m.holdStart), b = holdOf(m.holdEnd);
  const maybe = m.holdUnsure === true ? 'たぶん' : '';
  if (!a && !b) return 'つないでいる手は分からない';
  if (!a) return `始めの手は分からない。最後は${maybe}${HAND_WORDS[b!]}`;
  if (!b) return `${maybe}${startWords(a)}る。最後の手は分からない`;
  return `${maybe}${startWords(a)}、最後${a === b ? 'も' : 'は'}${maybe}${HAND_WORDS[b]}`;
}

/** 印の付いた行の文。印が無い・回る技でなければ null（今までの書き方のまま） */
export function plainMove(m: PlainInput): PlainMove | null {
  if (m.plainText !== true) return null;
  const move = moveWords(m.turn);
  return move ? { move, hands: handWords(m) } : null;
}

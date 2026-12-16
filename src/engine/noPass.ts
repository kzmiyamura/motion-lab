/**
 * 女性が男性の反対側へ抜けない技（その場で動く・手を替える・止まる技）。
 * CV の立ち位置（sides.followerStart ≠ followerEnd）が食い違っても、これらの技では
 * 「反対側へ」の点線矢印・チップ・終わりの側の入れ替えを出さない（技名か CV のどちらかが怪しい印として、
 * sheetState が「立ち位置が食い違う（CV）」の警告だけ残す）。
 * 使う所: MoveDiagram（図の通り道）・sheetState（通過の部品・終わりの位置）・choreoSheet（図・チップ・終わりの側）
 *
 * 明示の passSide（男の左/右を通る・return）は技名より新しい情報として、ここでは打ち消さない。
 */
export const NO_PASS_MOVES: ReadonlySet<string> = new Set([
  'basic', 'shine', 'hand_change', 'dip',
  'right_turn', 'left_turn', 'inside_turn', 'outside_turn', 'leader_turn',
]);

type Side = 'left' | 'right';
const side = (v: unknown): Side | null => (v === 'left' || v === 'right' ? v : null);

/** この技は女性が反対側へ抜けないのに、CV の立ち位置は入れ替わって見えるか */
export function sidesConflictWithMove(move: unknown, sides?: { followerStart?: unknown; followerEnd?: unknown } | null): boolean {
  const fs = side(sides?.followerStart), fe = side(sides?.followerEnd);
  return typeof move === 'string' && NO_PASS_MOVES.has(move) && !!fs && !!fe && fs !== fe;
}

/** 描く・数えるための sides。食い違うときは終わりの側を始まりと同じにする（元のオブジェクトは変えない） */
export function effectiveSides<T extends { followerStart?: unknown; followerEnd?: unknown }>(move: unknown, sides: T | null | undefined): T | null | undefined {
  if (!sidesConflictWithMove(move, sides)) return sides;
  return { ...sides, followerEnd: sides!.followerStart } as T;
}

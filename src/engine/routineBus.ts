import type { Routine } from './routineClip';
import type { DanceScore } from './scoreClip';

/**
 * 解析レポート → 3D タブへルーティンを渡す受け渡し口。
 * 3D タブは開いている間だけマウントされるので、まず置いておき、
 * イベントで App（タブ切り替え）と SalsaStage3D（読み込み）に知らせる。
 */
export const ROUTINE_EVENT = 'motionlab:routine';

/** 動画から作った譜面（out/dance.json）。あれば手描きの振付を並べる代わりに、動画どおりの動きを再生する */
/** at = この時刻（元の動画の秒）の技から流す。無ければ頭から */
export type ScorePlay = { score: DanceScore; rows: { start: number; name: string }[]; videoUrl: string | null; at?: number | null };
type Pending = { routine: Routine | null; title: string; play?: ScorePlay };
let pending: Pending | null = null;

export function sendRoutineTo3D(routine: Routine | null, title: string, play?: ScorePlay): void {
  pending = { routine, title, play };
  window.dispatchEvent(new Event(ROUTINE_EVENT));
}

/** 受け取ったら消す（同じルーティンを二重に読み込まない） */
export function takePendingRoutine(): Pending | null {
  const p = pending;
  pending = null;
  return p;
}

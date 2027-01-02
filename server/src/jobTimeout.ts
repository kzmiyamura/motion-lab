/** 1 本の解析の制限時間（ms）。長い動画は長さに比例させる（1 秒につき 75 秒）。
 *  AbortSignal.timeout は整数しか受けず、小数だと解析が始まる前に落ちるので切り上げる */
export const jobTimeoutMs = (baseMs: number, durationSec: number | null | undefined): number =>
  Math.ceil(Math.max(baseMs, (durationSec ?? 0) * 75_000));

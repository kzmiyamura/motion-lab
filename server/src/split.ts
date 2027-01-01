/** 長い動画の読み取りを分けて同時に進めるための小道具 */

/** size 個くらいずつに、なるべく同じ長さで分ける（size の 1.25 倍までは分けない） */
export function splitEven<T>(list: T[], size: number): T[][] {
  const n = list.length <= size * 1.25 ? 1 : Math.ceil(list.length / size);
  return Array.from({ length: n }, (_, k) => list.slice(Math.round((k * list.length) / n), Math.round(((k + 1) * list.length) / n)));
}

/** limit 本まで同時に動かす。並びは保ち、失敗した分は Error のまま返す */
export async function inParallel<T>(jobs: (() => Promise<T>)[], limit: number): Promise<(T | Error)[]> {
  const out: (T | Error)[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next++;
      try { out[i] = await jobs[i](); } catch (e) { out[i] = e instanceof Error ? e : new Error(String(e)); }
    }
  }));
  return out;
}

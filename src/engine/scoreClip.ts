import type { ArmSegment, MotionClip } from '../components/MocapFigure';
import { ANKLE_Y, CHARGE_POW, HEEL_DROP, STEP_LIFT, cblHeelAt, placeJointsWorld, type WorldFoot } from './scriptedClip';
import { HIP_DX, LEG_MAX } from './rigDims';

/**
 * 踊りの譜面（サーバーの analysis/dance_score.py が動画から作る out/dance.json）→ 3D クリップ。
 *
 * 技の名前から手描きの振付を並べる routineClip.ts と違い、**その動画の 2 人が実際にいた場所・向いた向き・
 * 踏んだ所・つないだ手**をそのまま動きにする。手描きが無い技も、動画どおりに再生できる。
 */
export type ScoreBody = {
  /** 立っているときの腰の高さ [m]。手首・肘の高さはこれを基準に作ってある */
  hipY: number;
  x: number[]; z: number[];
  /** 度。積み上げ（+ = 本人の左回り） */
  yaw: number[];
  /** 顔の向き（度、yaw と同じ積み上げ方）。無い譜面では相手の方を見る */
  head?: number[];
  /** [左足, 右足][コマ][x, z, 床からの高さ]。動画の足首の動きそのもの。無い古い譜面では steps（歩）から運びを作る */
  foot?: [number, number, number][][];
  /** [左, 右][コマ][x, y, z]。y は床から */
  wrist: [number, number, number][][];
  elbow: [number, number, number][][];
};
export type DanceScore = {
  version: number; from: number; to: number; fps: number;
  /** カウント 1 の時刻（動画の秒）と 8 カウントの長さ。分からない動画は null */
  count1: number | null; period8: number | null;
  /** 踊りの途中で 4 拍足した動画だけ: to（動画の秒）までは、その行の「1」と長さで数える。最後は to = null */
  parts?: { to: number | null; count1Sec: number; period8Sec: number }[] | null;
  leader: ScoreBody; follower: ScoreBody;
  /** link: 男性の手 + 女性の手（"LR"）、touch: 相手の体に置いた手（"mR>back"） */
  hands: { t0: number; t1: number; link: string[]; touch: string[] }[];
  /** [着く時刻, 0 = 男 / 1 = 女, 0 = 左足 / 1 = 右足, x, z, カウント] */
  steps: [number, number, number, number, number, number][];
};

/** out/dance.json を確かめて読む。形が違う・空なら null */
export function parseDanceScore(json: unknown): DanceScore | null {
  const s = json as DanceScore | null;
  const ok = (b: ScoreBody | undefined, n: number) => !!b && [b.x, b.z, b.yaw, b.head ?? b.yaw, ...(b.wrist ?? []), ...(b.elbow ?? []), ...(b.foot ?? [])].every((a) => Array.isArray(a) && a.length === n)
    && b.wrist?.length === 2 && b.elbow?.length === 2;
  const n = s?.leader?.x?.length ?? 0;
  return s && s.version === 1 && n > 2 && s.fps > 0 && ok(s.leader, n) && ok(s.follower, n) && Array.isArray(s.hands) && Array.isArray(s.steps) ? s : null;
}

/** 動画の sec 秒で使う [1 の時刻, 8 カウントの長さ] */
function lineAt(s: Pick<DanceScore, 'count1' | 'period8' | 'parts'>, sec: number): [number, number] | null {
  const p = s.parts?.find((q) => q.to === null || sec < q.to);
  return p ? [p.count1Sec, p.period8Sec] : s.count1 === null || !s.period8 ? null : [s.count1, s.period8];
}

/** 譜面の頭から t 秒のカウント（1〜8）。カウントの分からない動画は null */
export function countAt(s: Pick<DanceScore, 'from' | 'count1' | 'period8' | 'parts'>, t: number): number | null {
  const line = lineAt(s, s.from + t);
  if (!line) return null;
  const beat = Math.floor((s.from + t - line[0]) / (line[1] / 8) + 1e-6);
  return ((beat % 8) + 8) % 8 + 1;
}

const D2R = Math.PI / 180;
const N_JOINTS = 19, LELB = 3, LWRI = 5, LEAR = 13, REAR = 14;
const LEG_REACH = LEG_MAX * 0.992;      // 膝が伸び切らない長さ
const FOOT_FAR = 0.44;                  // 体の真ん中から足までの上限
const SPIN_FROM = 60 * D2R, SPIN_TO = 130 * D2R;   // 踏んだあと体がこれだけ回ったら、足は軸の下へ寄る
const smoothstep = (u: number) => { const v = Math.min(1, Math.max(0, u)); return v * v * (3 - 2 * v); };

const FEET_SIDE = 0.14, FEET_CROSS = 0.24;         // 両足首の間隔 [m]: 並んでいるとき / 交差しているとき（前後）

/** 右足から左足への間を広げる動き（左足をどれだけ動かすか）。並んでいれば左右へ、交差していれば前後へ分ける（すねどうしが刺さらない） */
function spread(l: { x: number; z: number }, r: { x: number; z: number }, yaw: number): [number, number] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const dx = (l.x - r.x) * c - (l.z - r.z) * s, dz = (l.x - r.x) * s + (l.z - r.z) * c;      // 体の左が +x、前が +z
  const wide = Math.max(0, Math.sqrt(Math.max(0, FEET_SIDE ** 2 - dz * dz)) - dx);
  const k = dx >= 0.02 ? 0 : Math.min(1, (0.02 - dx) / 0.06);                               // 並び → 交差の境目で飛ばない
  const px = wide * (1 - k), pz = Math.max(0, FEET_CROSS - Math.abs(dz)) * k * (dz < 0 ? -1 : 1);
  return [px * c + pz * s, -px * s + pz * c];
}

/** 運んでいる足が、踏んでいる足のすねを通り抜けないようによける。踏んだ足は動かさない（着く場所は clearSteps で離してある） */
function keepApart(feet: [WorldFoot, WorldFoot], yaw: number) {
  const [l, r] = feet, k = Math.min(1, Math.max(l.lift, r.lift) / 0.02);
  const [x, z] = spread(l, r, yaw);
  if (l.lift >= r.lift) { l.x += x * k; l.z += z * k; } else { r.x -= x * k; r.z -= z * k; }
}

/** 足が着く場所を、そのとき踏んでいる反対の足から離しておく */
function clearSteps(steps: DanceScore['steps'], yawAt: (who: number, t: number) => number): DanceScore['steps'] {
  const last = new Map<string, { x: number; z: number }>();
  return [...steps].sort((a, b) => a[0] - b[0]).map(([t, w, f, x, z, c]) => {
    const me = { x, z }, other = last.get(`${w}${1 - f}`);
    if (other) {
      const [dx, dz] = f === 0 ? spread(me, other, yawAt(w, t)) : spread(other, me, yawAt(w, t)).map((v) => -v);
      me.x += dx; me.z += dz;
    }
    last.set(`${w}${f}`, me);
    return [t, w, f, me.x, me.z, c];
  });
}

/** 顔を yaw [rad] に向ける。顔の向きは両耳の線で持つ（coupleGuide が体に対する首の回りに直す） */
function face(j: number[], yaw: number) {
  const at = (q: number) => (j[LEAR * 3 + q] + j[REAR * 3 + q]) / 2, x = at(0), z = at(2);
  const half = Math.hypot(j[LEAR * 3] - j[REAR * 3], j[LEAR * 3 + 2] - j[REAR * 3 + 2]) / 2;
  const dx = half * Math.cos(yaw), dz = -half * Math.sin(yaw);
  j[LEAR * 3] = x + dx; j[LEAR * 3 + 2] = z + dz;
  j[REAR * 3] = x - dx; j[REAR * 3 + 2] = z - dz;
}

type Land = { t: number; x: number; z: number; lift: number; charge: boolean };
type Pose = { x: number; z: number; yaw: number };

/** 1 本の足の歩の並び。反対の足が着いてから動き出す（On2 は必ずどちらかの足が動いている） */
function landings(steps: DanceScore['steps'], who: number, foot: number, beat: number): Land[] {
  const mine = steps.filter((s) => s[1] === who && s[2] === foot);
  const other = steps.filter((s) => s[1] === who && s[2] !== foot).map((s) => s[0]);
  return mine.map((s, i) => {
    const prev = i ? mine[i - 1][0] : -Infinity;
    const from = other.filter((t) => t < s[0] - 0.02 && t > prev).pop() ?? s[0] - beat;
    return { t: s[0], x: s[3], z: s[4], lift: from, charge: s[0] - from > 1.3 * beat };
  });
}

export function scoreClip(score: DanceScore, moves: { start?: number; name?: string }[] = []): MotionClip {
  const n = score.leader.x.length;
  const period = score.period8 ?? 2.6, beat = period / 8;
  const bodies = [score.leader, score.follower] as const;
  const poseAt = (w: number, t: number): Pose => {
    const b = bodies[w], u = Math.min(n - 1, Math.max(0, t * score.fps)), i = Math.min(n - 2, Math.floor(u)), k = u - i;
    const mix = (a: number[]) => a[i] + (a[i + 1] - a[i]) * k;
    return { x: mix(b.x), z: mix(b.z), yaw: mix(b.yaw) * D2R };
  };
  const steps = clearSteps(score.steps, (w, t) => poseAt(w, t).yaw);
  const lands = [0, 1].map((w) => [0, 1].map((f) => landings(steps, w, f, beat)));

  /** 踏んでいる足。床の同じ場所に残すが、体が大きく回ったら軸の下へ寄せ、届かない所までは置いていかない */
  const planted = (w: number, f: number, l: Land, t: number): [number, number] => {
    const p = poseAt(w, t), turned = Math.abs(p.yaw - poseAt(w, l.t).yaw);
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    let lx = (l.x - p.x) * c - (l.z - p.z) * s, lz = (l.x - p.x) * s + (l.z - p.z) * c;
    const spin = smoothstep((turned - SPIN_FROM) / (SPIN_TO - SPIN_FROM)), side = f === 0 ? 1 : -1;
    lx += (side * 0.085 - lx) * spin; lz += (0.02 * side - lz) * spin;
    const d = Math.hypot(lx, lz);
    if (d > FOOT_FAR) { lx *= FOOT_FAR / d; lz *= FOOT_FAR / d; }
    return [p.x + lx * c + lz * s, p.z - lx * s + lz * c];
  };
  const footAt = (w: number, f: number, t: number): { x: number; z: number; lift: number } => {
    const seen = bodies[w].foot?.[f];
    if (seen) { const [x, z, lift] = seen[Math.min(n - 1, Math.round(t * score.fps))]; return { x, z, lift }; }
    const ls = lands[w][f];
    if (!ls.length) {
      const p = poseAt(w, t), side = (f === 0 ? 1 : -1) * 0.1;
      return { x: p.x + side * Math.cos(p.yaw), z: p.z - side * Math.sin(p.yaw), lift: 0 };
    }
    let i = 0;
    while (i < ls.length - 1 && ls[i].t < t) i++;            // i = 次に着く歩
    const next = ls[i], last = ls[Math.max(0, i - 1)];
    if (t >= next.t || i === 0) { const [x, z] = planted(w, f, i === 0 && t < next.t ? ls[0] : next, t); return { x, z, lift: 0 }; }
    const [x0, z0] = planted(w, f, last, t);
    if (t <= next.lift) return { x: x0, z: z0, lift: 0 };
    const s = smoothstep((t - next.lift) / (next.t - next.lift)), u = next.charge ? Math.pow(s, CHARGE_POW) : s;
    const [x1, z1] = planted(w, f, next, t);
    const dist = Math.hypot(x1 - x0, z1 - z0);
    return { x: x0 + (x1 - x0) * u, z: z0 + (z1 - z0) * u, lift: Math.sin(u * Math.PI) * STEP_LIFT * Math.max(0.6, Math.min(1, dist / 0.15)) };
  };

  const frames: MotionClip['frames'] = [];
  for (let i = 0; i < n; i++) {
    const t = i / score.fps, p: MotionClip['frames'][number]['p'] = {};
    const pose = [poseAt(0, t), poseAt(1, t)];
    for (const w of [0, 1]) {
      const me = pose[w], you = pose[1 - w], line = lineAt(score, score.from + t), count = line ? (score.from + t - line[0]) / (line[1] / 8) + 1 : 1;
      const feet = (['L', 'R'] as const).map((side, f): WorldFoot => ({
        ...footAt(w, f, t), heel: score.count1 === null ? 0 : cblHeelAt(side, count, w === 1),
      })) as [WorldFoot, WorldFoot];
      keepApart(feet, me.yaw);
      let hipY = bodies[w].hipY - HEEL_DROP * Math.max(feet[0].heel, feet[1].heel);
      feet.forEach((q, f) => {                               // 足が遠いときは腰を落とす（膝を使って踏み込む）
        const side = (f === 0 ? 1 : -1) * HIP_DX;
        const h = Math.hypot(q.x - me.x - side * Math.cos(me.yaw), q.z - me.z + side * Math.sin(me.yaw));
        hipY = Math.min(hipY, ANKLE_Y - HEEL_DROP * q.heel + q.lift + Math.sqrt(Math.max(0.3, LEG_REACH ** 2 - h * h)));
      });
      const j = placeJointsWorld(me.x, me.z, me.yaw, hipY, you.x, you.z, feet);
      const head = bodies[w].head;
      if (head) face(j.j, head[i] * D2R);
      for (const k of [0, 1]) {
        const e = bodies[w].elbow[k][i], h = bodies[w].wrist[k][i];
        for (const q of [0, 1, 2]) { j.j[(LELB + k) * 3 + q] = e[q]; j.j[(LWRI + k) * 3 + q] = h[q]; }
        j.v[LELB + k] = 1; j.v[LWRI + k] = 1;
      }
      p[String(w)] = j;
    }
    frames.push({ t, p });
  }

  const hand = (s: string) => s as 'L' | 'R';
  const segments: ArmSegment[] = score.hands.map((h) => {
    const links = h.link.map((l) => ({ leader: hand(l[0]), follower: hand(l[1]) }));
    const state = (who: 'leader' | 'follower', k: 'L' | 'R') => (links.some((l) => l[who] === k) ? 'hold' as const : 'free' as const);
    return {
      t0: h.t0, t1: h.t1, phase: links.length ? 'hold' : 'open', hold: links[0] ?? null, links, touch: h.touch,
      leader: { L: state('leader', 'L'), R: state('leader', 'R') }, follower: { L: state('follower', 'L'), R: state('follower', 'R') },
      confidence: 'observed',
    };
  });
  const duration = (n - 1) / score.fps;
  return {
    version: 1, fps: score.fps, duration, leaderPid: 0, joints: new Array(N_JOINTS).fill('') as string[],
    events: moves.filter((m) => m.name).map((m) => ({ t: Math.max(0, (m.start ?? score.from) - score.from), type: m.name!, by: 'pair' })),
    frames,
    beatGrid: { bpm: 60 / beat, firstBeatSec: (((score.count1 === null ? 0 : score.count1 - score.from) % period) + period) % period, beatIntervalSec: beat, confidence: 1 },
    armTimeline: { version: 1, source: 'score', segments },
  };
}

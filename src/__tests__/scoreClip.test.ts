import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { countAt, parseDanceScore, scoreClip, type DanceScore, type ScoreBody } from '../engine/scoreClip';
import { CoupleSolver, buildRigObjects, type Rig } from '../engine/coupleSolver';
import { wristWorld } from '../engine/rigMetrics';

/** 2 人が 0.7m 離れて向かい合い、男の左手と女の右手をつないだまま、3〜4 秒に女が 1 回左へ回る譜面 */
function make(opts: { turn?: number; link?: string[]; count1?: number | null; look?: number } = {}): DanceScore {
  const fps = 30, n = 181, beat = 0.325;
  const body = (x: number, yaw: (t: number) => number, hipY: number, sign: number): ScoreBody => {
    const b: ScoreBody = { hipY, x: [], z: [], yaw: [], wrist: [[], []], elbow: [[], []] };
    for (let i = 0; i < n; i++) {
      const a = yaw(i / fps), c = Math.cos((a * Math.PI) / 180), s = Math.sin((a * Math.PI) / 180);
      b.x.push(x); b.z.push(0); b.yaw.push(a);
      [1, -1].forEach((side, k) => {
        const at = (lat: number, fwd: number, y: number): [number, number, number] => [x + lat * side * c + fwd * s, y, -lat * side * s + fwd * c];
        b.elbow[k].push(at(0.22, 0.05, 1.15));
        b.wrist[k].push(at(0.16, 0.28, 1.1));
      });
    }
    void sign;
    return b;
  };
  const steps: DanceScore['steps'] = [];
  for (const who of [0, 1]) for (const foot of [0, 1]) {
    const counts = (who === 0) === (foot === 0) ? [1, 3, 6] : [2, 5, 7];
    for (let bar = -1; bar < 3; bar++) for (const c of counts) {
      const t = 0.4 + (bar * 8 + c - 1) * beat;
      if (t > 0 && t < 6) steps.push([t, who, foot, who ? 0.35 : -0.35, foot ? 0.1 : -0.1, c]);
    }
  }
  steps.sort((a, b) => a[0] - b[0]);
  const face = (b: ScoreBody): ScoreBody => (opts.look === undefined ? b : { ...b, head: b.yaw.map((y) => y + opts.look!) });
  const spin = (t: number) => -90 + (opts.turn ?? 0) * Math.min(1, Math.max(0, t - 3));
  return {
    version: 1, from: 10, to: 16, fps, count1: opts.count1 === undefined ? 10.4 : opts.count1, period8: beat * 8,
    leader: body(-0.35, () => 90, 1.0, 1), follower: face(body(0.35, spin, 0.975, -1)),
    hands: [{ t0: 0, t1: 6, link: opts.link ?? ['LR'], touch: [] }], steps,
  };
}

function run(score: DanceScore, each: (rigs: [Rig, Rig], t: number) => void) {
  const clip = scoreClip(score);
  const solver = new CoupleSolver(clip, { noArmTimeline: false, keyPose: true });
  const rigs: [Rig, Rig] = [buildRigObjects(), buildRigObjects()];
  for (let i = 0; i < clip.frames.length; i++) {
    solver.step(rigs, i / clip.fps, 1 / clip.fps);
    rigs.forEach((r) => r.root.updateMatrixWorld(true));
    each(rigs, i / clip.fps);
  }
  return clip;
}

describe('踊りの譜面 → 3D', () => {
  it('形の違う JSON は読まない', () => {
    expect(parseDanceScore(null)).toBeNull();
    expect(parseDanceScore({ version: 2 })).toBeNull();
    const s = make();
    expect(parseDanceScore(s)).toBe(s);
    expect(parseDanceScore({ ...s, leader: { ...s.leader, yaw: s.leader.yaw.slice(1) } })).toBeNull();
  });

  it('つないだ手は 2 人で同じ 1 点にある（1 組でも 2 組でも）', () => {
    for (const link of [['LR'], ['LR', 'RL']]) {
      let worst = 0;
      run(make({ link }), (rigs, t) => {
        if (t < 0.5) return;
        for (const l of link) {
          const a = wristWorld(rigs[0], l[0] === 'R' ? 1 : 0), b = wristWorld(rigs[1], l[1] === 'R' ? 1 : 0);
          worst = Math.max(worst, a.distanceTo(b));
        }
      });
      expect(worst).toBeLessThan(0.02);
    }
  });

  it('1 回転は 1 回転ぶん回り、向きも本人の左回りのまま', () => {
    let total = 0, prev: number | null = null;
    run(make({ turn: 360, link: [] }), (rigs, t) => {
      const y = rigs[1].root.rotation.y;
      if (t > 0.3 && prev !== null) total += y - prev;
      prev = y;
    });
    expect((total * 180) / Math.PI).toBeGreaterThan(340);
    expect((total * 180) / Math.PI).toBeLessThan(380);
  });

  it('踏んだ足は、反対の足が着くまで床を滑らない。関節に NaN も出ない', () => {
    const was = new Map<string, THREE.Vector3>(), slide: number[] = [], score = make();
    run(score, (rigs, t) => rigs.forEach((r, d) => [0, 1].forEach((k) => {
      const p = r.foot[k].getWorldPosition(new THREE.Vector3()), q = was.get(`${d}${k}`);
      expect(Number.isFinite(p.x + p.y + p.z + r.hips.position.y)).toBe(true);
      was.set(`${d}${k}`, p);
      const at = (mine: boolean) => score.steps.filter((s) => s[1] === d && (s[2] === k) === mine).map((s) => s[0]);
      const land = at(true).filter((x) => x <= t - 1 / 30).pop();
      const lift = at(false).find((x) => x > (land ?? 9) + 0.02) ?? 9;
      if (q && land !== undefined && t > 0.5 && t <= lift) slide.push(Math.hypot(p.x - q.x, p.z - q.z) * 30);
    })));
    slide.sort((a, b) => a - b);
    expect(slide.length).toBeGreaterThan(200);
    expect(slide[Math.floor(slide.length * 0.99)]).toBeLessThan(0.05);
  });

  it('動画から測った足があれば、歩の型ではなくその動きで運ぶ', () => {
    const s = make(), n = s.leader.x.length;
    const foot = (x: number, z: number, lift: (t: number) => number) => Array.from({ length: n }, (_, i): [number, number, number] => [x, z, lift(i / s.fps)]);
    s.leader.foot = [foot(-0.45, -0.12, () => 0), foot(-0.4, 0.1, (t) => (t > 2 && t < 2.5 ? 0.3 : 0))];
    expect(parseDanceScore(s)).toBe(s);
    expect(parseDanceScore({ ...s, leader: { ...s.leader, foot: [s.leader.foot[0], []] } })).toBeNull();
    let moved = 0, up = 0, rest = 0;
    run(s, (rigs, t) => {
      if (t < 0.5) return;
      const [l, r] = [0, 1].map((k) => rigs[0].foot[k].getWorldPosition(new THREE.Vector3()));
      moved = Math.max(moved, Math.hypot(l.x + 0.45, l.z + 0.12), Math.hypot(r.x + 0.4, r.z - 0.1));
      if (t > 2.1 && t < 2.4) up = Math.max(up, r.y); else if (t > 3) rest = Math.max(rest, r.y);
    });
    expect(moved).toBeLessThan(0.02);
    expect(up - rest).toBeGreaterThan(0.2);
  });

  it('顔は動画で見ていた方を向く。測っていない譜面では相手を見る', () => {
    for (const [look, want] of [[45, 45], [-60, -60], [undefined, 0]] as const) {
      let last = 0;
      run(make({ look }), (rigs, t) => { if (t < 2.5) last = (rigs[1].head.rotation.y + rigs[1].spine.rotation.y) * 180 / Math.PI; });
      expect(Math.abs(last - want)).toBeLessThan(8);
    }
  });

  it('今のカウントは 1〜8。1 の前も逆に数え、分からない動画は出さない', () => {
    const s = { from: 1, count1: 2, period8: 4 };   // 1 拍 0.5 秒、譜面の頭から 1 秒が「1」
    expect([0, 0.5, 0.99, 1, 1.49, 1.5, 4.5, 5].map((t) => countAt(s, t))).toEqual([7, 8, 8, 1, 1, 2, 8, 1]);
    expect(countAt({ ...s, count1: null }, 3)).toBeNull();
  });

  it('カウントが分からない動画でも再生できる（拍の数字に頼らない）', () => {
    const clip = run(make({ count1: null }), () => {});
    expect(clip.frames).toHaveLength(181);
    expect(clip.duration).toBeCloseTo(6, 2);
  });
});

it('途中で 4 拍足した動画は、切り替わりから後ろを別の「1」で数える', () => {
  const s = { from: 0, count1: 1, period8: 2.4, parts: [{ to: 8.18, count1Sec: 1, period8Sec: 2.4 }, { to: null, count1Sec: 9.4, period8Sec: 2.4 }] };
  expect([1, 7, 8.1, 8.2, 9.4, 11.8].map((t) => countAt(s, t))).toEqual([1, 5, 8, 5, 1, 1]);
  expect(countAt({ ...s, parts: null }, 9.4)).toBe(5);
});

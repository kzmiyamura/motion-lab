import type { MotionClip, ArmSegment } from '../components/MocapFigure';

/**
 * 手描きの CBL（クロスボディリード）クリップ。動画データは一切使わない。
 *
 * 「復元がきれいに出たらこう見えるはず」という正解を先に作るためのもの。
 * MotionClip の形で合成するので、再生・スロー・シーク・IK・貫通回避は
 * ハイブリッド経路（CoupleFigure + keyPose）がそのまま面倒を見る。
 *
 * 振付（32拍ループ = ベーシック8拍 + CBL8拍 を、立ち位置を入れ替えて2回）:
 *   スロットは X 軸。リーダーは 1-2 で前後のブレイク、3 でスロットの外へ開き、
 *   5-6-7 でフォロワーがスロットを通過して 180° 向き直る。後半 16 拍は
 *   全体を 180° 回した同じ振付なので、ループの継ぎ目が飛ばない。
 */

const BPM = 170;
const SPB = 60 / BPM;          // 1拍の秒数
const LOOP_BEATS = 32;
const FPS = 30;

// 関節インデックス（MocapFigure の J と同じ並び・19関節）
const N_JOINTS = 19;
const LSHO = 1, RSHO = 2, LHIP = 7, RHIP = 8, LEAR = 13, REAR = 14;
const HIP_HALF = 0.10, SHO_HALF = 0.185, EAR_HALF = 0.08;
const SHO_DY = 0.40, EAR_DY = 0.62;

// 拍ごとのキーポーズ [x, z, yaw(度)]。前半16拍ぶんを書き、後半は180°回して再利用
// リーダー: 9 で前進ブレイク → 10-11 でスロット外へ開く → 13-15 で元フォロワー位置へ
// 【重要】CBL は席の交換ではない（ユーザー指摘 2026-08-14）。
//   「空男女空」→ CBL →「女男空空」。**男はその場に残り**、女が男を追い越して
//   反対側へ抜ける。以前は「空女男空」= 2人が席を交換していて誤りだった。
// そのため男の x は PIVOT_X のまま戻る。z の逃げ方（道の開け方）は変えない。
const PIVOT_X = -0.30;   // 男の立ち位置 = 後半を 180° 回すときの回転中心
const KEY_L: [number, number, number][] = [
  [-0.30, 0.00,  90], // 0  基本ホールド
  [-0.18, 0.00,  90], // 1  前進ブレイク（左足）
  [-0.28, 0.00,  90], // 2  戻す
  [-0.30, 0.00,  90], // 3
  [-0.30, 0.00,  90], // 4  休符
  [-0.42, 0.00,  90], // 5  後退ブレイク
  [-0.32, 0.00,  90], // 6
  [-0.30, 0.00,  90], // 7
  [-0.30, 0.00,  90], // 8  休符（CBL へ）
  [-0.18, 0.02,  95], // 9  前進ブレイク = CBL の合図
  [-0.28, 0.12, 120], // 10 スロットの外へ開き始める
  [-0.23, 0.45, 180], // 11 スロット脇・通り道を向く（肩幅ぶんしっかり空ける）
  [-0.23, 0.45, 180], // 12 休符
  [-0.20, 0.46, 215], // 13 フォロワーを通しながら回り込む
  [-0.22, 0.28, 245], // 14 その場へ戻りながら回る（女の席へは行かない）
  [-0.27, 0.06, 265], // 15
  [-0.30, 0.00, 270], // 16 = 後半の頭（PIVOT_X まわりに180°回した 0 拍目と一致）
];
// フォロワー: 9 で後退ブレイク → 11 でスロットへ前進 → 13-15 で通過し 180° ターン
const KEY_F: [number, number, number][] = [
  [ 0.35, 0.00,  -90],
  [ 0.47, 0.00,  -90], // 1  後退ブレイク（リーダーと鏡）
  [ 0.37, 0.00,  -90],
  [ 0.35, 0.00,  -90],
  [ 0.35, 0.00,  -90],
  [ 0.23, 0.00,  -90], // 5  前進ブレイク
  [ 0.33, 0.00,  -90],
  [ 0.35, 0.00,  -90],
  [ 0.35, 0.00,  -90],
  [ 0.47, 0.00,  -90], // 9  後退ブレイク
  [ 0.38, 0.00,  -90], // 10
  [ 0.25, 0.00,  -90], // 11 スロットへ前進
  [ 0.25, 0.00,  -90], // 12 休符
  // 旋回は **+ 方向**（ユーザー指摘: 回る向きが逆だった）。
  // 終端 +90 は -270 と同じ向きなので、着地の向きは変えずに回り方だけ反転する
  // 男を追い越して**反対側まで**抜ける（-0.95）。男は -0.30 に残るので
  //   「空男女空」→「女男空空」になる
  [-0.20, 0.00,  -85], // 13 スロットを通過
  [-0.55, 0.00,  -40], // 14 通過しながら向き直り始める
  [-0.85, 0.00,   50], // 15 180° ターン
  [-0.95, 0.00,   90], // 16 = 後半の頭（PIVOT_X まわりに回すと 0 拍目 +0.35 に戻る）
];
// 腰の高さ。通過中は膝を使って少し沈む
const KEY_HIPY = [0.96, 0.96, 0.96, 0.96, 0.96, 0.96, 0.96, 0.96,
  0.96, 0.96, 0.95, 0.94, 0.94, 0.93, 0.94, 0.95, 0.96];

const D2R = Math.PI / 180;
const smoothstep = (u: number) => u * u * (3 - 2 * u);

/**
 * 周期テーブルの単調エルミート中割り（Fritsch–Carlson）。
 * 節点で速度が 0 に落ちないので流れは止まらないが、**行き過ぎない** —
 * Catmull-Rom だとブレイクの底が拍の後ろへずれて音から遅れて見える。
 * 折り返しの節点だけ接線 0（＝そこが極値）なので、2・6 の底はぴったり拍の上に来る。
 */
function monotoneCyclic(vals: number[], x: number): number {
  const n = vals.length;
  const t = ((x % n) + n) % n;
  const i = Math.floor(t), u = t - i;
  const p1 = vals[i], p2 = vals[(i + 1) % n];
  const d = (k: number) => vals[(k + 1) % n] - vals[k % n];   // 区間 k の傾き
  const tangent = (k: number) => {
    const a = d((k - 1 + n) % n), b = d(k % n);
    return a * b <= 0 ? 0 : (a + b) / 2;   // 折り返しなら 0 = そこが極値
  };
  const m1 = tangent(i), m2 = tangent((i + 1) % n);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * m1
    + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * m2;
}

// ── 足運び ───────────────────────────────────────────────
// サルサの足は「カウントに合わせて1歩ずつ踏む。それ以外は床に着いたまま」。
// キーは [着地拍, 前後位置(体ローカルz, +が前), 移動拍数?]。既定は拍の 0.35 拍前から
// 動き出して拍ちょうどに着地（AND で動き出す歩は 0.5 を指定）。移動中だけ足首が浮く。
// taps は「同じ場所で踏み直す」拍 — 位置は変えず、小さく浮かせて荷重の入れ替えを見せる
// 4番目の 'charge' は「ため」— 前半はほとんど動かず溜め、AND で放って拍に着地する
type FootKey = [number, number, number?, 'charge'?];
// heelDown は「踵が床に着く拍」。サルサは 1235 67 をボールで踊り、4・8 だけ踵が下りる
type FootSpec = { keys: FootKey[]; taps: number[]; flow?: boolean; heelDown?: number[] };
export const CHARGE_POW = 2.4;         // 「ため」の強さ。大きいほど後半に動きが寄る
const HEEL_FALL = 1;            // 踵が下りきるまでの拍数（＝ため）
const HEEL_RISE = 0.5;          // 踵が抜けるまでの拍数（＝AND で蹴る）
const STEP_DUR = 0.35;          // 1歩にかける既定の拍数
const TAP_DUR = 0.25;           // 踏み直しの浮き時間
export const ANKLE_Y = 0.115;          // ボールで立っているときの足首高さ（踵が浮いている）
export const HEEL_DROP = 0.035;        // 踵が下りたときに足首が沈む量 → ベタ足で 0.08
export const STEP_LIFT = 0.07;         // 移動中に浮く高さ
const TAP_LIFT = 0.075;         // 踏み直しの浮き（その場で踏むのが見えるよう歩幅移動より高く）
const FOOT_LATERAL = 0.09;      // 足のスタンス幅（体ローカルx）
const FULL_STEP = 0.15;         // この距離を「一歩ぶん」として浮きの高さを按分する
const FLOW_LIFT_MIN = 0.60;     // 短い歩でも STEP_LIFT のこれだけは浮く（On2 の 3・7 用）

/**
 * 足の移動区間。flow スペックでは区間が隙間なく連なるので、
 * つなぎ目の速度を前後の平均に合わせて **着地しても止まらない** ようにする。
 */
type FootSeg = {
  b0: number; b1: number; z0: number; z1: number; m0: number; m1: number; charge: boolean;
};

function buildSegs(spec: FootSpec): FootSeg[] {
  const ks = spec.keys;
  const n = ks.length;
  const raw = ks.map((k, i) => {
    const dur = k[2] ?? STEP_DUR;
    const z0 = ks[(i - 1 + n) % n][1];
    return { b0: k[0] - dur, b1: k[0], z0, z1: k[1], v: (k[1] - z0) / dur };
  });
  // 直前のキーの着地拍と自分の踏み出し拍が一致していれば「止まらずに続く」区間
  const cont = raw.map((s, i) => {
    const prevEnd = ks[(i - 1 + n) % n][0];
    return Math.abs(((s.b0 - prevEnd) % 8 + 8) % 8) < 1e-6;
  });
  return raw.map((s, i) => ({
    b0: s.b0, b1: s.b1, z0: s.z0, z1: s.z1,
    m0: cont[i] ? (raw[(i - 1 + n) % n].v + s.v) / 2 : 0,
    m1: cont[(i + 1) % n] ? (s.v + raw[(i + 1) % n].v) / 2 : 0,
    charge: ks[i][3] === 'charge',
  }));
}

const segCache = new WeakMap<FootSpec, FootSeg[]>();
const segsOf = (spec: FootSpec) => {
  let s = segCache.get(spec);
  if (!s) { s = buildSegs(spec); segCache.set(spec, s); }
  return s;
};

/**
 * 踵の下り具合（0 = ボール立ち、1 = 踵接地）。
 * 拍の 1 拍前から下り始めて拍でベタ足、その後 AND までに抜けてボールへ戻る。
 * この 1 拍が「ため」の中身で、静止しているように見えないのはこの上下があるから。
 */
function heelAt(spec: FootSpec, beat8: number): number {
  let h = 0;
  for (const hb of spec.heelDown ?? []) {
    for (const off of [0, 8, -8]) {
      const b = beat8 + off;
      if (b > hb - HEEL_FALL && b <= hb) h = Math.max(h, smoothstep((b - (hb - HEEL_FALL)) / HEEL_FALL));
      if (b > hb && b < hb + HEEL_RISE) h = Math.max(h, 1 - smoothstep((b - hb) / HEEL_RISE));
    }
  }
  return h;
}

/** 8拍周期の足前後位置と浮き */
function footAt(spec: FootSpec, beat8: number): { z: number; lift: number } {
  if (!spec.flow) {
    let z = spec.keys[spec.keys.length - 1][1];   // 周回前の最後の位置から始まる
    let lift = 0;
    for (const [kb, kz, kd] of spec.keys) {
      const dur = kd ?? STEP_DUR;
      if (beat8 >= kb) { z = kz; continue; }
      if (beat8 >= kb - dur) {
        const u = smoothstep((beat8 - (kb - dur)) / dur);
        lift = Math.sin(u * Math.PI) * STEP_LIFT;
        z = z + (kz - z) * u;
      }
      break;
    }
    for (const tb of spec.taps) {
      if (beat8 >= tb - TAP_DUR && beat8 <= tb) {
        lift = Math.max(lift, Math.sin(((beat8 - (tb - TAP_DUR)) / TAP_DUR) * Math.PI) * TAP_LIFT);
      }
    }
    return { z, lift };
  }
  // 速度連続（エルミート）。キー拍は「通過点」であって止まる場所ではない
  for (const s of segsOf(spec)) {
    for (const off of [0, 8, -8]) {           // 拍0をまたぐ区間も拾う
      const b = beat8 + off;
      if (b < s.b0 || b > s.b1) continue;
      const dur = s.b1 - s.b0;
      const u = (b - s.b0) / dur, u2 = u * u, u3 = u2 * u;
      // 進み具合。charge 区間は前半を溜めて後半（AND）で放つ
      const f = s.charge
        ? Math.pow((2 * u3 - 3 * u2 + 1) * 0 + (-2 * u3 + 3 * u2) * 1, CHARGE_POW)
        : null;
      const z = f === null
        ? (2 * u3 - 3 * u2 + 1) * s.z0 + (u3 - 2 * u2 + u) * dur * s.m0
          + (-2 * u3 + 3 * u2) * s.z1 + (u3 - u2) * dur * s.m1
        : s.z0 + (s.z1 - s.z0) * f;
      // 距離按分だけだと 3・7（靴1/4ぶんの踏み直し）がほとんど浮かず「その場で踏んでいる
      // のが分かりにくい」。短い歩にも下限を与える（ユーザー指摘 2026-08-15）
      const scale = Math.max(FLOW_LIFT_MIN, Math.min(1, Math.abs(s.z1 - s.z0) / FULL_STEP));
      // 浮きは実際の進み具合に従う → 溜めの間は足が床の近くに残る
      return { z, lift: Math.sin((f ?? u) * Math.PI) * STEP_LIFT * scale };
    }
  }
  // どの区間にも入らない＝荷重して床に着いたまま。直近に着地したキーの位置
  let z = spec.keys[spec.keys.length - 1][1];
  for (const [kb, kz] of spec.keys) if (beat8 >= kb) z = kz;
  return { z, lift: 0 };
}

export type Timing = 'on1' | 'on2';
const BREAK = 0.28;             // ブレイクの歩幅
const QUARTER = 0.06;           // 靴の 1/4。3・7 はこのぶんだけずらして踏む

/**
 * ベーシックの足運び（8拍・リーダー基準、z+ = 前）。フォロワーは足を入れ替えて
 * 前後を反転する — 動く足が常に「リーダー左⇔フォロワー右」の対なので踏み合わない。
 *
 * On1（3・4・7・8 でニュートラルに戻る）:
 *   1 左足前ブレイク → 3 戻す。5 右足後ろブレイク → 7 戻す
 *
 * On2（Eddie Torres 系。**両足が揃う瞬間は一度もない** — ユーザー確認済み）:
 *   大きく位置が変わる歩は 1・2・5・6。3 は 1 の**靴1/4だけ前**、7 は 5 の**靴1/4だけ後ろ**
 *   — その場の踏み直しではなく、わずかに進み続けることで流れを切らない。
 *   8AND から左足が動き出して 1 で右足の少し後ろへ、2 は 1 の足の後ろ（ブレイク）、
 *   4AND から右足が動き出して 5 で前へ、6 はさらに前（ブレイク）。
 *
 *   **On2 の肝は「足が止まらない」こと**（ユーザー談）。On1 のように拍の直前だけ
 *   素早く動いて残りを静止で埋めるとぶつ切りに見える。そこで遊脚の移動区間を
 *   拍間いっぱいに広げ、区間どうしを隙間なく連ねて速度を繋いだ（flow: true）。
 *   床で止まっているのは常に荷重した1本だけで、もう1本は必ず動いている。
 */
function basicFootKeys(role: 'leader' | 'follower', timing: Timing): [FootSpec, FootSpec] {
  let L: FootSpec, R: FootSpec;
  if (timing === 'on1') {
    // On1 も踊るのはボールの上。4・8 のニュートラルで両足とも踵が下りる
    L = { keys: [[0, 0], [1, BREAK], [3, 0]], taps: [6], heelDown: [4, 8] };
    R = { keys: [[0, 0], [5, -BREAK], [7, 0]], taps: [2], heelDown: [4, 8] };
  } else {
    // 数値は「1 で左足は右足(+0.05)の少し後ろ = -0.05」「2 は 1 の 0.3 後ろ」
    // 「6 は 5(+0.05) の 0.3 前」を全体が中心 0 で振動するよう配置したもの。
    // 3 は 1 の QUARTER 前、7 は 5 の QUARTER 後ろ。
    // 荷重した足は床で止まり、遊脚は**空いている窓をまるごと使って**移動する。
    // 荷重: 1・3・4=左 / 2・5・7・8=右 → 遊脚の窓は
    //   左 7→1(2拍) / 2→3(1拍) / 5→6(1拍)、右 1→2(1拍) / 3→5(2拍) / 6→7(1拍)
    // 窓が拍を隙間なく敷き詰めるので、どの瞬間も必ずどちらかの足が動いている
    // 1・5 へ向かう歩は 7・3 の直後から窓を取るが 'charge'（ため）— 前半は溜めて
    // ほとんど動かず、8AND・4AND で放って拍ちょうどに着地する。
    // 溜めの間は足首も床の近くに残るので、AND の踏み出しがはっきり見える
    // 踵が下りるのは荷重している足だけ。4 は左（3 で荷重）、8 は右（7 で荷重）
    L = {
      keys: [[1, -0.05, 2, 'charge'], [3, -0.05 + QUARTER, 1], [6, 0.35, 1]],
      taps: [], flow: true, heelDown: [4],
    };
    R = {
      keys: [[2, -0.35, 1], [5, 0.05, 2, 'charge'], [7, 0.05 - QUARTER, 1]],
      taps: [], flow: true, heelDown: [8],
    };
  }
  if (role === 'leader') return [L, R];
  const flip = (s: FootSpec): FootSpec =>
    ({
      keys: s.keys.map(([b, z, d, e]) => [b, -z, d, e] as FootKey),
      taps: [...s.taps], flow: s.flow, heelDown: s.heelDown ? [...s.heelDown] : undefined,
    });
  return [flip(R), flip(L)];   // [左足, 右足]
}

/** 拍位置のポーズ。整数拍のキーを smoothstep で中割りし、後半16拍は 180° 回す */
function poseAt(keys: [number, number, number][], beat: number): [number, number, number] {
  const b = ((beat % LOOP_BEATS) + LOOP_BEATS) % LOOP_BEATS;
  const flip = b >= 16;
  const bb = flip ? b - 16 : b;
  const i = Math.min(15, Math.floor(bb));
  const s = smoothstep(bb - i);
  const a = keys[i], c = keys[i + 1];
  let x = a[0] + (c[0] - a[0]) * s;
  let z = a[1] + (c[1] - a[1]) * s;
  let yaw = (a[2] + (c[2] - a[2]) * s) * D2R;
  // 後半は 180° 回した同じ振付。回転中心は原点ではなく **男の立ち位置**（PIVOT_X）。
  // 原点まわりに回すと男まで反対側へ飛んでしまい、席の交換になってしまう
  if (flip) { x = 2 * PIVOT_X - x; z = -z; yaw += Math.PI; }
  return [x, z, yaw];
}

function hipYAt(beat: number) {
  const b = ((beat % LOOP_BEATS) + LOOP_BEATS) % LOOP_BEATS;
  const bb = b >= 16 ? b - 16 : b;
  const i = Math.min(15, Math.floor(bb));
  const s = smoothstep(bb - i);
  return KEY_HIPY[i] + (KEY_HIPY[i + 1] - KEY_HIPY[i]) * s;
}

const wrapPi = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/**
 * 1人ぶんの関節を置く。buildGuide が読むのは腰（位置と向き）・肩（ねじれ）・
 * 耳（頭の向き）だけなので、それ以外は v=0 のまま — 腕と脚はキーポーズ側が描く。
 */
const LANK = 11, RANK = 12, LTOE = 17, RTOE = 18;

function placeJoints(
  x: number, z: number, yaw: number, hipY: number,
  lookX: number, lookZ: number,
  // [左, 右] 体ローカル。heel は踵の下り具合（0 = ボール立ち、1 = 踵接地）
  feet?: [{ z: number; lift: number; heel?: number }, { z: number; lift: number; heel?: number }],
  feetAnchor?: [number, number],  // 足の基準点（省略時は腰）。着地した足は体が揺れても
                                  // ワールドで動かない — 基準を腰にすると足が床を滑る
): { r: number[]; j: number[]; v: number[] } {
  const j = new Array<number>(N_JOINTS * 3).fill(0);
  const v = new Array<number>(N_JOINTS).fill(0);
  // 「右-左」= (-cosθ·w, sinθ·w) と置くと buildGuide の式でちょうど yaw=θ が出る
  const put = (li: number, ri: number, half: number, y: number, th: number) => {
    j[li * 3] = x + Math.cos(th) * half; j[li * 3 + 1] = y; j[li * 3 + 2] = z - Math.sin(th) * half;
    j[ri * 3] = x - Math.cos(th) * half; j[ri * 3 + 1] = y; j[ri * 3 + 2] = z + Math.sin(th) * half;
    v[li] = 1; v[ri] = 1;
  };
  put(LHIP, RHIP, HIP_HALF, hipY, yaw);
  put(LSHO, RSHO, SHO_HALF, hipY + SHO_DY, yaw);   // 肩は腰と同じ向き = ねじれ 0
  // 頭は相手を見る（スポッティングの代わり）。体からの相対 ±60° に収める
  const want = Math.atan2(lookX - x, lookZ - z);
  const rel = Math.max(-1.05, Math.min(1.05, wrapPi(want - yaw)));
  put(LEAR, REAR, EAR_HALF, hipY + EAR_DY, yaw + rel);
  // 足首（体ローカル → ワールド）。授けたときだけ v を立て、リグはこれをそのまま踏む
  if (feet) {
    const [ax, az] = feetAnchor ?? [x, z];
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const putFoot = (idx: number, lx: number, f: { z: number; lift: number; heel?: number }) => {
      j[idx * 3] = ax + lx * cy + f.z * sy;
      // 踵が下りると足首は沈む。接地点（ボール）は動かさないので踏んだ場所は変わらない
      j[idx * 3 + 1] = ANKLE_Y - HEEL_DROP * (f.heel ?? 0) + f.lift;
      j[idx * 3 + 2] = az - lx * sy + f.z * cy;
      v[idx] = 1;
    };
    putFoot(LANK, FOOT_LATERAL, feet[0]);
    putFoot(RANK, -FOOT_LATERAL, feet[1]);
  }
  return { r: [], j, v };
}

/**
 * placeJoints のワールド足版。CBL は体が回りながら進むので、足は体ローカルではなく
 * 「踏んだワールド座標」で持つ（回っても進んでも床を滑らない）。
 */
export type WorldFoot = { x: number; z: number; lift: number; heel: number; toe?: number };
export function placeJointsWorld(
  x: number, z: number, yaw: number, hipY: number,
  lookX: number, lookZ: number,
  feet: [WorldFoot, WorldFoot],
): { r: number[]; j: number[]; v: number[] } {
  const out = placeJoints(x, z, yaw, hipY, lookX, lookZ);
  const put = (idx: number, toeIdx: number, f: WorldFoot) => {
    out.j[idx * 3] = f.x;
    out.j[idx * 3 + 1] = ANKLE_Y - HEEL_DROP * f.heel + f.lift;
    out.j[idx * 3 + 2] = f.z;
    out.v[idx] = 1;
    // つま先。書くと CoupleFigure が footYaw として拾い、足の向きが体と別に決まる。
    // toe を渡さない（= On1）ときは書かないので、これまでの見た目は変わらない
    if (f.toe !== undefined) {
      out.j[toeIdx * 3] = f.x + Math.sin(f.toe) * CBL_TOE_LEN;
      out.j[toeIdx * 3 + 1] = out.j[idx * 3 + 1] * 0.6;
      out.j[toeIdx * 3 + 2] = f.z + Math.cos(f.toe) * CBL_TOE_LEN;
      out.v[toeIdx] = 1;
    }
  };
  put(LANK, LTOE, feet[0]);
  put(RANK, RTOE, feet[1]);
  return out;
}

// ── CBL の足 ─────────────────────────────────────────────
// 体（腰の位置と向き）は既存のキーポーズのまま **一切触らない**。
// 各カウントで荷重する足をその瞬間の腰の真下（スタンス幅ぶん横）に置き、
// 着地したらワールドで固定する。ボール立ち・4/8 の踵・ため・遊脚が拍間を
// 埋める仕組みは、合格済みのベーシック On2 からそのまま引き継ぐ。
//
// clipBeat 1 = カウント1（KEY_L[1] が 1 拍目のブレイク）。8拍ごとに繰り返す。
// fwd は腰の真下からさらに踏み込む量（体ローカル・前が +）。
// 1 と 6 は「もう少し大きく踏み込んで」というユーザー指摘ぶん深く入る
const CBL_FOOT_SPEC = [
  { count: 1, foot: 'L' as const, dur: 2, charge: true, fwd: 0.14 },  // 8AND から放って着地
  { count: 2, foot: 'R' as const, dur: 1, fwd: 0 },
  { count: 3, foot: 'L' as const, dur: 1, fwd: 0 },
  { count: 5, foot: 'R' as const, dur: 2, charge: true, fwd: 0 },     // 4AND から放って着地
  { count: 6, foot: 'L' as const, dur: 1, fwd: 0.12 },
  { count: 7, foot: 'R' as const, dur: 1, fwd: 0 },
];
// On2 の踏み出し量は **合格したベーシック On2 の着地位置そのまま**（ユーザー指摘）。
// 腰からの相対として、ベーシックの体ローカル z をそのまま使う:
//   2 = 後退ブレイク（右足を -0.35）、6 = 前進ブレイク（左足を +0.35）。
// 【注意】SWAY（重心の揺れ）を差し引いてはいけない。ベーシックでは腰も一緒に
// 揺れるので足の振れ幅は 2→6 で 0.70 になる。差し引くと半分になり、
// 「歩幅が狭すぎる」とユーザーに指摘された（2026-08-15）
// On2 は体のキーポーズを **5拍** 後ろへずらす。1拍ずらしでは腰が「2で前・6で後ろ」
// （On1 のブレイク）のまま足だけ On2 になり、腰と足が逆に動いて歩幅が半分に潰れた。
// 5拍ずらすと腰も「2で後退・6で前進」になってベーシック On2 と一致し、
// CBL の送り出し（前進ブレイク＝合図）がカウント **6** に来る
// —「On1 の1が On2 では6」というユーザーの説明どおり
const CBL_ON2_SHIFT = 5;
const CBL_ON2_FWD: Record<number, number> = {
  1: -0.05, 2: -0.35, 3: 0.01, 5: 0.05, 6: 0.35, 7: -0.01,
};
// カウント7（その場の踏み直し）は、ほとんど動かないので既定の按分では足が上がらず
// 「踏んでいる感じがしない」。7 だけ最低限の浮きを与え、つま先を外へ開く
// （ユーザー指摘 2026-08-15: もう少し足を上げて、角度も付ける）
const CBL_ON2_LIFT_MIN: Record<number, number> = { 7: 0.75 };
const CBL_ON2_TOE_OUT: Record<number, number> = { 7: 32 };   // つま先の外開き（度）
const CBL_TOE_OUT_BASE = 8;    // 常時の自然な外開き
const CBL_TOE_LEN = 0.16;      // 足首からつま先までの距離
const CBL_FOOT_SPEC_ON2 = CBL_FOOT_SPEC.map((s) => ({
  ...s,
  fwd: CBL_ON2_FWD[s.count],
  liftMin: CBL_ON2_LIFT_MIN[s.count] ?? 0,
  toeOut: CBL_ON2_TOE_OUT[s.count] ?? CBL_TOE_OUT_BASE,
}));
// CBL のスタンス幅。ベーシックの 0.09 では狭いというユーザー指摘で広げた
const CBL_LATERAL = 0.13;
// 踵が下りるカウント（荷重している足だけ）。4 = 左、8 = 右
const CBL_HEEL: Record<'L' | 'R', number> = { L: 4, R: 8 };

type CblLand = {
  beat: number; foot: 'L' | 'R'; x: number; z: number; dur: number; charge: boolean;
  // liftMin: 移動距離が短くても最低これだけは浮く（0〜1、STEP_LIFT に対する割合）
  // toe: つま先の向き（ワールド・ラジアン）。undefined なら書かない（＝体の向きに従う）
  liftMin: number; toe?: number;
};

/**
 * 体のキーポーズから、各カウントの「踏む場所」をワールドで出す。
 * On2 では体のキーポーズを CBL_ON2_SHIFT 拍だけ後ろへ動かす
 */
function cblLandings(
  keys: [number, number, number][], timing: Timing = 'on1', mirror = false,
): CblLand[] {
  const out: CblLand[] = [];
  const shift = timing === 'on2' ? CBL_ON2_SHIFT : 0;
  const base = timing === 'on2' ? CBL_FOOT_SPEC_ON2 : CBL_FOOT_SPEC;
  // 女はリーダーの鏡。ベーシックと同じ作り方で、**足の左右を入れ替え、前後を反転**する
  // （男が前へ踏むカウントで女は後ろへ踏む）。横幅は足の名前に従うのでここでは触らない
  // 女の **3 だけ** 鏡にしない（ユーザー指示 2026-08-16
  // 「1・2・3 共々前に出す」「3 の足は 2 のもう少し前に置く」）。
  // 3 = 直前に踏んだ 2 の QUARTER 前 → 女: 1 = +0.05, 2 = +0.35, **3 = +0.41**。
  // 鏡のまま（-0.01）や 1 基準（+0.11）だと 2 より後ろになり、歩が後ろへ戻る。
  // **他のカウントは触らない** — 7 は鏡のまま（+0.01）
  // **送り出される 3 だけ**（ユーザー指摘 2026-08-16:
  // 「CBL に入る前の 3 まで前に出てしまってる。送り出されるときの 3 とは別」）。
  // On2 は体を 5 拍ずらすので、女が通り抜けるのは拍 1〜4 と 17〜20（腰の移動で実測:
  // 1拍あたり 30〜45cm。他の拍は 0〜13cm）。つまり送り出される 3 は **拍 3 と 19**
  // ＝ **偶数 bar**。CBL に入る前の 3（拍 11・27 = 奇数 bar）は鏡のまま（-0.01）
  const mirrorFwd = (s: { count: number; fwd: number }, bar: number) =>
    (timing === 'on2' && s.count === 3 && bar % 2 === 0 ? -CBL_ON2_FWD[2] + QUARTER : -s.fwd);
  const spec = mirror
    ? base.map((s) => ({ ...s, foot: s.foot === 'L' ? ('R' as const) : ('L' as const) }))
    : base;
  // On2 の基準は「腰の真下」ではなく **腰の揺れの中心**。
  // ベーシックでは重心自身が ±0.175 揺れ、足はそのぶんも含めて ±0.35 に着く。
  // 揺れている腰を基準にすると同じ数字でも歩幅が縮む（＝二重に相殺される）。
  //
  // 揺れの中心の取り方が男女で違う:
  //  - 男（合格済み）: **小節ごとの固定平均**。この見た目でユーザー合格なので触らない
  //    （中心平均に変えると足が最大 19.4cm 動いてしまう）
  //  - 女: **その歩の拍を中心にした 8 拍（揺れ1周期）の平均**。小節の固定平均だと、
  //    小節の中で移動する人 — CBL で男を追い越す女 — の足が体から置き去りになる。
  //    実測: 足の中点が体の 15.8cm 前（男は 4.9cm）→ 中心平均で 5.9cm に収まる
  const swayCenter = (beat: number, bar: number): [number, number] => {
    let sx = 0, sz = 0;
    for (let i = 0; i < 8; i++) {
      const b = mirror ? beat - shift - 3.5 + i : bar * 8 + i - shift;
      const [px, pz] = poseAt(keys, b);
      sx += px / 8; sz += pz / 8;
    }
    return [sx, sz];
  };
  for (let bar = 0; bar < LOOP_BEATS / 8; bar++) {
    for (const s of spec) {
      const beat = s.count + bar * 8;
      const [hx, hz, yaw] = poseAt(keys, beat - shift);
      const lat = s.foot === 'L' ? CBL_LATERAL : -CBL_LATERAL;
      const [bx, bz] = timing === 'on2' ? swayCenter(beat, bar) : [hx, hz];
      const fwd = mirror ? mirrorFwd(s, bar) : s.fwd;
      // つま先は体の向きから外へ開く（左足は左へ、右足は右へ）
      const out2 = timing === 'on2' ? (s as typeof s & { liftMin: number; toeOut: number }) : null;
      out.push({
        beat, foot: s.foot,
        // 基準点（スタンス幅ぶん横）＋ 踏み出しぶん前
        x: bx + lat * Math.cos(yaw) + fwd * Math.sin(yaw),
        z: bz - lat * Math.sin(yaw) + fwd * Math.cos(yaw),
        dur: s.dur, charge: !!s.charge,
        liftMin: out2?.liftMin ?? 0,
        toe: out2 ? yaw + (s.foot === 'L' ? -1 : 1) * out2.toeOut * D2R : undefined,
      });
    }
  }
  return out.sort((a, b) => a.beat - b.beat);
}

// 脚の長さ（CoupleFigure と同じ）。足首が腰からこれ以上離れると膝が伸び切り、
// IK が解けずに関節が裏返る。補正はこの内側でしか動かさない
const LEG_MAX = 0.46 + 0.44;
const LEG_SAFE = LEG_MAX * 0.92;      // 伸び切る手前で止める
const SUPPORT_MARGIN = 0.03;          // 支える足は腰より最低これだけ後ろ
const FOOT_CLEAR = 0.12;              // 相手の足との最小距離（踏まない）
const FOOT_SELF_MIN = 0.08;           // 自分の両足が重ならない最小距離

/**
 * **支えの拘束**（ユーザー指示 2026-08-16「どんなときでも重心を支えられる形に」）。
 *
 * 着地の瞬間に「腰より後ろにある足」が1本も無いと、両足が重心より前に出て
 * 後ろ足体重の支えのない格好になる。そういう拍だけ、**いま置く足を後ろへ引いて**
 * 支えを作る。足りている拍は 1mm も動かさない。
 *
 * 引くのは体の前後方向だけで、次の制約の内側に収める:
 *  - 腰から足首まで `LEG_SAFE` 以内（膝が伸び切って裏返らない）
 *  - 相手の足から `FOOT_CLEAR` 以上（踏まない）
 *  - 自分のもう一方の足から `FOOT_SELF_MIN` 以上（足が重ならない）
 */
function clampToSupport(
  lands: CblLand[], keys: [number, number, number][], shift: number,
  hipY: (beat: number) => number, others: CblLand[],
): CblLand[] {
  const out = lands.map((l) => ({ ...l }));
  const bySeq = [...out].sort((a, b) => a.beat - b.beat);
  for (const f of bySeq) {
    const [hx, hz, yaw] = poseAt(keys, f.beat - shift);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);          // 体の前方（単位ベクトル）
    // この瞬間に床にある「もう一方の足」= 直前に踏んだ逆足
    const prev = bySeq
      .filter((o) => o.foot !== f.foot && o.beat <= f.beat)
      .sort((a, b) => b.beat - a.beat)[0]
      ?? bySeq.filter((o) => o.foot !== f.foot).sort((a, b) => b.beat - a.beat)[0];
    if (!prev) continue;
    const proj = (p: { x: number; z: number }) => (p.x - hx) * fx + (p.z - hz) * fz;
    const pSelf = proj(f), pPrev = proj(prev);
    if (Math.min(pSelf, pPrev) <= -SUPPORT_MARGIN) continue;   // すでに支えがある
    // いま置く足を、腰の SUPPORT_MARGIN 後ろまで引く
    let need = pSelf + SUPPORT_MARGIN;
    if (need <= 0) continue;
    // 制約: 脚が届く / 相手を踏まない / 自分の足と重ならない
    // 脚の伸びは**着地の瞬間だけでなく、その足が床にある間ずっと**見る。
    // 腰は踏んでいる間も進むので、着地時に届いていても途中で伸び切ることがある。
    // 既存の振付は 88〜90cm と限界近くまで使っているので、上限は
    // 「補正前のこの足の最大」を超えないこと（＝これ以上は伸ばさない）とする
    const nextSame = bySeq
      .filter((o) => o.foot === f.foot && o.beat > f.beat)
      .sort((a, b) => a.beat - b.beat)[0];
    const until = nextSame ? nextSame.beat - nextSame.dur : f.beat + 4;
    const legMax = (dx: number, dz: number) => {
      let m = 0;
      for (let b = f.beat; b <= until; b += 0.25) {
        const [px, pz] = poseAt(keys, b - shift);
        m = Math.max(m, Math.hypot(f.x - dx - px, f.z - dz - pz, hipY(b - shift) - ANKLE_Y));
      }
      return m;
    };
    const legCap = Math.min(LEG_MAX * 0.98, Math.max(legMax(0, 0), LEG_SAFE));
    const ok = (d: number) => {
      const x = f.x - fx * d, z = f.z - fz * d;
      if (legMax(fx * d, fz * d) > legCap) return false;
      // 足が床にある間ずっと、**動いている足も含めて**重ならない。
      // 着地点どうしの比較だけでは、遊脚が通り過ぎる瞬間の接触を見落とす
      const other = f.foot === 'L' ? 'R' : 'L';
      // 運んでいる間（前の着地点 → 新しい着地点）も見る。
      // 着いてからだけ見ると、遊脚が相手の足の上を通る瞬間を見落とす
      const from = bySeq
        .filter((o) => o.foot === f.foot && o.beat < f.beat)
        .sort((a, b) => b.beat - a.beat)[0] ?? f;
      for (let u = 0; u <= 1; u += 0.25) {
        const sx = from.x + (x - from.x) * u, sz = from.z + (z - from.z) * u;
        const b = f.beat - f.dur * (1 - u);
        const o = cblFootAt(bySeq, other, b);
        if (Math.hypot(sx - o.x, sz - o.z) < FOOT_SELF_MIN) return false;
        for (const of_ of ['L', 'R'] as const) {
          const p = cblFootAt(others, of_, b);
          if (Math.hypot(sx - p.x, sz - p.z) < FOOT_CLEAR) return false;
        }
      }
      for (let b = f.beat; b <= until; b += 0.25) {
        const o = cblFootAt(bySeq, other, b);
        if (Math.hypot(x - o.x, z - o.z) < FOOT_SELF_MIN) return false;
        for (const of_ of ['L', 'R'] as const) {
          const p = cblFootAt(others, of_, b);
          if (Math.hypot(x - p.x, z - p.z) < FOOT_CLEAR) return false;
        }
      }
      return true;
    };
    while (need > 0.005 && !ok(need)) need -= 0.01;           // 通る量まで譲る
    if (need <= 0.005) continue;
    f.x -= fx * need; f.z -= fz * need;
  }
  return out;
}

/** ワールドでの足首。着地したらその場に固定、移動中だけ前の着地点から運ぶ */
function cblFootAt(lands: CblLand[], foot: 'L' | 'R', beat: number) {
  const mine = lands.filter((f) => f.foot === foot);
  const n = mine.length;
  for (let i = 0; i < n; i++) {
    const f = mine[i], prev = mine[(i - 1 + n) % n];
    for (const off of [0, LOOP_BEATS, -LOOP_BEATS]) {
      const b = beat + off;
      if (b < f.beat - f.dur || b > f.beat) continue;
      const s = smoothstep((b - (f.beat - f.dur)) / f.dur);
      const p = f.charge ? Math.pow(s, CHARGE_POW) : s;   // ため → AND で放つ
      const dist = Math.hypot(f.x - prev.x, f.z - prev.z);
      // 距離が短い歩でも liftMin ぶんは浮かせる（その場の踏み直しが「踏んで見える」）
      const amp = Math.max(f.liftMin, Math.min(1, dist / FULL_STEP));
      return {
        x: prev.x + (f.x - prev.x) * p,
        z: prev.z + (f.z - prev.z) * p,
        lift: Math.sin(p * Math.PI) * STEP_LIFT * amp,
        toe: f.toe === undefined || prev.toe === undefined
          ? undefined : prev.toe + wrapPi(f.toe - prev.toe) * p,
      };
    }
  }
  let cur = mine[n - 1];
  for (const f of mine) if (beat >= f.beat) cur = f;
  return { x: cur.x, z: cur.z, lift: 0, toe: cur.toe };
}

/**
 * 女の足首（ワールド）。クローズドで腰を男へ寄せた（dx,dz）ぶんは足も一緒に動かす —
 * 動かさないと腰だけが移動して脚が引き伸ばされる
 */
function fFoot(lands: CblLand[], foot: 'L' | 'R', beat: number, dx: number, dz: number): WorldFoot {
  const f = cblFootAt(lands, foot, beat);
  return { ...f, x: f.x + dx, z: f.z + dz, heel: cblHeelAt(foot, beat, true) };
}

/** 踵の下り具合。1235 67 はボール立ち、4・8 だけ荷重足の踵が下りる */
export function cblHeelAt(foot: 'L' | 'R', beat: number, mirror = false): number {
  // 女は荷重する足が男と逆（4 は右、8 は左）
  const c = CBL_HEEL[mirror ? (foot === 'L' ? 'R' : 'L') : foot];
  const phase = ((beat % 8) + 8) % 8;      // 0 = カウント8、1 = カウント1 …
  let h = 0;
  for (const off of [0, 8, -8]) {
    const b = phase + off;
    if (b > c - HEEL_FALL && b <= c) h = Math.max(h, smoothstep((b - (c - HEEL_FALL)) / HEEL_FALL));
    if (b > c && b < c + HEEL_RISE) h = Math.max(h, 1 - smoothstep((b - c) / HEEL_RISE));
  }
  return h;
}

/**
 * クローズドポジションの空き手。
 *   リーダー右手 → フォロワーの左肩甲骨（closed_back）
 *   フォロワー左手 → リーダーの右肩（closed_shoulder）
 * つないだ手（リーダー左 × フォロワー右）は片手ホールドのときと同じ。
 * どちらの手も**肩より下**に置く（手を挙げて見えると却下される。back_support の教訓）。
 */
/**
 * クローズドで踊るときの腰の間隔の半分（0.185 = 腰の間隔 0.37m）。片手のときは 0.35。
 * **見えている体の隙間で決まる値**（ユーザー指示 2026-08-16「10センチほど離していい」）:
 * 胴体カプセルの半径は 0.135 なので、0.37 - 0.135×2 = **0.10m の隙間**になる。
 * 腕（0.522m）はこの距離では女の背中に届かないので、CoupleFigure 側で
 * 肩を 8cm 前へ出して（CLOSED_SHO_FWD）補う。距離を詰めて解決してはいけない。
 *
 * 2026-08-17（ユーザー指示「男がすこし上体を斜めにすれば背中に手も届きやすい。
 * 男女間の距離も斜めの分が広くなる。男性が女性の足を踏まないように」）:
 * 腰の間隔を 0.37 → **0.4532m** へ広げた（半分なので 0.185 → 0.2266）。
 * ユーザーの俯瞰図（円＝胴体、線＝顔の向き）の実測とも一致する:
 * ベーシック 100px = 0.70m のとき、クローズドは 64px = **0.45m**。
 * 届かないぶんは CoupleFigure 側で男の上体を 40° 振って補う
 * （右肩が 0.18×sin40° = 11.6cm 前へ出る）。足は骨盤の子なので動かず、
 * 広げた 8.3cm がそのまま**足どうしの余裕**になる。
 */
const CLOSED_HALF_GAP = 0.2266;

/**
 * CBL でクローズドに組んでいる度合い（1 = 組んで詰まっている、0 = 通り抜けの間隔）。
 * 16拍で1周。0〜8拍は組み、9〜15拍の通り抜けでは離れる（腕の局面と同じ区切り）。
 * 境目は 1 拍かけて滑らかに渡す。
 */
function closedAmt(beat: number): number {
  const u = ((beat % 16) + 16) % 16;
  if (u <= 8) return 1;
  if (u < 9) return 1 - smoothstep(u - 8);
  if (u < 15) return 0;
  return smoothstep(u - 15);
}

const CLOSED_HANDS = {
  leader: { L: 'hold', R: 'closed_back' },
  follower: { L: 'closed_shoulder', R: 'hold' },
} as const;

/** ホールドは常時「リーダー左手 × フォロワー右手」の片手。CBL の pass で背中を支える */
function buildSegments(shift = 0, closed = false): ArmSegment[] {
  const hold = { leader: 'L', follower: 'R' } as const;
  const free = { L: 'free', R: 'free' } as const;
  const seg = (b0: number, b1: number, phase: string, leaderR: 'free' | 'back_support'): ArmSegment => ({
    // On2 は体のキーポーズを 1 拍ずらすので、腕の局面も同じだけ後ろへ動かす
    // （先頭は 0 のまま、末尾はループ長で止める → 隙間も食み出しも作らない）
    t0: (b0 === 0 ? 0 : b0 + shift) * SPB,
    t1: Math.min(b1 + shift, LOOP_BEATS) * SPB, phase, hold,
    // クローズドで踊るのは女が通り抜けない局面だけ。prep/pass/close は相手を送り出すので
    // 背中と肩の手をいったん離す（実際のCBLも同じで、クローズドのままでは通せない）
    ...(phase === 'closed'
      ? { leader: { ...CLOSED_HANDS.leader }, follower: { ...CLOSED_HANDS.follower } }
      : { leader: { L: 'hold', R: leaderR }, follower: { ...free, R: 'hold' } }),
    confidence: 'observed',
  });
  const half = (o: number) => [
    seg(o + 0, o + 9, closed ? 'closed' : 'hold', 'free'),
    seg(o + 9, o + 10, 'prep', 'free'),
    // 通り抜けで背中を支える動き（back_support）はユーザー却下 —
    // リーダーが途中で手を挙げるように見えるため。腕は終始
    // 「リーダー左手 × フォロワー右手」の片手ホールドだけにする
    seg(o + 10, o + 13, 'pass', 'free'),
    seg(o + 13, o + 16, 'close', 'free'),
  ];
  return [...half(0), ...half(16)];
}

/**
 * 手描きベーシック（8拍ループ・On1/On2）。動画は使わない。
 * 体の前後の揺れは足のブレイクに同期し、足は正しい側・正しい方向へ踏む。
 */
export function buildScriptedBasic(timing: Timing, closed = false): MotionClip {
  const duration = 8 * SPB;
  // 立ち位置。クローズドは組める距離まで詰める（腰の間隔 0.70m → 0.40m）。
  // これが無いと男の手が女の背中に届かず、腕が可動域で止まって前に残る
  const half = closed ? CLOSED_HALF_GAP : 0.35;
  // 体の重心の前後（リーダーの前方成分。フォロワーはワールドで同方向へ揺れる）。
  // On1: 1 で前・5 で後ろ。On2: 2 で後ろ・6 で前（ブレイクに同期）。
  // On2 は足が揃わないぶん重心も完全な中立に戻らない（先頭と末尾を同値にしてループを繋ぐ）
  // On2 は荷重した足の位置に重心が乗る（1・3=左足-0.05、2=右足-0.35、5・7=右足+0.05、6=左足+0.35）
  // On2 は荷重足の z の半分を重心に乗せる（1=左-0.05, 2=右-0.35, 3=左+0.01,
  // 5=右+0.05, 6=左+0.35, 7=右-0.01。4・8 は荷重が変わらないので直前と同値）
  const SWAY = timing === 'on1'
    ? [0, 0.12, 0.02, 0, 0, -0.12, -0.02, 0, 0]
    : [-0.005, -0.025, -0.175, 0.005, 0.005, 0.025, 0.175, -0.005, -0.005];
  const footL = basicFootKeys('leader', timing);
  const footF = basicFootKeys('follower', timing);
  // 足の状態に踵を足す。踵が下りると腰もその分だけ沈む＝ためが「上下の動き」になる
  const foot = (spec: FootSpec, b: number) => ({ ...footAt(spec, b), heel: heelAt(spec, b) });
  const heelSink = (fs: [FootSpec, FootSpec], b: number) =>
    HEEL_DROP * Math.max(heelAt(fs[0], b), heelAt(fs[1], b));
  const frames: MotionClip['frames'] = [];
  const n = Math.round(duration * FPS);
  for (let i = 0; i <= n; i++) {
    const t = i / FPS;
    const b = (t / SPB) % 8;
    const bi = Math.floor(b);
    // On1 は拍ごとに落ち着くので smoothstep。On2 は重心も止めない（速度連続の中割り）
    const sway = timing === 'on1'
      ? SWAY[bi] + (SWAY[bi + 1] - SWAY[bi]) * smoothstep(b - bi)
      : monotoneCyclic(SWAY.slice(0, 8), b);
    // リーダーは +X を向く。前方 = +X。フォロワーは鏡（後退ブレイク）なので同じ +sway
    const lx = -half + sway, fx = half + sway;
    frames.push({
      t,
      p: {
        '0': placeJoints(lx, 0, 90 * D2R, 0.96 - heelSink(footL, b), fx, 0,
          [foot(footL[0], b), foot(footL[1], b)], [-half, 0]),
        '1': placeJoints(fx, 0, -90 * D2R, 0.92 - heelSink(footF, b), lx, 0,
          [foot(footF[0], b), foot(footF[1], b)], [half, 0]),
      },
    });
  }
  return {
    version: 1,
    fps: FPS,
    duration,
    leaderPid: 0,
    joints: new Array(N_JOINTS).fill('') as string[],
    events: [],
    frames,
    beatGrid: { bpm: BPM, firstBeatSec: 0, beatIntervalSec: SPB, confidence: 1 },
    armTimeline: {
      version: 1, source: 'scripted',
      segments: [{
        t0: 0, t1: duration, phase: closed ? 'closed' : 'hold',
        hold: { leader: 'L', follower: 'R' },
        ...(closed
          ? { leader: { ...CLOSED_HANDS.leader }, follower: { ...CLOSED_HANDS.follower } }
          : { leader: { L: 'hold', R: 'free' }, follower: { L: 'free', R: 'hold' } }),
        confidence: 'observed',
      }],
    },
  };
}

/**
 * 手描き CBL クリップを合成する。動画は使わない。
 *
 * On2 は **On1 の拍の当たり方だけ**を変えたもの（ユーザー指示 2026-08-14）:
 *   体のキーポーズをまるごと 5 拍後ろへずらす → 前進ブレイクが 1 から **6** へ、
 *   後退ブレイクが 5 から **2** へ、CBL の合図（前進ブレイク）が 9 から **14
 *   （＝カウント6）** へ、女の通り抜けと旋回が 13-15 から 18-20 へ移る。
 *   足の順番・ため・踵・片手ホールドは On1 のまま。
 *   立ち位置と通す側（女が男を追い越す向き）も On1 と同一で、触っていない。
 */
export function buildScriptedCBL(timing: Timing = 'on1', closed = false): MotionClip {
  const duration = LOOP_BEATS * SPB;
  const frames: MotionClip['frames'] = [];
  const n = Math.round(duration * FPS);
  const shift = timing === 'on2' ? CBL_ON2_SHIFT : 0;
  // 足を振付として焼き込む（体は既存のキーポーズのまま）。
  // 女は **On2 だけ**。On1 の女はユーザー合格済みの見た目なので触らない
  const landsL = cblLandings(KEY_L, timing);
  // 女の足は On1・On2 とも焼き込む。On1 を手続き生成のままにすると、リグ側が
  // 拍ごとに足を出し続けるので **4・8 で休めない**（振付には 4・8 の歩が無い）
  // 女は「重心を支えられる形」に補正する（男は合格済みなので触らない）
  const landsF = clampToSupport(
    cblLandings(KEY_F, timing, true), KEY_F, shift, hipYAt, landsL,
  );
  for (let i = 0; i <= n; i++) {
    const t = i / FPS;
    const beat = t / SPB;
    const [lx, lz, lyaw] = poseAt(KEY_L, beat - shift);
    const [rawFx, rawFz, fyaw] = poseAt(KEY_F, beat - shift);
    // クローズドのときは組んでいる間だけ女を男へ寄せる。通り抜け（9〜15拍）は
    // 元の間隔に戻す — 詰めたままでは女が男を追い越せない
    const g = closed ? 1 - (1 - CLOSED_HALF_GAP / 0.35) * closedAmt(beat - shift) : 1;
    const fx = lx + (rawFx - lx) * g, fz = lz + (rawFz - lz) * g;
    const hy = hipYAt(beat - shift);
    const heelL = cblHeelAt('L', beat), heelR = cblHeelAt('R', beat);
    // 女の踵は男の鏡（4 = 右、8 = 左）。**腰も足首と同じだけ沈める**のが肝で、
    // 踵が下りて足首が HEEL_DROP 沈むのに腰を据え置くと、脚だけが伸び縮みして
    // 体が上下する = 「女がジャンプしている」に見える（男は最初から沈めてある）
    const fHeel = Math.max(cblHeelAt('L', beat, true), cblHeelAt('R', beat, true));
    frames.push({
      t,
      p: {
        '0': placeJointsWorld(lx, lz, lyaw, hy - HEEL_DROP * Math.max(heelL, heelR), fx, fz, [
          { ...cblFootAt(landsL, 'L', beat), heel: heelL },
          { ...cblFootAt(landsL, 'R', beat), heel: heelR },
        ]),
        '1': landsF
          ? placeJointsWorld(fx, fz, fyaw, hy - 0.04 - HEEL_DROP * fHeel, lx, lz, [
            fFoot(landsF, 'L', beat, fx - rawFx, fz - rawFz),
            fFoot(landsF, 'R', beat, fx - rawFx, fz - rawFz),
          ])
          : placeJoints(fx, fz, fyaw, hy - 0.04, lx, lz),
      },
    });
  }
  return {
    version: 1,
    fps: FPS,
    duration,
    leaderPid: 0,
    joints: new Array(N_JOINTS).fill('') as string[],
    events: [
      { t: (9 + shift) * SPB, type: 'CBL', by: 'pair' },
      { t: (25 + shift) * SPB, type: 'CBL', by: 'pair' },
    ],
    frames,
    beatGrid: { bpm: BPM, firstBeatSec: 0, beatIntervalSec: SPB, confidence: 1 },
    armTimeline: { version: 1, source: 'scripted', segments: buildSegments(shift, closed) },
  };
}

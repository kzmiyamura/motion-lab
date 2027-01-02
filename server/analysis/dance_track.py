#!/usr/bin/env python3
"""
動画の骨格（foot_extract.py、約 30fps）から、3D のキャラクターを動かすための「2 人の立ち位置・体の向き・つないだ手」を
時刻ごとに出す。レポートの技名ではなく、**写真に写っている動きそのもの**を 3D に渡すための測定。

座標（3D タブと同じ）: x = 画面の右が +、z = カメラに近い方が +、長さはメートル。
向き yaw: 0 = カメラを向く、+90° = 画面の右を向く、±180° = 背中、-90° = 画面の左を向く。
一周を超えて積み上げる（+ = 本人の左回り、- = 本人の右回り）。

- 左右の位置   : 写真が正しいので、腰の位置をそのまま使う（カメラの揺れ・パン・ズームは背景の動きで差し引く）
- 奥行き       : 足の着いた高さの差（手前の人ほど足が画面の下に来る）
- 体の向き     : 肩の左右差（正面 +・背中 -）、腰の左右差、鼻のずれ、見えている耳、体の奥側の関節の見えにくさ。1 コマずつでは
                 前後や左右を取り違えるので、全コマを通して一番つじつまの合う回り方を 1 本選ぶ（動的計画法）
- つないだ手   : 2 人の手首が写真の上で重なり続けている組。離す動きが見えるまで同じ手とする（組み替えに罰）

読み取り（Opus）で「誰がどちらへ回ったか」が分かっている区間は hints に渡す。反対向きの回り方に罰を付けて、
骨格が見失った所（背中向きで左右が裏返る等）を直す。
保存済みのレポートには何も書かない。
"""
import os
import sys
import warnings

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_moves as cm     # noqa: E402
import foot_signal as fs     # noqa: E402

FPS = 30.0
NOSE, L_EAR, R_EAR, L_SHO, R_SHO, L_WRI, R_WRI, L_HIP, R_HIP, L_ANK, R_ANK = 0, 3, 4, 5, 6, 9, 10, 11, 12, 15, 16
NOSE_ANKLE_M = 1.50            # 鼻から足首まで（2 人の平均）[m]
SLOPE = 0.33                   # 床を見下ろす傾き = カメラの高さ / 距離。奥行き 1m の差が、足の高さ 0.33m ぶんの差に見える
Z_MAX = 1.3                    # 奥行きの差の上限 [m]
N_ANG = 48                     # 向きの刻み（7.5°）
MAX_RATE = 15.0                # 回る速さの上限 [rad/s]
AGAINST = 1.2                  # 読み取りと反対向きに 1 刻み回る罰
BODY = 1.0                     # 体の左右の向き（body_side）の効かせ方
FACE = 0.30                    # 相手に背中を向けている罰（1 コマの手がかりは最大 9 なので、見えているときは効かない）
LINKS = ("LL", "LR", "RL", "RR")                       # 男の手, 女の手
HOLDS = [(), (0,), (1,), (2,), (3,), (1, 2), (0, 3)]   # なし / 片手 4 通り / 両手 / 両手の交差
HOLD_NAMES = ["none", "LL", "LR", "RL", "RR", "double", "cross"]
SWITCH = 14.0                  # 手の組み替えの罰
SPLIT = .35                   # 両足の前後の開き。これより画面で上にある足は、持ち上げている [m]
WALK = 2.4                    # 体が前後に動ける速さ [m/s]
HIDDEN = .2                   # 2 人の信頼度がこれだけ違えば、低い方は後ろに隠れている
ROLL_WIN = 1.5                 # カメラの傾きを見る幅（前後の秒）
STILL = 0.45                   # 足首がこれより遅ければ踏んでいる [m/s]
NECK = np.radians(np.arange(-82.5, 83, 7.5))           # 顔は体からこの範囲で回る
EARS, NOSE_OUT = .30, .22      # 両耳の幅と、耳から鼻までの出っぱり（胴の長さ比）


def _smooth(x, sec):
    return fs.smooth(x, sec, FPS)


def _fill(t, x, g, gap):
    """見えた値だけから g の時刻の値（間が gap 秒を超えたら NaN）"""
    return cm._fill(t, x, g, gap)


def _bridge(x):
    """NaN を前後の値からまっすぐつなぐ（端は一番近い値）"""
    ok = np.isfinite(x)
    return np.interp(np.arange(len(x)), np.where(ok)[0], x[ok]) if ok.any() else np.zeros(len(x))


CORE = [0, 1, 2, 3, 4, 5, 6, 11, 12]                   # 頭と胴
MIRROR = [0, 2, 1, 4, 3, 6, 5, 12, 11]                 # 左右を入れ替えた並び（背中を向く瞬間に左右の名前が裏返っても同じ人）
# 罰: 別の人に飛ぶ上限 / 見失っている 1 秒 / 粗い追跡（tracks.json）から胴 1 つぶん離れている 1 秒
LINK_TOP, MISSING, REF = 6.0, 12.0, 8.0
STEAL, LEAVE = 12.0, 8.0
BEAM = 2
TINY = .4                      # 2 人は並んで踊るので、大きい方の胴のこの割合に届かない骨格は、遠くにいる別の人（ステージの演奏者など）
SMALL = .65                    # 胴の長さが本人の前後 2 秒の真ん中のこの割合より短い骨格は、本人ではない（隠れた間に拾った見物人・体の一部）


def take(raw, mine, other, j):
    """直前まで相手だった骨格を自分のものにする罰。1 人しか見えない間に、同じ骨格を 2 人で取り合わないように"""
    if other not in raw:
        return 0.0
    return STEAL * max(0.0, (raw[mine][j] if mine in raw else .5) - raw[other][j])


def alike(core, now, k0, cnow, c0, tl):
    """直前の骨格と同じ人らしさ（小さいほど近い、胴の長さ比）。踏んでいる足は動かないので、近い方の足首のずれを頭と胴のずれと平均する。
    2 人の胴が重なる所では頭と胴だけだと取り違えた（正しい人の足首は 0.05〜0.1、相手の足首は 0.25 以上離れていた）"""
    d = np.full((len(core), 4), np.nan)
    for n, (a, b) in enumerate(((L_ANK, L_ANK), (R_ANK, R_ANK), (L_ANK, R_ANK), (R_ANK, L_ANK))):
        ok = np.minimum(now[:, a, 2], k0[b, 2]) > .35
        d[ok, n] = np.minimum(np.linalg.norm(now[ok, a, :2] - k0[b, :2], axis=1), np.linalg.norm(cnow[ok, a] - c0[b], axis=1)) / tl
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        foot = np.nanmin(d, axis=1)
    size = np.linalg.norm(now[:, [L_SHO, R_SHO], :2].mean(1) - now[:, [L_HIP, R_HIP], :2].mean(1), axis=1) / tl
    return np.where(np.isfinite(foot), (core + np.minimum(foot, 1)) / 2, core) + np.maximum(0, np.abs(np.log(np.maximum(size, .1))) - .15)


def leave(raw, mine, other, n):
    """直前の自分の骨格がまだそこに写っている（ほぼ同じ場所・同じ形）のに、それを選ばない罰（骨格ごと。最後は「見失った」）。
    手前の人だけが写る間に、自分は小さな誤検出へ移って相手に骨格を渡す抜け道を塞ぐ。相手の方が近ければ罰は無い"""
    out = np.zeros(n + 1)
    if mine in raw and n:
        r = raw[mine]
        j = int(np.argmin(r))
        if r[j] < .25:
            out[n] = LEAVE * np.clip(((raw[other][j] if other in raw else .5) - r[j]) / .2, 0, 1)
            out[:n] = out[n] * np.clip((r - r[j]) / .2, 0, 1)
    return out


def identify(z, tr, leader):
    """細かいコマごとに [男の番号, 女の番号]（見つからなければ -1）。
    1 コマずつ近い方を選ぶと、片方が隠れた瞬間に残った人の骨格を 2 人で取り合って入れ替わる。
    コマどうしの骨格のつながりと、粗い追跡（tracks.json）の両方に一番合う追い方を、全コマを通して 1 つ選ぶ"""
    T, K = z["t"], z["kps"].astype(float)
    C = world(K, fs.camera_world(z["cam"]))            # カメラの動きを差し引いた位置。速い振りでは画面の位置が 1 コマで胴の半分も飛ぶ
    pids = (leader, 1 - leader)
    hyp, back, prev = [(0.0, (None, None))], [], -1    # (罰, (男を最後に見た (コマ, 番号), 女の同じ))、骨格のあった直前のコマ
    for i, t in enumerate(T):
        dt = float(np.clip(t - T[i - 1], .01, .1)) if i else .02
        det = [d for d in range(K.shape[1]) if np.isfinite(K[i, d, 0, 0])]
        now = K[i, det]
        near, far = np.zeros((2, len(det))), np.zeros(len(det))
        both = [fs._at(tr[q], t) for q in pids]
        if det and any(r is not None for r in both):
            torso = np.linalg.norm(now[:, [L_SHO, R_SHO], :2].mean(1) - now[:, [L_HIP, R_HIP], :2].mean(1), axis=1)
            far = np.where(torso < TINY * max(r[1] for r in both if r is not None), 3 * MISSING * dt, 0)      # 選ぶより「見失った」方がまし
        for p, r in enumerate(both):
            if r is not None and det:
                q = np.linalg.norm(now[:, [L_SHO, R_SHO, L_HIP, R_HIP], :2].mean(1) - r[0], axis=1) / r[1]
                big = np.linalg.norm(now[:, [L_SHO, R_SHO], :2].mean(1) - now[:, [L_HIP, R_HIP], :2].mean(1), axis=1) / r[1]
                near[p] = np.minimum(q + 3 * np.maximum(np.abs(np.log(np.maximum(big, .1))) - .2, 0), 1.2)     # 奥の見物人は小さく写る
        jump, raw = {None: np.zeros(len(det))}, {}
        for last in {q for _, l in hyp for q in l if q} if det else ():
            k0 = K[last]
            tl = max(1.0, np.linalg.norm(k0[[L_SHO, R_SHO], :2].mean(0) - k0[[L_HIP, R_HIP], :2].mean(0)))
            e = [np.average(np.linalg.norm(a[:, CORE] - b[o], axis=2), axis=1, weights=np.minimum(now[:, CORE, 2], k0[o, 2]) + .01)
                 for o in (CORE, MIRROR) for a, b in ((now[..., :2], k0[:, :2]), (C[i, det], C[last]))]
            gap = t - T[last[0]]
            c = np.min(e, axis=0) / tl / (.05 + min(6 * gap, .30) + gap)          # 揺れ + 回る（頭打ち）+ 歩く
            if gap < .25:
                raw[last] = alike(np.min(e, axis=0) / tl, now, k0, C[i, det], C[last], tl)
            jump[last] = .1 * np.minimum(c, 1) ** 2 + np.minimum(3 * np.maximum(c - 1, 0) ** 2, LINK_TOP)   # 人が動ける範囲なら罰なし（無いと動かない見物人の方が得になる）
        best = {}
        for h, (c, last) in enumerate(hyp):
            opt = []
            for p in (0, 1):
                go = leave(raw, last[p] if last[p] and last[p][0] == prev else None, last[1 - p], len(det))      # 手放した瞬間に 1 回だけ
                opt.append([(MISSING * dt + go[-1], -1, last[p])] + [(jump[last[p]][j] + REF * dt * near[p, j] + far[j] + take(raw, last[p], last[1 - p], j) + go[j], d, (i, d))
                                                                     for j, d in enumerate(det)])
            for cm, dm, nm in opt[0]:
                for cw, dw, nw in opt[1]:
                    if dm >= 0 and dm == dw:
                        continue
                    v, key = c + cm + cw, (nm, nw)
                    if key not in best or v < best[key][0]:
                        best[key] = (v, h, dm, dw)
        top, seen = [], {}
        for q in sorted(best.items(), key=lambda q: q[1][0]):
            pair = q[1][2:]
            if seen.get(pair, 0) < BEAM:               # 今の組み合わせごとに残す。点だけで絞ると「入れ替わりを直す」追い方が先に捨てられる
                seen[pair] = seen.get(pair, 0) + 1
                top.append(q)
        hyp = [(v[0], key) for key, v in top]
        back.append([v[1:] for _, v in top])
        prev = i if det else prev
    out, h = np.full((len(T), 2), -1), 0
    for i in range(len(T) - 1, -1, -1):
        h, dm, dw = back[i][h]
        out[i] = dm, dw
    return out


def too_small(T, w):
    """人の大きさは急に半分にならない。正しい骨格の胴の長さは本人の真ん中の 0.7〜1.25 倍に収まる（10 本で確かめた）"""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        n = np.linalg.norm(w[:, [L_SHO, R_SHO]].mean(1) - w[:, [L_HIP, R_HIP]].mean(1), axis=1)
        mid = np.array([np.nanmedian(n[np.searchsorted(T, t - 2):np.searchsorted(T, t + 2)]) for t in T])
        return n < SMALL * mid


def people(npz, tracks, use=None):
    """(時刻, [コマ][男 0 / 女 1][17 点][x y 信頼度]（画素）, カメラの変換, 踊りの区間)"""
    z = dict(np.load(npz))
    lp, tr, _ = fs.load_tracks(tracks, z["size"])
    asg = identify(z, tr, lp if lp in (0, 1) else 0)
    T, K = z["t"], z["kps"].astype(float)
    P = np.full((len(T), 2, 17, 3), np.nan)
    for p in (0, 1):
        m = asg[:, p] >= 0
        P[m, p] = K[np.arange(len(T))[m], asg[m, p]]
    W = fs.camera_world(z["cam"])
    for p in (0, 1):
        P[:, p][too_small(T, world(P, W)[:, p])] = np.nan
    lo, hi = use if use else cm.usable(T, K, asg, z["size"])
    s = (T >= lo - 0.3) & (T <= hi + 0.3)
    return T[s], P[s], fs.camera_world(z["cam"][s]), (max(float(T[s][0]), lo), min(float(T[s][-1]), hi))


def world(P, W):
    """カメラの動きを差し引いた座標（最初のコマの画素）"""
    q = np.concatenate([P[..., :2], np.ones(P.shape[:-1] + (1,))], axis=-1)
    return np.einsum("nij,npkj->npki", W, q)[..., :2]


def upright(T, P, W):
    """カメラの傾きを消した W。2 人の体の軸（両足首の真ん中 → 両肩の真ん中）は、数秒の真ん中で見ればまっすぐ立っている。その傾きを、2 人の腰の真ん中を軸に回して消す。
    傾いたままだと、足がいつも体の片側へ寄り、床の高さから出す奥行きも横の位置しだいでずれる（21 本で -9〜+10 度、同じ動画の中でもゆっくり変わる）"""
    w, t, a = world(P, W), [], []
    for p in range(P.shape[1]):
        ok = P[:, p][:, [L_SHO, R_SHO, L_ANK, R_ANK], 2].min(1) > .35
        v = (w[:, p, [L_SHO, R_SHO]].mean(1) - w[:, p, [L_ANK, R_ANK]].mean(1))[ok]
        t.append(T[ok])
        a.append(np.arctan2(v[:, 0], -v[:, 1]))
    t, a = np.concatenate(t), np.concatenate(a)
    at = np.arange(T[0], T[-1] + .25, .25)
    near = [a[np.abs(t - q) < ROLL_WIN] for q in at]
    roll = np.array([np.median(v) if len(v) >= 30 else np.nan for v in near])
    if not np.isfinite(roll).any():
        return W
    roll = -np.interp(T, at, fs.smooth(_bridge(roll), .5, 4.0))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        mid = np.nanmean(np.where(P[:, :, [L_HIP, R_HIP], 2:3] > .25, w[:, :, [L_HIP, R_HIP]], np.nan), axis=(1, 2))
    g = np.arange(T[0], T[-1] + 1 / FPS, 1 / FPS)
    mid = np.stack([np.interp(T, g, _smooth(np.interp(g, T, _bridge(mid[:, c])), .5)) for c in (0, 1)], 1)
    c, s = np.cos(roll), np.sin(roll)
    R = np.stack([np.stack([c, -s], 1), np.stack([s, c], 1)], 1)
    out = W.astype(float)
    out[:, :2] = np.einsum("nij,njk->nik", R, W[:, :2])
    out[:, :2, 2] += mid - np.einsum("nij,nj->ni", R, mid)
    return out


SIDES = ((L_SHO, R_SHO), (7, 8), (L_HIP, R_HIP), (13, 14), (L_ANK, R_ANK))       # 肩・肘・腰・膝・足首の左右


def body_side(q, edge=None):
    """体が画面のどちらを向いているか（+ = 右、だいたい -0.75〜+0.75）。横を向くと、奥の側の関節は体に隠れて信頼度が少し下がる。
    鼻と耳は顔の向きなので、よそを見ている間は体と食い違う（2fda2815 の 2.8 秒: 胸は画面の右、顔は左）。こちらは体だけを見る。
    差がふだんの 4 倍より大きいのは相手の陰、edge = (左端, 右端, 下端) の外は画面で切れた関節なので使わない。
    7 本で、横を向いているコマの 92〜99% が顔と同じ側になった"""
    v = np.stack([q[:, b, 2] - q[:, a, 2] for a, b in SIDES], 1)
    if edge:
        for k, pair in enumerate(SIDES):
            x, y = q[:, pair, 0], q[:, pair, 1]
            v[((x < edge[0]) | (x > edge[1]) | (y > edge[2])).any(1), k] = np.nan
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        usual = np.nanpercentile(np.abs(v), 70, axis=0)
        v = v / np.where(usual > 1e-4, usual, np.nan)      # 左右の差が全く無ければ手がかりにならない（「正面」ではない）
        v[np.abs(v) > 4] = np.nan
        s = np.nanmean(np.clip(v, -1, 1), axis=1)
    return np.where(np.isfinite(v).sum(1) >= 3, s, np.nan)


def yaw_clues(q, edge=None):
    """1 人ぶんの手がかり（胴の長さ比）: 肩の左右差・腰の左右差・鼻のずれ・耳の見え方・体の左右の向き（body_side）"""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        tl = np.linalg.norm(q[:, [L_SHO, R_SHO], :2].mean(1) - q[:, [L_HIP, R_HIP], :2].mean(1), axis=1)
        u = np.nanmedian(tl)
        c = q[:, :, 2]
        o = np.full((len(q), 5), np.nan)
        ok = np.minimum(c[:, L_SHO], c[:, R_SHO]) > .3
        o[ok, 0] = (q[ok, L_SHO, 0] - q[ok, R_SHO, 0]) / u
        ok = np.minimum(c[:, L_HIP], c[:, R_HIP]) > .3
        o[ok, 1] = (q[ok, L_HIP, 0] - q[ok, R_HIP, 0]) / u
        ear = np.where(c[:, [L_EAR, R_EAR]] > .3, q[:, [L_EAR, R_EAR], 0], np.nan)
        ref = np.nanmean(ear, axis=1)
        ref = np.where(np.isfinite(ref), ref, q[:, [L_SHO, R_SHO], 0].mean(1))
        ok = c[:, NOSE] > .3
        o[ok, 2] = (q[ok, NOSE, 0] - ref[ok]) / u
        o[:, 3] = c[:, R_EAR] - c[:, L_EAR]      # 画面の右を向くと右の耳がこちらに来る
    o[:, 4] = body_side(q, edge)
    return o


def yaw_path(T, clues, hints=(), toward=None, told=()):
    """全コマを通して一番つじつまの合う向き（積み上げた角度 [rad]）と、手がかりとの食い違い。
    hints = [(から, まで, 向き)]。向き +1 = 左回り、-1 = 右回り。
    toward = (相手のいる向き [rad], 確かさ 0〜1)。踊りの 2 人は向き合っているのが普通なので、隠れて見えない間の決め手にする。
    told = [(行の頭, 行の終わり, 向き ±1, 回転数)]。写真と突き合わせたレポートの回転（retell）"""
    ang = np.arange(N_ANG) * 2 * np.pi / N_ANG
    bin_ = 2 * np.pi / N_ANG
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        A = [max(float(np.nanpercentile(np.abs(clues[:, k]), q)), 1e-3) for k, q in ((0, 92), (1, 92), (2, 90))]

    def cost(v, model, s, top=9.0):
        d = ((np.nan_to_num(v)[:, None] - model[None]) / s) ** 2
        return np.where(np.isfinite(v)[:, None], np.minimum(d, top), 0.0)
    E = (cost(clues[:, 0], A[0] * np.cos(ang), .22 * A[0]) + .5 * cost(clues[:, 1], A[1] * np.cos(ang), .35 * A[1])
         + cost(clues[:, 2], A[2] * np.sin(ang), .55 * A[2]) + .35 * cost(clues[:, 3], .8 * np.sin(ang), .5)
         + BODY * cost(clues[:, 4], .7 * np.sin(ang), .4))
    if toward is not None:
        E = E + FACE * toward[1][:, None] * (1 - np.cos(ang[None] - toward[0][:, None]))
    want = np.zeros(len(T))
    for a, b, d in hints:
        want[(T >= a) & (T <= b)] = d
    n = len(T)
    D, B = E[0].copy(), np.zeros((n, N_ANG), int)
    dt = np.clip(np.diff(T), 1e-3, None)
    for i in range(1, n):
        w = min(int(np.ceil(MAX_RATE * dt[i - 1] / bin_)), N_ANG // 2 - 1)
        sh = np.arange(-w, w + 1)
        pen = .15 * (sh * bin_ / dt[i - 1] / 6) ** 2
        if want[i]:
            pen = pen + AGAINST * np.maximum(0, -want[i] * sh)
        c = np.stack([np.roll(D, s) + q for s, q in zip(sh, pen)])
        k = np.argmin(c, axis=0)
        D, B[i] = c[k, np.arange(N_ANG)] + E[i], sh[k]
    j = int(np.argmin(D))
    out, a, miss = np.zeros(n), ang[j], np.zeros(n)
    for i in range(n - 1, -1, -1):
        out[i], miss[i] = a, E[i, j]
        s = B[i][j]
        j, a = (j - s) % N_ANG, a - s * bin_
    for row in told:
        retell(T, E, out, miss, *row)
    return out - 2 * np.pi * np.round(out[0] / (2 * np.pi)), miss


def retell(T, E, out, miss, t0, t1, d, n, pad=.35):
    """レポートにある回転（向き d・n 回転）が、測った向き out に無いときだけ、行の中で一番つじつまの合う所に入れ直す（out と miss を書き換える）。
    相手の陰や髪で肩の左右が見えない間は、反対回りの半回転と見分けがつかない。見えている前後の向きは変えず、その間の回り方だけを選び直す。
    向きは合っているが回数が足りないときは、回っている途中で逆へ戻ったと測った所（slipped）があれば、そこで 1 回転を落としたとみる"""
    bin_ = 2 * np.pi / N_ANG
    near = np.where((T >= t0 - pad) & (T <= t1 + pad))[0]
    if len(near) < 10:
        return
    v = out[near] * d
    gain = float((v - np.minimum.accumulate(v)).max()) / (2 * np.pi)
    lost = gain >= .7                                                         # その向きには回っている
    spots = slipped(T, out, t0, t1, d) if lost and n - gain >= .6 else [] if lost else moved(T, out, t0, t1, d)
    if lost and not spots:
        return
    st, best = np.rint(out / bin_).astype(int), None
    for sec in (.9, 1.2, 1.6, 2.0):
        for a in np.arange(t0 - pad, t1 + pad - sec + .01, .15):
            i, j = np.searchsorted(T, a), np.searchsorted(T, a + sec)
            if i >= len(T) or j >= len(T) or j - i < 8 or (spots and not any(p - .5 <= a <= p and q <= a + sec <= q + .5 for p, q in spots)):
                continue
            now = E[np.arange(i, j + 1), st[i:j + 1] % N_ANG].sum()
            for m in range(-4, 5):
                end = st[j] + m * N_ANG
                turns = (end - st[i]) * d / N_ANG
                if m != d if lost else turns < .7 or abs(turns - n) > .75:
                    continue
                got = between(T[i:j + 1], E[i:j + 1], st[i], end)
                if got and (best is None or got[0] - now < best[0]):
                    best = (got[0] - now, i, j, got[1], m)
    if best:
        _, i, j, path, m = best
        out[i:j + 1] = path * bin_
        out[j + 1:] += m * 2 * np.pi
        miss[i:j + 1] = E[np.arange(i, j + 1), path % N_ANG]


def slipped(T, out, t0, t1, d, least=.12, side=.3, gap=.35):
    """向き d に side 回転以上回っている途中で、逆へ least 回転以上戻ったと測った区間。踊りで回っている人は、途中で少しだけ戻ることはない"""
    q = [x for x in turn_list(one_path(T, out), least) if x["by"] == "leader"]
    return [(b["t0"], b["t1"]) for a, b, c in zip(q, q[1:], q[2:]) if b["turns"] * d < 0 and min(a["turns"], c["turns"], key=lambda x: x * d) * d >= side
            and b["t0"] - a["t1"] <= gap and c["t0"] - b["t1"] <= gap and t0 <= (b["t0"] + b["t1"]) / 2 <= t1]


def one_path(T, out):
    """turn_list に渡す形"""
    g = np.arange(T[0], T[-1], 1 / FPS)
    return {"t": g, "yaw": np.repeat(_smooth(np.interp(g, T, out), .05)[:, None], 2, 1)}


def moved(T, out, t0, t1, d, least=.3):
    """行の中で、測った向きが least 回転以上動いた区間（逆に取った・途中までしか取れなかった回転のありか）。
    向き d と逆へ動いた所があれば、そこだけを返す: 同じ向きの小さな動きは、すれ違いの向き直りのことが多い"""
    q = [x for x in turn_list(one_path(T, out), least) if x["by"] == "leader" and min(x["t1"], t1) - max(x["t0"], t0) >= .5 * (x["t1"] - x["t0"])]
    return [(x["t0"], x["t1"]) for x in [x for x in q if x["turns"] * d < 0] or q]


def between(T, E, a, b):
    """刻み a の向きから b（積み上げた刻み）まで、手がかり E に一番合う回り方。(費用, 刻みの列)。速すぎて届かなければ None"""
    bin_, lo = 2 * np.pi / N_ANG, min(a, b) - 3
    k = np.arange(lo, max(a, b) + 4)
    D, B = np.where(k == a, E[0, a % N_ANG], np.inf), np.zeros((len(T), len(k)), int)
    for i in range(1, len(T)):
        sec = max(T[i] - T[i - 1], 1e-3)
        w = min(int(np.ceil(MAX_RATE * sec / bin_)), len(k) - 1)
        c = np.full((2 * w + 1, len(k)), np.inf)
        for q, s in enumerate(range(-w, w + 1)):
            c[q, max(0, s):len(k) + min(0, s)] = D[max(0, -s):len(k) - max(0, s)] + .15 * (s * bin_ / sec / 6) ** 2
        B[i] = np.argmin(c, axis=0) - w
        D = c.min(axis=0) + E[i, k % N_ANG]
    j = b - lo
    if not np.isfinite(D[j]):
        return None
    cost, path = float(D[j]), np.zeros(len(T), int)
    for i in range(len(T) - 1, -1, -1):
        path[i] = k[j]
        j -= B[i][j]
    return cost, path


def head_path(T, q, body, toward):
    """顔の向き [rad]（体の向き body と同じ積み上げ方）。正面を向くと左耳が画面の右に、横を向くと鼻と目が耳より前に出る。
    体から ±80° の中で、全コマを通して一番つじつまの合う動きを 1 本選ぶ（ターンで顔だけ残してから一気に回す動きが出る）。
    見えない間は体と相手の間を向く。toward = 相手のいる向き [rad]"""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        u = np.nanmedian(np.linalg.norm(q[:, [L_SHO, R_SHO], :2].mean(1) - q[:, [L_HIP, R_HIP], :2].mean(1), axis=1))
    c, x = np.nan_to_num(q[:, :5, 2]), q[:, :5, 0] / u
    mid = x[:, [L_EAR, R_EAR]].mean(1)
    both = np.minimum(c[:, L_EAR], c[:, R_EAR])
    clue = [(x[:, L_EAR] - x[:, R_EAR], both, np.cos, EARS, .25), (x[:, NOSE] - mid, np.minimum(both, c[:, NOSE]), np.sin, NOSE_OUT, .3),
            (x[:, [1, 2]].mean(1) - mid, np.minimum(both, c[:, [1, 2]].min(1)), np.sin, .8 * NOSE_OUT, .4)]
    ang = body[:, None] + NECK[None]
    E = .25 * (1 - np.cos(ang - toward[:, None])) + .15 * (NECK[None] / .8) ** 2
    for v, k, f, size, w in clue:
        ok = np.isfinite(v) & (k > .25)
        if ok.sum() > 10:
            size = float(np.clip(np.percentile(np.abs(v[ok]), 92), .75 * size, 1.4 * size))
        E += np.where(ok, np.clip(k / .6, 0, 1), 0)[:, None] * np.minimum(((np.nan_to_num(v)[:, None] - size * f(ang)) / (w * size)) ** 2, 9)
    E += .35 * np.minimum(((c[:, R_EAR] - c[:, L_EAR])[:, None] - .8 * np.sin(ang)) ** 2 / .25, 9)
    D, B = E[0].copy(), np.zeros(E.shape, int)
    for i in range(1, len(T)):
        sec = max(T[i] - T[i - 1], 1e-3)
        rate = (body[i] - body[i - 1] + NECK[:, None] - NECK[None]) / sec          # [いま, 直前] 顔の回る速さ
        cost = D[None] + .15 * (rate / 9) ** 2
        B[i] = np.argmin(cost, axis=1)
        D = cost[np.arange(len(NECK)), B[i]] + E[i]
    j, out = int(np.argmin(D)), np.zeros(len(T))
    for i in range(len(T) - 1, -1, -1):
        out[i], j = ang[i, j], B[i][j]
    return out


def holds(T, P, M):
    """つないだ手。時刻ごとの状態の番号（HOLDS）と、4 組の手首の距離 [m]"""
    wr = P[:, :, [L_WRI, R_WRI]]
    d = np.stack([np.linalg.norm(wr[:, 0, a, :2] - wr[:, 1, b, :2], axis=1) / M for a, b in ((0, 0), (0, 1), (1, 0), (1, 1))], 1)
    c = np.stack([np.minimum(wr[:, 0, a, 2], wr[:, 1, b, 2]) for a, b in ((0, 0), (0, 1), (1, 0), (1, 1))], 1)
    on = .85 * np.exp(-.5 * (d / .10) ** 2) / .10 + .15 / 1.2      # つないでいるときの距離の出方（大半は 10cm 以内、隠れたら何でもあり）
    off = np.clip(d / .35, 0, 1) / 1.0 * .9 + .1                    # つないでいないときに近くに来るのは偶然だけ
    L = np.log(on / off) * np.clip((np.nan_to_num(c) - .2) / .4, 0, 1)
    L = np.nan_to_num(np.clip(L, -2.0, 2.0))
    S = np.stack([L[:, list(h)].sum(1) - .25 * len(h) if h else np.zeros(len(T)) for h in HOLDS], 1)
    D, B = -S[0], np.zeros(S.shape, int)
    for i in range(1, len(T)):
        k = int(np.argmin(D))
        jump = D[k] + SWITCH
        B[i] = np.where(D <= jump, np.arange(len(HOLDS)), k)
        D = np.minimum(D, jump) - S[i]
    j, out = int(np.argmin(D)), np.zeros(len(T), int)
    for i in range(len(T) - 1, -1, -1):
        out[i] = j
        j = B[i][j]
    return out, d


def stances(g, T, P, w, M, p, side):
    """片足の「踏んでいる区間」[(から, まで, 画面の横 [m], 画面の高さ [m])]。足首が止まっている間だけを踏んでいると見る"""
    a = (L_ANK, R_ANK)[side]
    seen = P[:, p, a, 2] > .35
    q = np.stack([_smooth(_fill(T, np.where(seen, w[:, p, a, c], np.nan), g, .2), .03) for c in (0, 1)], 1) / M
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        v = np.hypot(*(np.gradient(q[:, c]) * FPS for c in (0, 1)))
    still, out, i = np.nan_to_num(v, nan=9.0) < STILL, [], 0
    while i < len(g):
        if not still[i]:
            i += 1
            continue
        j = i
        while j + 1 < len(g) and still[j + 1]:
            j += 1
        x, y = np.median(q[i:j + 1], axis=0)
        if out and np.hypot(x - out[-1][2], y - out[-1][3]) < .05 and g[i] - out[-1][1] < .25:      # 少し揺れただけなら同じ一歩
            n0, n1 = out[-1][1] - out[-1][0] + .03, g[j] - g[i] + .03
            out[-1] = (out[-1][0], g[j], (out[-1][2] * n0 + x * n1) / (n0 + n1), (out[-1][3] * n0 + y * n1) / (n0 + n1))
        elif j - i >= 2:
            out.append((g[i], g[j], x, y))
        i = j + 1
    return out


def foot_depth(g, T, P, w, M, p, floor):
    """(体の奥行き [m]（手前が +）, 当てになる度合い 0〜1)。両足の画面の高さを、床に着いている度合い（遅いほど大きい）で平均する。
    完全に止まった足だけを使うと、すり足・軸で回っている足を逃して、通り抜けの前後が逆になった。
    持ち上げた足は画面の上の方にあり「遠い」と読めてしまうので、もう片方よりずっと高い足は使わない"""
    Y, K = np.full((len(g), 2), np.nan), np.zeros((len(g), 2))
    for f, a in enumerate((L_ANK, R_ANK)):
        seen = P[:, p, a, 2] > .35
        q = np.stack([_smooth(_fill(T, np.where(seen, w[:, p, a, c], np.nan), g, .2), .03) for c in (0, 1)], 1) / M
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            v = np.hypot(*(np.gradient(q[:, c]) * FPS for c in (0, 1)))
        Y[:, f], K[:, f] = q[:, 1], np.nan_to_num(np.exp(-(v / .7) ** 2))
    up = np.nan_to_num(Y[:, ::-1] - Y)                                        # もう片方の足よりどれだけ高いか
    K *= np.exp(-(np.maximum(0, up - SPLIT * SLOPE) / (.15 * SLOPE)) ** 2)
    num, den = _smooth((K * np.nan_to_num((Y - floor) / SLOPE)).sum(1), .15), _smooth(K.sum(1), .15)
    sure = np.clip(den / .4, 0, 1)
    return _smooth(_walk(num / np.maximum(den, 1e-6), sure), .08), sure


def _walk(z, sure):
    """人が動ける速さ（WALK）を超えない中で、測った奥行き z に一番近い道筋。飛んだ値は無視される"""
    grid = np.arange(-Z_MAX, Z_MAX + .01, .04)
    k = max(1, int(round(WALK / FPS / .04)))
    cost = (.02 + sure)[:, None] * np.minimum(np.abs(grid[None] - z[:, None]) / .15, 4) * (sure > .2)[:, None]
    move = np.abs(np.arange(-k, k + 1)) * .1
    D, back = cost[0], []
    for c in cost[1:]:
        m = np.stack([np.pad(D, (k, k), constant_values=1e9)[i:i + len(grid)] + move[i] for i in range(2 * k + 1)])
        back.append(m.argmin(0))
        D = m.min(0) + c
    i = int(np.argmin(D))
    out = [i]
    for b in reversed(back):
        i += int(b[i]) - k
        out.append(i)
    return grid[np.array(out[::-1])]


def in_front(g, T, P, x):
    """重なっている間、どちらがカメラの手前か（+1 = 女性、-1 = 男性、0 = 分からない）。後ろの人は前の人に隠れて、骨格が無いか信頼度が下がる。
    足の高さで前後が測れているコマと比べると、14 本で 99〜100% 一致した（差 .2 以上のとき）"""
    c = np.nan_to_num(P[:, :, L_SHO:, 2])[:, :, [0, 1, 2, 3, 6, 7, 8, 9, 10, 11]].mean(2)
    d = _smooth(np.interp(g, T, c[:, 1] - c[:, 0]), .1)
    return np.where((np.abs(d) > HIDDEN) & (np.abs(x[:, 1] - x[:, 0]) < .35), np.sign(d), 0)


def track(npz, tracks, use=None, hints=None, told=None):
    """hints = {0: [(から, まで, ±1)], 1: [...]}（0 = 男、1 = 女）。told = {0: [(から, まで, ±1, 回転数)], 1: [...]}（レポートの回転）"""
    T, P, W, (lo, hi) = people(npz, tracks, use)
    W = upright(T, P, W)
    hints = hints or {}
    w = world(P, W)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        feet = np.where(P[:, :, [L_ANK, R_ANK], 2] > .35, w[:, :, [L_ANK, R_ANK], 1], np.nan)
        low = np.nanmax(feet, axis=2)                                         # 床に着いている方の足の高さ（画素）
        nose = np.where(P[:, :, NOSE, 2] > .3, w[:, :, NOSE, 1], np.nan)
        M = float(np.nanmedian(np.nanmedian(low - nose, axis=0))) / NOSE_ANKLE_M
    g = np.arange(lo, hi, 1 / FPS)
    hip = np.where(np.minimum(P[:, :, L_HIP, 2], P[:, :, R_HIP, 2]) > .25, w[:, :, [L_HIP, R_HIP], 0].mean(2), np.nan) / M
    x = np.stack([_bridge(_smooth(_fill(T, cm._med(hip[:, p]), g, .5), .07)) for p in (0, 1)], 1)
    step = [[stances(g, T, P, w, M, p, f) for f in (0, 1)] for p in (0, 1)]
    floor = float(np.median([q[3] for a in step for b in a for q in b]))        # 床の基準（2 人が踏んだ高さの真ん中）
    step = [[[(a, b, sx, (sy - floor) / SLOPE) for a, b, sx, sy in f] for f in who] for who in step]    # 画面の高さ → 奥行き（手前が +）
    z, sure_z = zip(*(foot_depth(g, T, P, w, M, p, floor) for p in (0, 1)))
    z = np.stack(z, 1)
    dz = z[:, 1] - z[:, 0]                                                    # + = 女性が手前
    yaw, miss, head = [], [], []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        wide, tall = np.nanmax(P[..., 0]), np.nanmax(P[..., 1])
    edge = (.015 * wide, .985 * wide, .985 * tall)
    to = np.stack([np.interp(T, g, x[:, 1] - x[:, 0]), np.interp(T, g, dz)], 1)        # 男から女へ
    sure = np.clip(np.linalg.norm(to, axis=1) / .4, 0, 1)
    for p, sg in ((0, 1), (1, -1)):
        you = np.arctan2(sg * to[:, 0], sg * to[:, 1])
        y, e = yaw_path(T, yaw_clues(P[:, p], edge), hints.get(p, ()), (you, sure), (told or {}).get(p, ()))
        yaw.append(_smooth(np.interp(g, T, y), .05))
        head.append(_smooth(np.interp(g, T, head_path(T, P[:, p], np.interp(T, g, yaw[-1]), you)), .05))
        miss.append(_smooth(np.interp(g, T, e), .1))
    h, d = holds(T, P, M * _scale(W))
    mid = float(np.median(x))
    step = [[[(a, b, sx - mid, sz) for a, b, sx, sz in f] for f in who] for who in step]
    return {"t": g, "x": x - mid, "z": z, "dz": dz, "sureZ": np.stack(sure_z, 1), "front": in_front(g, T, P, x), "step": step, "yaw": np.stack(yaw, 1), "head": np.stack(head, 1), "miss": np.stack(miss, 1), "hold": h[np.clip(np.searchsorted(T, g), 0, len(T) - 1)],
            "pxPerM": M, "mid": mid, "floor": floor, "range": (lo, hi), "_T": T, "_P": P, "_w": w, "_d": d}


def _scale(W):
    """最初のコマを 1 としたズーム（コマごと）"""
    return 1 / np.sqrt(np.abs(np.linalg.det(W[:, :2, :2])))


def turn_list(r, least=.3):
    """回った区間 [{by, t0, t1, turns}]（turns は回転数、+ = 本人の左回り）。同じ向きに回り続けた間を 1 つにする"""
    out = []
    for p, by in ((0, "leader"), (1, "follower")):
        v = _smooth(np.gradient(r["yaw"][:, p]) * FPS, .05)                    # 回る速さ [rad/s]
        sg, runs = np.where(np.abs(v) > 1.5, np.sign(v), 0), []
        for i in np.where(sg != 0)[0]:
            if runs and runs[-1][2] == sg[i] and i - runs[-1][1] <= .25 * FPS:
                runs[-1][1] = i
            else:
                runs.append([i, i, sg[i]])
        for a, b, _ in runs:
            n = float(r["yaw"][b, p] - r["yaw"][a, p]) / (2 * np.pi)
            if abs(n) >= least:
                out.append({"by": by, "t0": round(float(r["t"][a]), 2), "t1": round(float(r["t"][b]), 2), "turns": round(n, 2)})
    return sorted(out, key=lambda q: q["t0"])


def path_list(r, every=.1):
    """2 人の立ち位置 [m] と体の向き [度]（every 秒ごと）: {t0, dt, leader: {x, z, yaw}, follower: …}。
    レポートの「始 → 終」の向きと立ち位置を、3D と同じ動きから書くため（normalize_routine.apply_path）"""
    step = max(1, round(every * FPS))
    one = lambda p: {"x": [round(float(v), 2) for v in r["x"][::step, p]], "z": [round(float(v), 2) for v in r["z"][::step, p]],
                     "yaw": [round(float(v)) for v in np.degrees(r["yaw"][::step, p])]}
    return {"t0": round(float(r["t"][0]), 3), "dt": round(step / FPS, 4), "leader": one(0), "follower": one(1)}


def turns_of(t, yaw, a, b):
    """a〜b 秒で何回転したか（+ = 本人の左回り）"""
    return float(np.interp(b, t, yaw) - np.interp(a, t, yaw)) / (2 * np.pi)

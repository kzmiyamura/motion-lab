"""両足の動き: 動画の足首を続けて追い、[コマ][人][左右] = (横, 奥行き, 床からの高さ) [m] にする（dance_score.py が使う）。

踏む時刻と場所をカウントの型から置くと、運ぶ足が本物より遅れ、蹴り上げた足も出なかった。足首は手首よりよく写るので、動画の動きをそのまま使う。
- どちらが左足か: 骨格が付けた名前・直前からの続き・体の向き（正面を向いていれば左足は画面の右）・「その拍で踏んでいるはずの足は止まっている」を足し、
  通しで一番つじつまの合う並びを選ぶ（骨格は背中を向いた人や交差した足で、左右の名前をよく取り違える）
- 止まっている間は踏んでいる足 = 床の 1 点に留める。動いている間は写真の動きのまま運ぶ
- 写っていない間だけ、カウントの型で埋める"""
import warnings

import numpy as np

import count_line as cl      # noqa: E402
import dance_track as dt

LAND = ((1, 3, 6), (2, 5, 7))          # 男の左足 / 右足が着くカウント（女は逆）
EARLY = {1: -.35, 5: -.25}             # 1 と 5 は早めに踏む（拍）
SIDE = .11                             # 足の横幅（体の真ん中から）[m]
NAME, SIDEWAYS, RULE = .08, .12, .12   # 1 コマの重み: 骨格の名前と食い違う / 体の向きと合わない / 踏んでいるはずの足が 1m/s 速い
STEP_MIN = 3                           # これより短く止まっただけなら踏んでいない [コマ]
SKIM = .02                             # 踏み替えの一瞬、低い方の足が床から離れてよい高さ [m]
REACH = .42                            # 体からの前後の上限 [m]
FAR = .46                              # 体の真下から足までの上限 [m]
WIDE, LONG, SEEN = .10, .28, .15       # 足の奥行きを決めるときの幅 [m]: 体の横幅から外れる / 体の前後に開く / 画面の高さから出した奥行きの誤差
UNDER = .28                            # 相手の体の真ん中からこれより近くへ踏み込まない（脚どうしが刺さる）[m]
APART, CROSS = .14, .24                # 両足首の間隔 [m]: 並んでいるとき / 交差しているとき（前後）
RAISED = .60                           # 床の上の足なら体からこれより奥には来ない。越えたら、止まっていても上げている足 [m]
LIFT = .05                             # 写っていない足を運ぶ高さ [m]
SWING = 4                              # 足を運ぶのに最低これだけかける [コマ]


def smoothstep(u):
    u = np.clip(u, 0, 1)
    return u * u * (3 - 2 * u)


def support(t, count1, beat, man):
    """(その時刻に踏んでいるはずの足 0 = 左 / 1 = 右, 確かさ 0〜1)。足を替える境目ほど当てにしない。
    3〜5 と 7〜1 は使わない（早めに乗り換えて、反対の足を蹴り上げて回ることがある）"""
    edges, foot = np.array([1, 2, 3, 5, 6, 7, 9.0]), np.array([0, 1, 0, 1, 0, 1])
    b = np.zeros(len(t))
    for lo, hi, one, per in cl.parts(count1, 8 * beat):
        m = (t >= lo) & (t < hi)
        b[m] = ((t[m] - one) / (per / 8)) % 8 + 1
    k = np.clip(np.searchsorted(edges, b, side="right") - 1, 0, 5)
    u = (b - edges[k]) / (edges[k + 1] - edges[k])
    return (foot[k] if man else 1 - foot[k]), np.clip(np.minimum(u, 1 - u) * 4, 0, 1) * (edges[k + 1] - edges[k] < 1.5)


def seen(r, p):
    """骨格の足首を g のコマにそろえる: 位置 [コマ][骨格の左, 右][横, 高さ（下が +）]、見えたか"""
    T, P, w, M, g = r["_T"], r["_P"], r["_w"], r["pxPerM"], r["t"]
    q = np.full((len(g), 2, 2), np.nan)
    for k, a in enumerate((dt.L_ANK, dt.R_ANK)):
        ok = P[:, p, a, 2] > .3
        for c in (0, 1):
            q[:, k, c] = dt._fill(T, np.where(ok, w[:, p, a, c], np.nan), g, .1) / M - (r["mid"] if c == 0 else 0)
    return q, np.isfinite(q).all(2)


def rate(q):
    """骨格の足首の速さ [m/s]。1 コマだけ左右の名前が入れ替わっても跳ねないよう、前後のコマの近い方の足と比べる"""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        near = np.nanmin(np.linalg.norm(q[1:, :, None] - q[:-1, None, :], axis=3), axis=2) * dt.FPS      # [コマ][今のどちら]
        back = np.nanmin(np.linalg.norm(q[:-1, :, None] - q[1:, None, :], axis=3), axis=2) * dt.FPS
    pad = np.full((1, 2), np.nan)
    a, b = np.concatenate([pad, near]), np.concatenate([back, pad])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return np.nan_to_num(np.nanmean(np.stack([a, b]), 0), nan=0.0)


def lean(q, yaw):
    """骨格の名前どおりだと、足の並びが体の向きとどれだけ合わないか（入れ替えた方が合うなら +、-1〜+1）"""
    c, s = np.cos(yaw), np.sin(yaw)
    d = q[:, 0] - q[:, 1]                                       # 左 - 右。画面の横は体の横幅 × cos（前後の開きは sin）、高さは奥行きぶん
    x, y = d[:, 0] * 2 * SIDE * c / (.14 ** 2 + (.35 * s) ** 2), -d[:, 1] * 2 * SIDE * dt.SLOPE * s / (.05 ** 2 + (.35 * dt.SLOPE * c) ** 2)
    return np.nan_to_num(-np.tanh(x + np.clip(y, -1, 1)))


def sort_out(q, ok, who, sure, yaw):
    """左右の名前を付け直した足首 [コマ][左, 右][横, 高さ]。who = 踏んでいるはずの足、sure = その確かさ"""
    n, v = len(q), np.minimum(rate(q), 2)
    last, age = q.copy(), np.where(ok, 0, 99)
    for i in range(1, n):                                       # 見えない間は直前の場所を覚えておく（古いほど当てにしない）
        for k in (0, 1):
            if not ok[i, k] and age[i - 1, k] < 12:
                last[i, k], age[i, k] = last[i - 1, k], age[i - 1, k] + 1
    hold = np.where(age < 12, np.exp(-age / 5), 0)
    last = np.nan_to_num(last)
    d = np.minimum(np.linalg.norm(last[1:, :, None] - last[:-1, None, :], axis=3), .4) / .05     # [コマ][今][前]
    d *= hold[1:, :, None] * hold[:-1, None, :]
    stay, swap = d[:, 0, 0] + d[:, 1, 1], d[:, 0, 1] + d[:, 1, 0] + .5
    both = ok.all(1)
    cost = np.zeros((n, 2))
    cost[:, 1] += NAME * both
    i = np.arange(n)
    gap = both * (RULE * sure * (v[i, who] - v[i, 1 - who]) + SIDEWAYS * lean(q, yaw))      # 名前どおりなら who の足が止まっているはず
    cost[:, 0] += gap
    cost[:, 1] -= gap
    D, B = cost[0].copy(), np.zeros((n, 2), int)
    for i in range(1, n):
        a = np.stack([D + np.array([stay[i - 1], swap[i - 1]]), D + np.array([swap[i - 1], stay[i - 1]])])   # [今][前]
        B[i] = np.argmin(a, 1)
        D = a[[0, 1], B[i]] + cost[i]
    s, out = int(np.argmin(D)), np.zeros(n, int)
    for i in range(n - 1, -1, -1):
        out[i] = s
        s = B[i][s]
    i = np.arange(n)
    return apart(np.stack([q[i, out], q[i, 1 - out]], 1))


def apart(q):
    """蹴り上げた足がぶれて見えないと、骨格は両足を踏んでいる足に重ねる。短い重なりは、離れた所から来た（離れた所へ行く）方の足を「見えない」にする"""
    q, n = q.copy(), len(q)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        on = np.nan_to_num(np.linalg.norm(q[:, 0] - q[:, 1], axis=1), nan=9) < .07
    i = 0
    while i < n:
        if not on[i]:
            i += 1
            continue
        j = i
        while j + 1 < n and on[j + 1]:
            j += 1
        if j - i < 12 and i > 0 and j < n - 1:
            at = np.nanmean(q[i:j + 1], axis=(0, 1))
            far = [max(np.linalg.norm(np.nan_to_num(q[k, f] - at)) for k in (max(0, i - 2), min(n - 1, j + 2))) for f in (0, 1)]
            if max(far) > .15:
                q[i:j + 1, int(np.argmax(far))] = np.nan
        i = j + 1
    return q


def still(q):
    """片足の止まっている区間 [(から, まで（コマ）, 横, 高さ)]"""
    s = np.stack([dt._smooth(q[:, c], .03) for c in (0, 1)], 1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        v = np.hypot(*(np.gradient(s[:, c]) * dt.FPS for c in (0, 1)))
    slow, out, i = np.nan_to_num(v, nan=9.0) < dt.STILL, [], 0
    while i < len(q):
        if not slow[i]:
            i += 1
            continue
        j = i
        while j + 1 < len(q) and slow[j + 1]:
            j += 1
        x, y = np.median(s[i:j + 1], axis=0)
        if out and np.hypot(x - out[-1][2], y - out[-1][3]) < .05 and i - out[-1][1] < 8:        # 少し揺れただけなら同じ一歩
            a, b = out[-1][1] - out[-1][0] + 1, j - i + 1
            out[-1] = (out[-1][0], j, (out[-1][2] * a + x * b) / (a + b), (out[-1][3] * a + y * b) / (a + b))
        elif j - i + 1 >= STEP_MIN:
            out.append((i, j, x, y))
        i = j + 1
    return out


def spread(l, r, yaw):
    """右足から左足への間を広げる動き。並んでいれば左右へ、交差していれば前後へ分ける（すねどうしが刺さらない）"""
    c, s = np.cos(yaw), np.sin(yaw)
    dx, dz = (l[0] - r[0]) * c - (l[1] - r[1]) * s, (l[0] - r[0]) * s + (l[1] - r[1]) * c        # 体の左が +x、前が +z
    wide = max(0.0, max(0.0, APART ** 2 - dz * dz) ** .5 - dx)
    k = 0.0 if dx >= .02 else min(1.0, (.02 - dx) / .06)
    px, pz = wide * (1 - k), max(0.0, CROSS - abs(dz)) * k * (-1 if dz < 0 else 1)
    return np.array([px * c + pz * s, -px * s + pz * c])


def depth(ox, yaw, f, oz=None):
    """体の真ん中から見た足の奥行き（手前が +）。横の位置 ox は写真のまま、体の横幅と前後の開きが一番自然になる所。oz = 画面の高さから出した奥行き（床の上の足だけ）"""
    c, s, side = np.cos(yaw), np.sin(yaw), SIDE if f == 0 else -SIDE
    a = (s / WIDE) ** 2 + (c / LONG) ** 2
    b = s * (ox * c - side) / WIDE ** 2 - c * s * ox / LONG ** 2
    if oz is not None:
        a, b = a + 1 / SEEN ** 2, b + oz / SEEN ** 2
    return np.clip(b / a, -REACH, REACH)


def anchors(r, p, q, floor, count1, beat):
    """両足の踏んでいる所 [左, 右][(から, まで, 横, 奥行き)]"""
    g, n, out = r["t"], len(r["t"]), [[], []]
    for f in (0, 1):
        for i, j, x, y in still(q[:, f]):
            k = min(j, i + 5)                                   # 着いてすぐの体の向き・位置（踏んだまま軸で回ることがある）
            bx, bz, yaw = (float(np.mean(v[i:k + 1, p])) for v in (r["x"], r["z"], r["yaw"]))
            far = (y - floor) / dt.SLOPE - bz
            if far < -RAISED:                                   # 床より上で止まっている（蹴り上げた足）
                continue
            out[f].append([i, j, x, bz + float(depth(x - bx, yaw, f, far))])
        ok = np.isfinite(q[:, f, 0])
        for lo, hi, one, per in cl.parts(count1, 8 * beat):
            for t in [one + (bar + (c - 1 + EARLY.get(c, 0)) / 8) * per for bar in range(int((g[0] - one) // per) - 1, int((g[-1] - one) // per) + 2)
                      for c in LAND[f if p == 0 else 1 - f]]:   # 写っていない一歩は、カウントの型で体の下に置く
                if not lo <= t < hi:
                    continue
                i, j = (int(np.clip(round((v - g[0]) * dt.FPS), 0, n - 1)) for v in (t, t + .8 * beat))
                if j - i < STEP_MIN or ok[max(0, i - 4):j + 1].mean() > .4 or any(a[0] <= j + 3 and a[1] >= i - 3 for a in out[f]):
                    continue
                m = (i + j) // 2
                yaw, sg = r["yaw"][m, p], 1 if f == 0 else -1
                out[f].append([i, j, r["x"][m, p] + sg * SIDE * np.cos(yaw), r["z"][m, p] - sg * SIDE * np.sin(yaw)])
        out[f].sort()
    for i, f, k in sorted((a[0], f, k) for f in (0, 1) for k, a in enumerate(out[f])):
        a, m = out[f][k], (out[f][k][0] + out[f][k][1]) // 2
        other = [b for b in out[1 - f] if b[0] <= i <= b[1]]    # 着いたとき踏んでいる反対の足から離す
        if other:
            me, you = np.array(a[2:]), np.array(other[-1][2:])
            a[2], a[3] = me + (spread(me, you, r["yaw"][i, p]) if f == 0 else -spread(you, me, r["yaw"][i, p]))
        ox, oz, bz = r["x"][m, 1 - p], r["z"][m, 1 - p], r["z"][m, p]
        room = UNDER ** 2 - (a[2] - ox) ** 2                    # 相手の体の下へは踏み込まない。写真で見える横の位置は変えず、前後でよける
        if room > 0 and abs(a[3] - oz) < room ** .5:
            a[3] = float(np.clip(oz + (1 if bz >= oz else -1) * room ** .5, bz - REACH, bz + REACH))
    return out


def path(r, p, f, q, marks, floor):
    """片足の [コマ][横, 奥行き, 高さ]"""
    n = len(r["t"])
    if not marks:
        yaw, sg = r["yaw"][:, p], 1 if f == 0 else -1
        return np.stack([r["x"][:, p] + sg * SIDE * np.cos(yaw), r["z"][:, p] - sg * SIDE * np.sin(yaw), np.zeros(n)], 1)
    out, ok = np.zeros((n, 3)), np.isfinite(q).all(1)
    s = np.stack([dt._smooth(dt._bridge(q[:, c]), .025) for c in (0, 1)], 1)
    marks = [list(a) for a in marks]
    for i in (0, n - 1):                                        # 最初に踏む前・最後に踏んだ後も、写真の動き（無ければ体の下）で運ぶ
        if not marks[0][0] <= i <= marks[-1][1]:
            yaw, sg = r["yaw"][i, p], 1 if f == 0 else -1
            x = s[i, 0] if ok[i] else r["x"][i, p] + sg * SIDE * np.cos(yaw)
            marks.insert(0 if i == 0 else len(marks), [i, i, float(x), float(r["z"][i, p] + depth(x - r["x"][i, p], yaw, f))])
    for a, b in zip(marks, marks[1:]):                          # 運ぶ時間が短すぎて足が瞬間移動しないように、前の一歩を早く離す
        if b[0] - a[1] < SWING and np.hypot(a[2] - b[2], a[3] - b[3]) > .08:
            a[1] = max(a[0], b[0] - SWING)
    for a in marks:
        out[a[0]:a[1] + 1, :2] = a[2:]
    for a, b in zip(marks, marks[1:]):
        i, j = a[1], b[0]
        if j - i < 2:
            continue
        m = np.arange(i, j + 1)
        u = (m - i) / (j - i)
        if ok[i:j + 1].mean() > .6:                             # 写真の動きのまま運ぶ（両端だけ、踏んだ所に合わせる）
            out[m, 0] = s[m, 0] + (a[2] - s[i, 0]) * (1 - u) + (b[2] - s[j, 0]) * u
            z = r["z"][m, p] + depth(out[m, 0] - r["x"][m, p], r["yaw"][m, p], f)      # 体の向きに合わせて回り込む
            out[m, 1] = z + (a[3] - z[0]) * (1 - u) + (b[3] - z[-1]) * u
            up = floor + dt.SLOPE * out[m, 1] - s[m, 1]
            up = up - up[0] * (1 - u) - up[-1] * u
            low = LIFT * np.sin(np.pi * u) * min(1.0, np.hypot(a[2] - b[2], a[3] - b[3]) / .15)
            out[m, 2] = np.clip(np.maximum(up, low), 0, .5)
        else:
            out[m, 0], out[m, 1] = a[2] + (b[2] - a[2]) * smoothstep(u), a[3] + (b[3] - a[3]) * smoothstep(u)
            out[m, 2] = LIFT * np.sin(np.pi * u)
    return out


def feet(r, count1=None, period=None):
    """dance_track.track の結果から、両足の [コマ][人][左右][横, 奥行き, 床からの高さ]。カウントが分からない動画は、写っていない所だけ仮の拍で埋める"""
    beat, one = (period or 2.6) / 8, float(r["t"][0]) if count1 is None else count1
    tracks = []
    for p in (0, 1):
        q, ok = seen(r, p)
        who, sure = support(r["t"], one, beat, p == 0)
        tracks.append(sort_out(q, ok, who, sure if count1 is not None else 0 * sure, r["yaw"][:, p]))
    down = [y for q in tracks for f in (0, 1) for _, _, _, y in still(q[:, f])]
    floor = float(np.median(down)) if down else r["floor"]
    out = np.zeros((len(r["t"]), 2, 2, 3))
    for p, q in enumerate(tracks):
        marks = anchors(r, p, q, floor, one, beat)
        for f in (0, 1):
            out[:, p, f] = path(r, p, f, q[:, f], marks[f], floor)
    body = np.stack([r["x"], r["z"]], 2)[:, :, None]           # 体から離れすぎた足は引き寄せる（届かせるために腰が落ち、しゃがんで見えた）
    off = out[..., :2] - body
    out[..., :2] = body + off * np.minimum(1, FAR / np.maximum(np.linalg.norm(off, axis=3, keepdims=True), 1e-6))
    out[..., 2] -= np.maximum(out[..., 2].min(2, keepdims=True) - SKIM, 0)      # サルサは跳ばない。どちらかの足は必ず床すれすれにある
    return out

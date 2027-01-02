#!/usr/bin/env python3
"""
3D のキャラクターに踊らせるための「踊りの譜面」（out/dance.json）を作る。

dance_track.py の測定（立ち位置・体の向き・踏んだ所）に、サルサの決まりと、手元の写真の読み取り（handReader.ts）を足す:
- 足  : On2 の型で「どのカウントにどちらの足か」を決め、場所は写真から取る（隠れて見えない歩は体の下に置く）
- 腕  : 肘と手首の画面上の位置は写真のまま。奥行きは腕の長さから決める（前後 2 通りずつのうち、体に刺さらず・
        前後のコマとつながり・つないだ手どうしが同じ場所に来る組み合わせを、全コマを通して 1 つ選ぶ）
- 手  : 読み取りがあればその組、無ければ骨格の手首の近さ（dance_track.holds）

長さ[m]と座標は 3D タブのリグ（src/engine/rigDims.ts）に合わせる。x = 画面の右、y = 上、z = カメラ側。
Usage: python dance_score.py <foot.npz> <tracks.json> <out.json> [--count1=秒 --period=秒] [--from=秒 --to=秒] [--hands=hands.json]
"""
import itertools
import json
import os
import re
import sys
import warnings

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_line as cl      # noqa: E402
import dance_feet as df      # noqa: E402
import dance_solid          # noqa: E402
import dance_track as dt     # noqa: E402

UPARM, FOREARM, SHO_DX, SHO_DY, TORSO_R = .28, .27, .185, .40, .135      # rigDims.ts と同じ
BEHIND = .15                                                              # 隠れている人は、少なくともこれだけ後ろ [m]
HIP_Y = (1.01, 1.0)                                                       # 腰の高さ（男, 女）。軸足の膝がほぼ伸びる高さ
ELB = (7, 8)
STANCE = .11                                                              # 足の横幅（体の真ん中から）
FOOT_COUNTS = ((1, 3, 6), (2, 5, 7))                                      # 男の左足 / 右足（女は逆）
EARLY = {1: -.35, 5: -.25}                                                # 1 と 5 は早めに踏む（拍）
LINK = re.compile(r"^([LR])([LR])(?::(\w+))?$")
TOUCH = re.compile(r"^([mw])([LR])>(\w+)$")
UNDER = .28                                                               # 足は相手の体の真ん中からこれより近くへ踏み込まない（脚どうしが刺さる）
NEAR = .40                                                                # 2 人の体の真ん中どうしの最小の距離（胴が重ならない）
TOUCH_FAR = {"back": .50, "neck": .66, "shoulder": .66, "chest": .66, "waist": .66, "arm": .78}     # 相手の体に手を置いているときの最大の距離
# 読んだ高さの言葉 → 手首の高さ [m]（2 人の手首が重なって写っているコマで測った真ん中）
HEIGHT = {"low": .92, "waist": 1.10, "chest": 1.22, "shoulder": 1.38, "face": 1.46, "over": 1.70,
          "mneck": 1.48, "wneck": 1.44, "mback": 1.18, "wback": 1.15}


def steps(r, count1, period):
    """[(着く時刻, 人, 足, x, z, カウント)]。足は体の下に置き、写真で踏んだ横の位置が取れた歩はそこへ合わせる"""
    if getattr(count1, "parts", ()):
        return sorted(q for a, b, o, p in cl.parts(count1, period) for q in steps(r, o, p) if a <= q[0] < b)
    g, beat, out = r["t"], period / 8, []
    for p in (0, 1):
        sgn = 1 if p == 0 else -1
        for f in (0, 1):
            for bar in range(int((g[0] - count1) // period) - 1, int((g[-1] - count1) // period) + 2):
                for c in FOOT_COUNTS[f if sgn > 0 else 1 - f]:
                    nom = count1 + bar * period + (c - 1) * beat
                    t = nom + EARLY.get(c, 0) * beat
                    if not g[0] - .2 <= t <= g[-1] + .2:
                        continue
                    hit = [q for q in r["step"][p][f] if nom - .9 * beat <= q[0] <= nom + .7 * beat]
                    sx = None
                    if hit:
                        q = max(hit, key=lambda q: q[1] - q[0])
                        t, sx = float(np.clip(q[0] - .05, nom - .7 * beat, nom + .3 * beat)), q[2]
                    later = min(t + .5 * beat, g[-1])                      # 着いた足に体が乗った所を基準にする
                    bx, bz, yaw = (float(np.interp(later, g, v)) for v in (r["x"][:, p], r["z"][:, p], r["yaw"][:, p]))
                    cs, sn = np.cos(yaw), np.sin(yaw)
                    lat, fwd = (STANCE if f == 0 else -STANCE), 0.0
                    if sx is not None:
                        need = sx - bx                                    # 横の位置 = 横幅 × cos + 前後 × sin
                        if abs(sn) > .45:
                            fwd = float(np.clip((need - lat * cs) / sn, -.42, .42))
                        elif abs(cs) > .45:
                            lat = float(np.clip(need / cs, *((.07, .30) if f == 0 else (-.30, -.07))))
                    x, z = bx + lat * cs + fwd * sn, bz - lat * sn + fwd * cs
                    ox, oz = (float(np.interp(later, g, v[:, 1 - p])) for v in (r["x"], r["z"]))
                    room = UNDER ** 2 - (x - ox) ** 2                     # 相手の体の下へは踏み込まない。写真で見える横の位置は変えず、前後でよける
                    if room > 0 and abs(z - oz) < room ** .5:
                        near = oz + (1 if bz >= oz else -1) * room ** .5
                        z = float(np.clip(near, bz - .42, bz + .42))
                    out.append((t, p, f, x, z, c))
    return sorted(out)


def arm_2d(r, link=None, hgt=None):
    """[時刻][人][左右] の肩・肘・手首（画面上、肩からの差 [m]）と確かさ。体の向きと左右の名前が食い違うコマは付け替える。
    つないでいる手が、読んだ高さと食い違う所に写っているコマは捨てる（上げた腕が顔や相手の腕に重なると、骨格は胸の前に手を作る）"""
    g, T, P, w, M = r["t"], r["_T"], r["_P"], r["_w"], r["pxPerM"]
    out = np.full((len(g), 2, 2, 2, 2), np.nan)                           # [時刻][人][左右][肘, 手首][x, y(上が +)]
    conf = np.zeros((len(g), 2, 2, 2))
    for p in (0, 1):
        yaw = np.interp(T, g, r["yaw"][:, p])
        d = w[:, p, dt.L_SHO, 0] - w[:, p, dt.R_SHO, 0]
        flip = (np.abs(np.cos(yaw)) > .45) & (np.sign(d) != np.sign(np.cos(yaw))) & (np.abs(d) > .10 * M)
        # 左右の腕がそっくり同じ場所 = 片方の腕が隠れて、見えている 1 本に両方を重ねている。どちらの腕か分からないので信用を下げる
        both = np.maximum(*(np.linalg.norm(w[:, p, a] - w[:, p, b], axis=1) / M for a, b in (ELB, (dt.L_WRI, dt.R_WRI)))) < .12
        for k in (0, 1):
            src = np.where(flip, 1 - k, k)
            i = np.arange(len(T))
            sh = w[i, p, np.array([dt.L_SHO, dt.R_SHO])[src]]
            lost = np.zeros(len(T), bool)
            if link is not None:
                at = np.clip(np.searchsorted(g, T), 0, len(g) - 1)
                a = np.full(len(T), k) if p == 0 else np.where(link[at, 0] == k, 0, np.where(link[at, 1] == k, 1, -1))      # この手をつないでいる男の手
                on = (a >= 0) & (link[at, np.maximum(a, 0)] >= 0)
                y = HIP_Y[p] + SHO_DY - (w[i, p, np.array((dt.L_WRI, dt.R_WRI))[src], 1] - sh[:, 1]) / M
                lost = on & (fits(y, hgt[at, np.maximum(a, 0)]) < .1)
            for j, ix in enumerate((ELB, (dt.L_WRI, dt.R_WRI))):
                a = np.array(ix)[src]
                c = np.minimum(np.nan_to_num(P[i, p, a, 2]), np.nan_to_num(P[i, p, np.array([dt.L_SHO, dt.R_SHO])[src], 2])) * np.where(both, .5, 1)
                v = (w[i, p, a] - sh) / M * np.array([1, -1])
                v = np.where(((c > .3) & ~lost)[:, None], v, np.nan)
                for q in (0, 1):
                    out[:, p, k, j, q] = dt._smooth(dt._fill(T, dt.cm._med(v[:, q]), g, .14), .035)
                conf[:, p, k, j] = np.interp(g, T, np.where(lost, 0, c)) * np.isfinite(out[:, p, k, j, 0])
    return out, conf


def shoulders(r):
    """[時刻][人][左右][xyz] リグの肩の位置"""
    c, s = np.cos(r["yaw"]), np.sin(r["yaw"])
    sh = np.zeros((len(r["t"]), 2, 2, 3))
    for p in (0, 1):
        for k, sg in ((0, 1), (1, -1)):
            sh[:, p, k] = np.stack([r["x"][:, p] + sg * SHO_DX * c[:, p], np.full(len(c), HIP_Y[p] + SHO_DY), r["z"][:, p] - sg * SHO_DX * s[:, p]], 1)
    return sh


def hand_plan(r, hands):
    """時刻ごとの [男の手 L/R → つながる女の手 (-1 = なし)], [女の手 …], 高さの目安, 相手の体に置いた手"""
    g = r["t"]
    link, touch = np.full((len(g), 2), -1), [[[None, None], [None, None]] for _ in g]
    hgt = np.full((len(g), 2, 3), np.nan)                                  # 男の手ごとの高さの目安: 真ん中・下限・上限
    if hands:
        ts = np.array([h["t"] for h in hands])
        near = np.abs(g[:, None] - ts[None]).argmin(1)                     # 一番近いコマの読みを使う（半拍ごとなので、切り替わりは真ん中）
        told = [{(m.group(1), m.group(2)): HEIGHT[m.group(3)] for m in map(LINK.match, h["links"]) if m and m.group(3) in HEIGHT} for h in hands]
        for a, b in itertools.product("LR", "LR"):                         # 同じ手のつなぎが続く間、高さは前後の読みの間を動く（速い手は 1 コマずれて読まれる）
            k = np.array([h.get((a, b), np.nan) for h in told])
            ok = np.isfinite(k)
            if ok.any():
                i = np.where(ok[near])[0]
                v = np.stack([k[np.clip(np.searchsorted(ts, g[i] + d) + e, 0, len(ts) - 1)] for d in (-.03, .03) for e in (-1, 0)])     # 直前と直後の読み
                hgt[i, "LR".index(a)] = np.stack([np.interp(g[i], ts[ok], k[ok]), np.nanmin(v, 0), np.nanmax(v, 0)], 1)
        for i, n in enumerate(near):
            for l in hands[n]["links"]:
                m = LINK.match(l)
                if m:
                    a, b = ("LR".index(x) for x in m.groups()[:2])
                    link[i, a] = b
            for q in hands[n].get("touch", ()):
                m = TOUCH.match(q)
                if m:
                    touch[i]["mw".index(m.group(1))]["LR".index(m.group(2))] = m.group(3)
    else:
        for i, h in enumerate(r["hold"]):
            for n in dt.HOLDS[h]:
                link[i, n // 2] = n % 2
    return link, hgt, touch


UNSURE = .10           # 奥行きの差がこれより小さい通過は、足の高さからは前後が際どい [m]（motion_facts の「際どい」と同じ）
EDGE = .35             # 行の境目からこれより近い通過は、隣の行のものかもしれない [秒]


def front_at_passes(r, sides=()):
    """左右が入れ替わる所だけ、「どちらが手前か」を通過の測定（motion_facts.passes）に合わせる。
    重なった瞬間は骨格が 1 人分しか取れず、手前の女性の骨格を男性のものと取り違えると、隠れ方の手がかりが逆になる。
    足の高さの差も小さくて際どいときは、写真と突き合わせ済みのレポートの「男性のどちら側を通ったか」に合わせる。
    際どくなくても、そのレポートと隠れ方がそろって測定と逆なら 2 対 1 でそちら（後ろの人の足が隠れ、題字もかかると、足の測定が逆になる）。
    sides = [(から, まで, "left" / "right")]（レポートの行）"""
    import motion_facts as mf
    f, near = r["front"].copy(), np.abs(r["x"][:, 1] - r["x"][:, 0]) < .35
    for q in mf.passes(r):
        a = b = int(np.argmin(np.abs(r["t"] - q["t"])))
        while a > 0 and near[a - 1]:
            a -= 1
        while b < len(f) - 1 and near[b + 1]:
            b += 1
        m = np.zeros(len(f), bool)
        m[a:b + 1] = np.abs(r["t"][a:b + 1] - q["t"]) < .5
        told = {s for t0, t1, s in sides if t0 - EDGE <= q["t"] < t1 + EDGE}
        says = (1 if (told.pop() == "left") == (q["from"] == "left") else -1) if len(told) == 1 else 0
        seen = f[np.abs(r["t"] - q["t"]) <= .25]
        if says and (abs(q["dz"]) < UNSURE or (np.mean(seen == says) >= .5 and not np.any(seen == -says))):
            f[m] = says
        else:
            f[m & (f == (-1 if q["near"] else 1))] = 1 if q["near"] else -1
    return f


def depth(r, S, target, seen, link, touch):
    """2 人の奥行きの差を、つないだ手が届き・体が重ならない所へ直す（r["z"] と S を書き換える）。
    足が隠れている間の奥行きは当てにならない（女性の後ろに隠れた男性が 2m 後ろになり、手が届かなかった）。
    測った値になるべく近く・急に動かない差を、全コマを通して 1 本選ぶ"""
    g, n = r["t"], len(r["t"])
    dx, dz = r["x"][:, 1] - r["x"][:, 0], r["z"][:, 1] - r["z"][:, 0]
    vis = r["sureZ"]
    grid = np.arange(-1.3, 1.301, .05)
    off = np.abs(grid[None] - dz[:, None]) / .15
    cost = .5 * vis.min(1)[:, None] * np.minimum(off, 4) + .02 * off
    R = (UPARM + FOREARM) * .985
    for a in (0, 1):
        for b in (0, 1):
            i = np.where(link[:, a] == b)[0]
            if not len(i):
                continue
            sm, sw = S[i, 0, a], S[i, 1, b]
            oz = (sw[:, 2] - r["z"][i, 1]) - (sm[:, 2] - r["z"][i, 0])      # 体の向きで前後にずれた肩のぶん
            flat = np.sqrt(np.maximum(0, (2 * R) ** 2 - ((sm - sw)[:, :2] ** 2).sum(1)))
            arm = sum(np.sqrt(np.maximum(0, R ** 2 - ((target[i, p, k] - q[:, :2]) ** 2).sum(1))) for p, k, q in ((0, a, sm), (1, b, sw)))
            far = np.where(seen[i, 0, a] | seen[i, 1, b], np.minimum(arm, flat), flat) + .03
            cost[i] += 2 * np.minimum(np.maximum(0, np.abs(grid[None] + oz[:, None]) - far[:, None]) / .05, 8)
    far = np.array([min([TOUCH_FAR.get(v, 9.0) for q in t for v in q if v] or [9.0]) for t in touch])
    gap = np.hypot(dx[:, None], grid[None])
    cost += 2 * np.minimum(np.maximum(0, gap - np.maximum(far, np.abs(dx))[:, None]) / .05, 8)
    cost += np.minimum(np.maximum(0, NEAR - gap) / .05, 8)
    cost += 3 * np.minimum(np.maximum(0, BEHIND - r["front"][:, None] * grid[None]) / .05, 8) * (r["front"] != 0)[:, None]      # 隠れている人は後ろ
    D, back = cost[0], []
    move = .5 * np.abs(grid[:, None] - grid[None]) / .05
    move[np.abs(grid[:, None] - grid[None]) > .151] = 1e6
    for i in range(1, n):
        m = D[:, None] + move
        back.append(m.argmin(0))
        D = m.min(0) + cost[i]
    k = [int(np.argmin(D))]
    for b in reversed(back):
        k.append(int(b[k[-1]]))
    new = dt._smooth(grid[np.array(k[::-1])], .10)
    u = 1.05 - vis
    move = (new - dz)[:, None] * u / u.sum(1, keepdims=True) * np.array([-1, 1])      # 足が見えている人は動かさない
    r["z"] = r["z"] + move
    S[..., 2] += move[:, :, None]


def fits(y, told):
    """手首の高さが、読んだ高さ（真ん中・下限・上限）とどれだけ合うか（0〜1）。「頭上」はそれより高いぶんには合う。読みが無ければ 1"""
    lo, hi = told[:, 1], np.where(told[:, 2] >= HEIGHT["over"], 9.0, told[:, 2])
    err = np.maximum(lo - y, y - hi)
    return np.where(np.isfinite(lo), np.exp(-.5 * (np.maximum(0, np.nan_to_num(err) - .10) / .08) ** 2), 1.0)


def _capsule(pt, x, z, lo, hi, rad):
    """胴（垂直のカプセル）への食い込み [m]"""
    y = np.clip(pt[..., 1], lo, hi)
    return np.maximum(0, rad - np.sqrt((pt[..., 0] - x) ** 2 + (pt[..., 1] - y) ** 2 + (pt[..., 2] - z) ** 2))


# 相手の体に置いた手の場所: 正面から何度まわった所か（180 = 真後ろ）, 高さ [m], 体の芯からの距離 [m]
SPOT = {"back": (150, 1.22, .22), "waist": (110, 1.08, .22), "neck": (150, 1.46, .14), "shoulder": (110, 1.42, .20), "chest": (20, 1.25, .22)}


def rest_hands(r, S, W, E, link, touch):
    """「背中に手」などと読めた手を、相手の体の表面へ置く。抱えた手は相手の体に隠れて写らず、写真だけだと体の前に浮く"""
    n, reach = len(r["t"]), (UPARM + FOREARM) * .97
    for p in (0, 1):
        o = 1 - p
        for k in (0, 1):
            on = np.array([touch[i][p][k] in SPOT and (link[i, k] < 0 if p == 0 else k not in link[i]) for i in range(n)])
            if not on.any():
                continue
            near = np.where(on)[0][np.abs(np.arange(n)[:, None] - np.where(on)[0][None]).argmin(1)]     # 置く前後のコマは、一番近い「置いている」コマの場所
            T, Q, s = np.zeros((n, 3)), np.zeros((n, 3)), S[:, p, k]
            last = 0
            for i in range(n):
                yaw, c = r["yaw"][i, o], np.array([r["x"][i, o], 0, r["z"][i, o]])
                left = np.array([np.cos(yaw), 0, -np.sin(yaw)])
                lat = (s[i] - c) @ left
                last = np.sign(lat) if not last or abs(lat) > .08 else last                 # 手を回す側。正面に来たときに行き来しない
                deg, y, rad = SPOT[touch[near[i]][p][k]]
                a = np.radians(np.arange(deg, -1, -5))
                pt = c + np.stack([rad * np.sin(yaw + last * a), np.full(len(a), y), rad * np.cos(yaw + last * a)], 1)
                d = np.linalg.norm(pt - s[i], axis=1)
                j = int(np.argmax(d <= reach)) if (d <= reach).any() else int(d.argmin())      # 腕が届く中で一番奥
                T[i] = pt[j]
                Q[i] = (s[i] + pt[j]) / 2 + left * last * .12 - np.array([0, .06, 0])              # 肘は相手の体の外側・少し下
            w = dt._smooth(on.astype(float), .08)[:, None]
            W[:, p, k], E[:, p, k] = W[:, p, k] * (1 - w) + T * w, E[:, p, k] * (1 - w) + Q * w


def arms(r, hands=None, sides=()):
    """[時刻][人][左右] の手首・肘（リグの座標）と、つないだ手。肘と手首の画面上の位置は写真のまま、奥行きを選ぶ"""
    g, n = r["t"], len(r["t"])
    link, hgt, touch = hand_plan(r, hands)
    A, conf = arm_2d(r, link, hgt)
    S = shoulders(r)
    F = np.stack([np.sin(r["yaw"]), np.zeros_like(r["yaw"]), np.cos(r["yaw"])], -1)        # 正面
    L = np.stack([np.cos(r["yaw"]), np.zeros_like(r["yaw"]), -np.sin(r["yaw"])], -1)       # 本人の左
    W2, seenW = A[:, :, :, 1].copy(), conf[:, :, :, 1] > .3
    target = S[:, :, :, :2] + np.nan_to_num(W2)                            # 手首の画面上の位置（世界）
    found = seenW.copy()
    # つないだ手は 1 つの点。見えている方（両方なら平均）に合わせる
    for a in (0, 1):
        i = np.where(link[:, a] >= 0)[0]
        b = link[i, a]
        wm, ww = seenW[i, 0, a] * conf[i, 0, a, 1], seenW[i, 1, b] * conf[i, 1, b, 1]
        pm, pw = target[i, 0, a], target[i, 1, b]
        # 読んだ高さに合わない手首は、骨格が別の所（隠れた腕・反対の手）を拾っている
        wm, ww = wm * fits(pm[:, 1], hgt[i, a]), ww * fits(pw[:, 1], hgt[i, a])
        # 2 人の手首が遠いのに「つないでいる」と読まれたコマは、当てになる方だけを使う（同じなら体の真ん中に近い方）
        far = (np.linalg.norm(pm - pw, axis=1) > .25) & (wm > 0) & (ww > 0)
        mid = S[i].mean((1, 2))[:, :2]
        dm, dw = np.linalg.norm(pm - mid, axis=1), np.linalg.norm(pw - mid, axis=1)
        less = np.where(np.abs(wm - ww) > .25, wm < ww, dm > dw)
        wm, ww = np.where(far & less, 0, wm), np.where(far & ~less, 0, ww)
        tot = wm + ww
        q = np.where(tot[:, None] > 0, (pm * wm[:, None] + pw * ww[:, None]) / np.maximum(tot, 1e-6)[:, None], np.nan)
        none = tot < .03                                                  # どちらも見えない: 2 人の肩の間、読んだ高さ
        q[none, 0] = mid[none, 0]
        q[none, 1] = np.where(np.isfinite(hgt[i[none], a, 0]), hgt[i[none], a, 0], 1.15)
        told = hgt[i, a, 0]                                                # 「頭上」と読んだ瞬間は頭より上（一瞬だけ上がる手は、均すと低くなる）
        q[:, 1] = np.where(np.nan_to_num(told) > 1.55, np.maximum(q[:, 1], np.nan_to_num(told) - .02), q[:, 1])
        for p, k, pt in ((0, a, pm), (1, b, pw)):                         # 手首が別の所を拾ったコマは、その腕の肘も使わない
            conf[i, p, k, 0] *= np.linalg.norm(pt - q, axis=1) < .22
        target[i, 0, a], target[i, 1, b] = q, q
        found[i, 0, a], found[i, 1, b] = ~none, ~none
        seenW[i, 0, a], seenW[i, 1, b] = True, True
    r["front"] = front_at_passes(r, sides)
    depth(r, S, target, found, link, touch)
    # 奥行きの候補: 肘が前 / 後ろ × 手首が前 / 後ろ（カメラから見て）
    SG = np.array(list(itertools.product((1, -1), (1, -1))), float)
    Wc, Ec = np.zeros((n, 2, 2, 4, 3)), np.zeros((n, 2, 2, 4, 3))
    U = np.zeros((n, 2, 2, 4))
    for p in (0, 1):
        for k in (0, 1):
            s, sg = S[:, p, k], (1, -1)[k]
            rel = target[:, p, k] - s[:, :2]
            e2 = np.where(conf[:, p, k, 0, None] > .3, np.nan_to_num(A[:, p, k, 0]), np.nan)
            # 肘が見えないとき: 肩と手首の間で、少し下・外
            guess = rel * .5 + np.stack([sg * .05 * L[:, p, 0], np.full(n, -.10)], 1)
            e2 = np.where(np.isfinite(e2), e2, guess)
            le = np.linalg.norm(e2, axis=1)
            e2 = e2 * np.minimum(1, UPARM * .995 / np.maximum(le, 1e-6))[:, None]
            f2 = rel - e2
            lf = np.linalg.norm(f2, axis=1)
            f2 = f2 * np.minimum(1, FOREARM * .995 / np.maximum(lf, 1e-6))[:, None]
            ze, zf = np.sqrt(np.maximum(UPARM ** 2 - (e2 ** 2).sum(1), 0)), np.sqrt(np.maximum(FOREARM ** 2 - (f2 ** 2).sum(1), 0))
            free = ~seenW[:, p, k]
            # つないでいない・見えない手: 体の前、みぞおちの高さ
            rest = s + np.stack([sg * L[:, p] * .05 + F[:, p] * .26 + np.array([0, -.24, 0])], 0)[0]
            resteb = s + sg * L[:, p] * .07 - F[:, p] * .02 + np.array([0, -.27, 0])
            for c, (a, b) in enumerate(SG):
                E = s + np.stack([e2[:, 0], e2[:, 1], a * ze], 1)
                W = E + np.stack([f2[:, 0], f2[:, 1], b * zf], 1)
                E, W = np.where(free[:, None], resteb, E), np.where(free[:, None], rest, W)
                Ec[:, p, k, c], Wc[:, p, k, c] = E, W
                u = np.zeros(n)
                for o in (0, 1):                                           # 2 人の胴に刺さらない
                    lo, hi = HIP_Y[o] - .05, HIP_Y[o] + SHO_DY
                    rad = TORSO_R + .05
                    u += 60 * _capsule(W, r["x"][:, o], r["z"][:, o], lo, hi, rad)
                    u += 40 * _capsule((E + W) / 2, r["x"][:, o], r["z"][:, o], lo, hi, rad)
                    u += 40 * _capsule(E, r["x"][:, o], r["z"][:, o], lo, hi, rad)
                    u += 30 * _capsule(s + (E - s) * .65, r["x"][:, o], r["z"][:, o], lo, hi - .06, rad)
                body = np.stack([r["x"][:, p], np.zeros(n), r["z"][:, p]], 1)
                u += 6 * np.maximum(0, -.05 - ((W - body) * F[:, p]).sum(1))           # 手は体の前にあるのが普通
                u += 5 * np.maximum(0, -.16 - ((E - s) * F[:, p]).sum(1))              # 肘は後ろへ引きすぎない
                U[:, p, k, c] = u
    # 4 本の腕をまとめて、全コマを通して一番つじつまの合う組み合わせ
    ax = [(0, 0), (0, 1), (1, 0), (1, 1)]
    D, back = None, []
    for i in range(n):
        cur = sum(U[i, p, k].reshape([4 if a == j else 1 for a in range(4)]) for j, (p, k) in enumerate(ax))
        for a in (0, 1):
            if link[i, a] >= 0:
                j = 2 + link[i, a]
                z = np.abs(Wc[i, 0, a, :, 2][:, None] - Wc[i, 1, link[i, a], :, 2][None])
                cur = cur + (8 * np.minimum(z, .5)).reshape([4 if q in (a, j) else 1 for q in range(4)])
        if D is None:
            D = cur
            continue
        ptr = []
        for j, (p, k) in enumerate(ax):                                    # 前のコマから飛ばない
            tr = 7 * np.minimum(np.linalg.norm(Wc[i, p, k][None] - Wc[i - 1, p, k][:, None], axis=2), .6) \
                + 4 * np.minimum(np.linalg.norm(Ec[i, p, k][None] - Ec[i - 1, p, k][:, None], axis=2), .6)
            m = np.moveaxis(D, j, 0)[:, None] + tr.reshape(4, 4, 1, 1, 1)
            ptr.append(np.moveaxis(m.argmin(0), 0, j))
            D = np.moveaxis(m.min(0), 0, j)
        D = D + cur
        back.append(ptr)
    st = np.unravel_index(int(np.argmin(D)), D.shape)
    pick = np.zeros((n, 4), int)
    for i in range(n - 1, -1, -1):
        pick[i] = st
        if i:
            s = list(st)
            for j in (3, 2, 1, 0):                                         # 足した順の逆にたどる
                s[j] = int(back[i - 1][j][tuple(s)])
            st = tuple(s)
    W, E = np.zeros((n, 2, 2, 3)), np.zeros((n, 2, 2, 3))
    for j, (p, k) in enumerate(ax):
        W[:, p, k], E[:, p, k] = Wc[np.arange(n), p, k, pick[:, j]], Ec[np.arange(n), p, k, pick[:, j]]
    for a in (0, 1):                                                       # つないだ手は同じ点
        i = np.where(link[:, a] >= 0)[0]
        mid = (W[i, 0, a] + W[i, 1, link[i, a]]) / 2
        W[i, 0, a], W[i, 1, link[i, a]] = mid, mid
    rest_hands(r, S, W, E, link, touch)
    for p in (0, 1):
        for k in (0, 1):
            for q in (0, 1, 2):
                W[:, p, k, q], E[:, p, k, q] = dt._smooth(W[:, p, k, q], .05), dt._smooth(E[:, p, k, q], .05)
    W, E = dance_solid.solid(r["x"], r["z"], r["yaw"], HIP_Y, S, W, E, link, dt.FPS)      # 頭や胴に刺さった腕を外へ出す
    return W, E, link, touch, conf


def score(npz, tracks, count1=None, period=None, use=None, hands=None, hints=None, sides=(), told=None):
    r = dt.track(npz, tracks, use, hints, told)
    W, E, link, touch, conf = arms(r, hands, sides)
    rd = lambda v, n=3: np.round(np.asarray(v, float), n).tolist()        # noqa: E731
    F, who = df.feet(r, count1, period), []
    for p in (0, 1):
        who.append({"foot": [rd(F[:, p, f]) for f in (0, 1)], "hipY": HIP_Y[p], "x": rd(r["x"][:, p]), "z": rd(r["z"][:, p]), "yaw": rd(np.degrees(r["yaw"][:, p]), 1), "head": rd(np.degrees(r["head"][:, p]), 1),
                    "wrist": [rd(W[:, p, k]) for k in (0, 1)], "elbow": [rd(E[:, p, k]) for k in (0, 1)]})
    links, i, n = [], 0, len(r["t"])
    while i < n:
        j = i
        key = (tuple(link[i]), json.dumps(touch[i]))
        while j + 1 < n and (tuple(link[j + 1]), json.dumps(touch[j + 1])) == key:
            j += 1
        links.append({"t0": round(float(r["t"][i] - r["t"][0]), 3), "t1": round(float(r["t"][min(j + 1, n - 1)] - r["t"][0]), 3),
                      "link": ["LR"[a] + "LR"[link[i, a]] for a in (0, 1) if link[i, a] >= 0],
                      "touch": ["mw"[p] + "LR"[k] + ">" + touch[i][p][k] for p in (0, 1) for k in (0, 1) if touch[i][p][k]]})
        i = j + 1
    st = steps(r, count1, period) if count1 is not None and period else []
    return {"version": 1, "from": round(float(r["t"][0]), 3), "to": round(float(r["t"][-1]), 3), "fps": dt.FPS,
            "count1": count1, "period8": period, **({"parts": cl.dump(count1, period)} if getattr(count1, "parts", ()) else {}), "leader": who[0], "follower": who[1], "hands": links,
            "steps": [[round(t - float(r["t"][0]), 3), p, f, round(x, 3), round(z, 3), c] for t, p, f, x, z, c in st]}, r


if __name__ == "__main__":
    warnings.simplefilter("ignore")
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = dict(x[2:].split("=", 1) for x in sys.argv[1:] if x.startswith("--"))
    hd = json.load(open(o["hands"], encoding="utf-8"))["hands"] if o.get("hands") else None
    use = (float(o["from"]), float(o["to"])) if "from" in o and "to" in o else None
    s, _ = score(a[0], a[1], *(float(o[k]) if k in o else None for k in ("count1", "period")), use, hd)
    with open(a[2], "w", encoding="utf-8") as fh:
        json.dump(s, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"譜面: {s['from']}〜{s['to']} 秒, {len(s['leader']['x'])} コマ, 足 {len(s['steps'])} 歩, 手の区間 {len(s['hands'])}, {os.path.getsize(a[2]) // 1024} KB")

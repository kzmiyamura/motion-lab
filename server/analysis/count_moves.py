#!/usr/bin/env python3
"""
無音の動画で「何をしているか」を時刻にする（サルサ On2 のカウント用）。

- 使える区間   : 一時停止・ループで先頭に戻った後は捨てる（映像から決めた区間 scene.py があればそれを使う）
- turns        : 女性が回り始めた時刻（肩の左右の見え方が素早く入れ替わり続ける所の頭）
- passes       : 2 人の左右が入れ替わった時刻（女性が通る）
- swaying      : 組んだまま、ターンも通過もしばらく無い所。ステップを踏んでいるとは限らないので足の証拠に使わない

保存済みのレポート・サイトには何も書かない。
"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import foot_signal as fs   # noqa: E402

DT = 1 / 30
FLIP_STEP = 0.55        # 肩の見え方（−0.7〜0.7 くらい）が FLIP_WIN 秒でこれだけ変われば「素早い入れ替わり」
FLIP_WIN = 0.24
FLIP_JOIN = 0.62        # 入れ替わりの間がこれ以内なら同じターンの続き
PASS_SIDE = 0.12        # 左右が入れ替わったとみなす、前後の腰の差（身長比）
SWAY_SEP = 0.42         # 組んでいるとみなす腰の距離（身長比）
SWAY_MIN = 2.6          # これより長く何も起きない（秒）


def _face(q):
    return (q[5, 0] - q[6, 0]) / max(1.0, fs._torso_len(q)) if min(q[5, 2], q[6, 2]) >= 0.3 else np.nan


def _fill(t, x, g, gap=0.3):
    ok = np.isfinite(x)
    y = np.full(len(g), np.nan)
    if ok.sum() < 2:
        return y
    tt, xx = t[ok], x[ok]
    y = np.interp(g, tt, xx, left=np.nan, right=np.nan)
    j = np.searchsorted(tt, g)
    lo, hi = np.clip(j - 1, 0, len(tt) - 1), np.clip(j, 0, len(tt) - 1)
    y[(tt[hi] - tt[lo]) > gap] = np.nan
    return y


def _med(x, n=3):
    """1 コマだけの飛びを消す"""
    p = np.pad(x, n // 2, mode="edge")
    return np.nanmedian(np.lib.stride_tricks.sliding_window_view(p, n), axis=1)


def usable(T, K, asg, size):
    """(from, to): 頭の一時停止と、先頭に戻った後を除く"""
    P = np.full((len(T), 2, 17, 2), np.nan)
    for p in (0, 1):
        m = asg[:, p] >= 0
        P[m, p] = K[np.arange(len(T))[m], asg[m, p], :, :2]
    P /= size[1]
    mv = np.nanmedian(np.abs(np.diff(P, axis=0)).reshape(len(T) - 1, -1), axis=1)
    a = 0
    n = int(0.3 / np.median(np.diff(T)))
    still = np.array([np.nanmedian(mv[i:i + n]) < 4e-4 for i in range(len(mv) - n)])
    # 頭から続く一時停止だけを除く。3 秒以内の最後の止まりまで捨てると、踊り手が一瞬止まっただけで最初の技が消える（116859cb）
    i = int(np.argmax(still)) if still.any() and T[int(np.argmax(still))] - T[0] < 0.5 else len(still)
    while i < len(still) and still[i]:
        a = i + n
        i += 1
    b = len(T)
    ref = [i for i in range(a, len(T)) if T[i] < T[a] + 1.5]
    for i in range(len(T)):
        if T[i] < max(8.0, T[-1] * .5) or i + n >= len(T):
            continue
        for r in ref[::3]:
            d = np.nanmedian(np.abs(P[i:i + n] - P[r:r + n]).reshape(n, -1), axis=1)
            if np.isfinite(d).sum() > n * .7 and np.nanmedian(d) < 0.004:
                return float(T[a]), float(T[i] - (T[r] - T[a]))
    return float(T[a]), float(T[b - 1])


def moves(npz, tracks, use=None):
    """use: 踊りの区間 (から, まで)。映像から決めたもの（scene.py）。無ければ骨格の動きから推す"""
    z = dict(np.load(npz))
    lp, tr, _ = fs.load_tracks(tracks, z["size"])
    lp = lp if lp in (0, 1) else 0
    asg = fs.assign(z, tr, lp)
    T, K = z["t"], z["kps"].astype(float)
    lo, hi = (max(use[0], float(T[0])), min(use[1], float(T[-1]))) if use else usable(T, K, asg, z["size"])
    f, hx = np.full(len(T), np.nan), np.full((len(T), 2), np.nan)
    H = np.full((len(T), 2), np.nan)
    for i in range(len(T)):
        for p in (0, 1):
            if asg[i, p] < 0:
                continue
            q = K[i, asg[i, p]]
            hx[i, p] = q[[11, 12], 0].mean()
            H[i, p] = np.ptp(q[[0, 15, 16], 1])
            if p == 1:
                f[i] = _face(q)
    unit = np.nanmedian(H)
    g = np.arange(lo, hi, DT)
    face = _med(_fill(T, _med(f), g))
    d = _fill(T, (hx[:, 1] - hx[:, 0]) / unit, g, gap=1.2)
    # --- 回る: 素早い入れ替わりを拾い、つながっているものを 1 つにまとめる
    n = int(round(FLIP_WIN / DT))
    dv = np.abs(face[n:] - face[:-n])
    tm = g[:-n] + FLIP_WIN / 2
    fl, i = [], 0
    while i < len(dv):
        if np.isfinite(dv[i]) and dv[i] >= FLIP_STEP:
            j = i
            while j + 1 < len(dv) and np.isfinite(dv[j + 1]) and dv[j + 1] >= FLIP_STEP and \
                    np.sign(face[j + 1 + n] - face[j + 1]) == np.sign(face[i + n] - face[i]):
                j += 1
            k = i + int(np.argmax(dv[i:j + 1]))
            fl.append(float(tm[k]))
            i = j + 1
        else:
            i += 1
    groups = []
    for t in fl:
        if groups and t - groups[-1][-1] <= FLIP_JOIN:
            groups[-1].append(t)
        else:
            groups.append([t])
    turns = [(x[0] - 0.08, x[-1] + 0.08, len(x)) for x in groups if len(x) >= 2]
    # --- 通る: 差の符号が変わり、前後 0.3〜0.9 秒でも逆のまま
    passes = []
    ok = np.isfinite(d)
    gi, di = g[ok], d[ok]
    for k in np.where(np.sign(di[1:]) != np.sign(di[:-1]))[0]:
        t = (gi[k] + gi[k + 1]) / 2
        bf = di[(gi > t - .9) & (gi < t - .3)]
        af = di[(gi > t + .3) & (gi < t + .9)]
        if len(bf) < 4 or len(af) < 4:
            continue
        b, a = np.median(bf), np.median(af)
        if np.sign(a) == -np.sign(b) and min(abs(a), abs(b)) >= PASS_SIDE and not (passes and t - passes[-1] < .8):
            passes.append(float(t))
    # --- 揺れているだけかもしれない所
    sway, ev = [], sorted([lo] + [x for a, b, _ in turns for x in (a, b)] + passes + [hi])
    for a, b in zip(ev, ev[1:]):
        if b - a >= SWAY_MIN and not any(x - .01 <= a and b <= y + .01 for x, y, _ in turns):
            s = np.abs(d[(g >= a) & (g < b)])
            if np.isfinite(s).any() and np.nanmedian(s) < SWAY_SEP:
                sway.append((float(a), float(b)))
    return {"use": (lo, hi), "turns": turns, "passes": passes, "flips": fl, "sway": sway, "asg": asg, "T": T, "K": K, "size": z["size"],
            "apart": (g, np.abs(d)),   # 2 人の腰の離れ（画面の横・身長比）
            "sepGaps": [(float(a), float(b), float(np.nanmedian(np.abs(d[(g >= a) & (g < b)])))) for a, b in zip(ev, ev[1:]) if b - a > 1.8]}

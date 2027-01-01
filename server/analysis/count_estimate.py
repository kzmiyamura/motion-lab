#!/usr/bin/env python3
"""
無音の動画から On2 の「1」を出す。別々の 3 つの手がかりを合わせて 1 つに決め、3 つとも支えているときだけ数字を出す。

- 足    : 左右の足の着地。男の左 1 3 6 / 右 2 5 7、女はその逆。1 と 5 は早めに踏むので一歩がほぼ等間隔になり、
          足だけだと約 2.7 拍ずれた答え（6 を 1 と読む等）とほとんど区別がつかない
- 技    : 女性が通る・回り始める → 2 の近く。回っている途中 → 2〜3 を中心に広く（1・2・3 で回す）
- 離れ  : 2 人の間は 6 のオープンブレイクのころにいちばん開く（合格した 8 本では山が 5.7〜6.6 拍にそろった）
- 合格  : judge() の 1 か所。違えば status = "unknown" で数字を出さない
          （20 本で合格 8 本。正解の分かる 4 本は全部合っていた。足だけ別の動画に差し替えた偶然の合格は 4.5%）

保存済みのレポート・サイトには何も書かない。Usage: python count_estimate.py <foot.npz> <tracks.json> [--flip] [--use=から,まで]
"""
import json
import os
import sys
import warnings

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_moves as cm    # noqa: E402
import foot_signal as fs    # noqa: E402

warnings.filterwarnings("ignore")
np.seterr(all="ignore")
P_MIN, P_MAX = 8 * 60 / 250, 8 * 60 / 150
NPH, BINS = 64, 256     # 「1」の位置の刻み（1 周を 64 分割 = 1/8 拍）、手がかりを畳む刻み
W_MOVE, W_FLIP, W_FOOT, W_APART = 1.0, 0.5, 2.25, 0.6
EARLY = 0.7             # 拍。1 と 5 は早めに踏む（6-7-1 休 2-3-5 休 に見える）
LEFT, RIGHT = (1 - EARLY, 3, 6), (2, 5 - EARLY, 7)
APART_AT = 6.2          # 拍。2 人がいちばん離れる所
TREND = 2.6             # 秒。離れ具合から、前後この長さの平均（カメラの寄り引き・立ち位置）を引く
MIN_FEET, MIN_MOVE = 0.95, 0.8   # 決めた答えでの点が、足だけ・技だけの最高点のこの割合以上
OFF_FEET, OFF_MOVE, OFF_APART, OFF_HALF = 0.4, 1.0, 0.75, 0.6   # 拍。その手がかりだけで見た山とのずれの上限
MIN_MOVES = 5


def landings(g, v):
    out, i, med = [], 1, np.nanmedian(v)
    while i < len(v) - 1:
        if np.isfinite(v[i]) and v[i] > 1.2 * med and v[i] >= v[i - 1] and v[i] > v[i + 1]:
            pk, j = v[i], i
            while j < len(v) - 1 and np.isfinite(v[j]) and v[j] > .45 * pk:
                pk = max(pk, v[j])
                j += 1
            if np.isfinite(v[j]) and j - i < 24:
                out.append((g[j], min(pk / med, 5)))
            i = j + 1
        else:
            i += 1
    return out


def _wrap(b):
    return (b + 4) % 8 - 4


def _k(c, at, w):
    return np.exp(-.5 * (_wrap(c - at) / w) ** 2)


PH = np.arange(NPH) / NPH * 8                                          # 区間の中ほどから見た「1」の位置（拍）
_C = (np.arange(BINS)[:, None] + .5) / BINS * 8 - PH[None] + 1         # 手がかりの落ちた所は、その「1」だと何拍目か
T_MOVE = _k(_C, 2.0, 1.1)
T_FLIP = np.cos(2 * np.pi * (_C - 2.7) / 8) * .5 + .5
T_FOOT = sum(_k(_C, x, .35) for x in LEFT) - sum(_k(_C, x, .35) for x in RIGHT)


def evidence(npz, tracks, flip=False, use=None):
    """[(種類, 時刻, 重み)]。種類 0=通る 1=回り始め 2=回転の途中 3=左足型の着地 4=右足型の着地（男の左・女の右 = 左足型）"""
    m = cm.moves(npz, tracks, use)
    sig = fs.build(npz, tracks, flip=flip)
    lo, hi = m["use"]
    e = [(0, t, 1) for t in m["passes"]] + [(1, a, 1) for a, _, _ in m["turns"]] + [(2, t, 1) for t in m["flips"]]
    for p in (0, 1):
        for f in (0, 1):
            for t, w in landings(sig["g"], sig["speed"][p][f]):
                if lo <= t < hi and not any(a <= t < b for a, b in m["sway"]):   # 揺れているだけかもしれない所は使わない
                    e.append((3 if p == f else 4, t, w))
    return np.array(e, float).reshape(-1, 3), m


def periods(span):
    """試す 1 周の長さ。長い動画ほど細かく刻む（端で 0.1 拍ずれない刻み）"""
    return np.linspace(P_MIN, P_MAX, int(np.ceil((P_MAX - P_MIN) / min(.008, .16 / span))))


def _hist(t, w, P):
    i = ((t[None] / P[:, None]) % 1 * BINS).astype(int) % BINS + np.arange(len(P))[:, None] * BINS
    return np.bincount(i.ravel(), np.broadcast_to(w, i.shape).ravel(), len(P) * BINS).reshape(len(P), BINS)


def feet_score(e, P):
    """足だけの点 [周期, 位相]"""
    a = e[e[:, 0] > 2]
    return W_FOOT / max(a[:, 2].sum(), 1e-9) * _hist(a[:, 1], np.where(a[:, 0] == 3, a[:, 2], -a[:, 2]), P) @ T_FOOT


def move_score(e, P):
    """技だけの点 [周期, 位相]"""
    out = np.zeros((len(P), NPH))
    for sel, g, T in ((e[:, 0] < 2, W_MOVE, T_MOVE), (e[:, 0] == 2, W_FLIP, T_FLIP)):
        if sel.any():
            out += g / sel.sum() * _hist(e[sel, 1], np.ones(sel.sum()), P) @ T
    return out


def apart_score(t, y, P):
    """離れ具合だけの点 [周期, 位相]。APART_AT 拍で最大になる波との合い方（-1〜1）"""
    ok = np.isfinite(y)
    t, y = t[ok], y[ok]
    if len(t) < 60:
        return np.zeros((len(P), NPH))
    y = np.clip(y, *np.percentile(y, (5, 95)))
    c = np.concatenate([[0], np.cumsum(y)])
    a, b = np.searchsorted(t, t - TREND), np.searchsorted(t, t + TREND)
    y = y - (c[b] - c[a]) / (b - a)
    w = np.concatenate([np.exp(2j * np.pi * t[None] / q[:, None]) @ y for q in np.array_split(P, len(P) // 200 + 1)])
    return np.real((w / len(t) / max(y.std(), 1e-9) * np.sqrt(2))[:, None] * np.exp(2j * np.pi * (1 - APART_AT - PH[None]) / 8))


def judge(e, F, M, A, P, span):
    """3 つの点を足して 1 つに決め、それぞれがその答えを支えているかを見る。e の時刻は区間の中ほどから"""
    J = F + M + W_APART * A
    ip, ih = np.unravel_index(J.argmax(), J.shape)
    near = np.abs(P / P[ip] - 1) <= min(.012, .2 * P[ip] / span)
    far = np.abs(_wrap(PH - PH[ih]))
    r = {"per": float(P[ip]), "beat": float(PH[ih]), "halves": None}
    for name, X in (("feet", F), ("moves", M)):
        top = np.where(far <= 1.5, X[near].max(0), -np.inf).argmax()   # 答えの近くの山
        r[name] = (float(X[ip, ih] / max(X.max(), 1e-9)), float(_wrap(PH[top] - PH[ih])))
    r["apart"] = float(_wrap(PH[A[ip].argmax()] - PH[ih])) if A.any() else 4.0   # 決めた 1 周の長さで折り返した波の山のずれ
    k, t = e[:, 0], e[:, 1]
    c = np.median(t[k > 2]) if (k > 2).any() else 0
    parts = [e[t < c], e[t >= c]]
    if all((x[:, 0] <= 2).sum() >= 2 and (x[:, 0] > 2).sum() >= 10 for x in parts):   # 前半だけ・後半だけでも同じ「1」か
        r["halves"] = [float(_wrap(PH[(feet_score(x, P[[ip]]) + move_score(x, P[[ip]]))[0].argmax()] - PH[ih])) for x in parts]
    r["ok"] = bool(r["feet"][0] >= MIN_FEET and abs(r["feet"][1]) <= OFF_FEET
                   and r["moves"][0] >= MIN_MOVE and abs(r["moves"][1]) <= OFF_MOVE and abs(r["apart"]) <= OFF_APART
                   and r["halves"] is not None and max(map(abs, r["halves"])) <= OFF_HALF
                   and (k < 2).sum() >= MIN_MOVES)
    return r


def estimate(npz, tracks, flip=False, use=None):
    e, m = evidence(npz, tracks, flip, use)
    lo, hi = m["use"]
    mid, span = (lo + hi) / 2, hi - lo
    e[:, 1] -= mid
    P = periods(span)
    r = judge(e, feet_score(e, P), move_score(e, P), apart_score(m["apart"][0] - mid, m["apart"][1], P), P, span)
    one = mid + r["beat"] / 8 * r["per"]
    first = round(float(one - np.floor((one - lo) / r["per"]) * r["per"]), 2)
    return {"status": "ok" if r["ok"] else "unknown", "count1Sec": first if r["ok"] else None,
            "period8Sec": round(r["per"], 4) if r["ok"] else None, "moves": int((e[:, 0] < 2).sum()),
            "agree": {"feet": [round(x, 2) for x in r["feet"]], "moves": [round(x, 2) for x in r["moves"]], "apart": round(r["apart"], 1),
                      "halves": r["halves"] and [round(x, 1) for x in r["halves"]]},
            "_guess": {"count1Sec": first, "period8Sec": round(r["per"], 4)},
            "use": [round(x, 2) for x in m["use"]], "sway": [[round(y, 1) for y in x] for x in m["sway"]]}


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    u = next((x[6:].split(",") for x in sys.argv[1:] if x.startswith("--use=")), None)
    print(json.dumps(estimate(a[0], a[1], flip="--flip" in sys.argv, use=u and (float(u[0]), float(u[1]))), ensure_ascii=False))

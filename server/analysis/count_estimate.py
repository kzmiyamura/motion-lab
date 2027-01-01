#!/usr/bin/env python3
"""
動画から On2 の「1」を出す（音は無くてよい）。人が頭の中で数え続けるのと同じやり方をする:
8 カウントの長さはほぼ一定のまま数え続け、手がかりが来るたびに少しずつ合わせ直す。

手がかりと、それがカウントのどこに出るか（正解の分かる動画から学んだ形 = count_model.json。作り方は count_learn.py）:
- step   : どちらの足が動いているか。男の左・女の右は 1 3 6 の直前、男の右・女の左は 2 5 7 の直前（1 と 5 は早めに踏む）
- left / right : 足の着地の瞬間
- turn2  : 女性の回る速さ。2〜4 で速く、6 で止まる
- pass / start / flip : 女性が通る・回り始める・回っている途中（2 の近く。オープンブレイクからの逆 CBL は 8 で通る）
- apart  : 2 人の離れ。6 のオープンブレイクでいちばん開き、2 で近い
- walk2 / low1 / top1 / hip1 / hip2 : 女性の歩く速さ、男の低い方・高い方の手の高さ、男・女の腰の上下

数字を出してよいかは、答えの良さを、同じ動画を 3 秒ずつに切って並べ替えた偽物と比べて決める（拍のつながりが無くても出る
「それらしさ」を差し引く）。足りなければ status = "unknown" で数字を出さない。

保存済みのレポート・サイトには何も書かない。Usage: python count_estimate.py <foot.npz> <tracks.json> [--use=から,まで] [--tempo=8カウントの秒]
"""
import functools
import json
import os
import sys
import warnings

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import count_moves as cm    # noqa: E402
import foot_signal as fs    # noqa: E402

warnings.filterwarnings("ignore")
np.seterr(all="ignore")
NB = 96                                     # 1 周（8 カウント）を分ける数
BC = (np.arange(NB) + .5) / NB * 8          # 升の真ん中。0 = カウント 1
FPS = 12                                    # 数えるときの刻み
P_MIN, P_MAX = 1.92, 3.2                    # 8 カウントの秒（250〜150 BPM）
TEMPO, TEMPO_W = 2.63, .07                  # サルサのふだんの速さ（8 カウントの秒）と、その幅（対数）
EVENTS = ("pass", "start", "flip", "left", "right")
WEIGHT = {"left": .5, "right": .5, "flip": .5, "step": 2.0}     # 手がかりの効かせ方（書いていないものは 1）
SCALE = .45                                 # 手がかりどうしは独立ではないので、全体を弱めて読む
DRIFT = .10                                 # 1 周あたりに合わせ直してよい幅（拍）
JUMP = 2e-4                                 # 数え直し（映像の切れ目など）が起きる割合（1 コマあたり）
FAKES, BLOCK = 12, 3.0                      # 偽物の数と、並べ替える長さ（秒）
PART_MIN, HALF_BEATS, HALF_TOL = 10.0, 4, .8     # 途中で 4 拍足した動画: 前後それぞれの最短の秒・足した拍・その誤差
MIN_SIGMA, MIN_SURE, MIN_LOW, MAX_BEND = 2.5, .85, .70, .5      # 合格: 偽物より何倍よいか・自信の平均・自信の低い方・一定の速さからのずれ（拍）


def wrap(b):
    return (b + 4) % 8 - 4


def box(x, n):
    """前後 n コマの平均（見えない所は除く）"""
    k = np.ones(max(1, int(n)))
    w = np.convolve(np.isfinite(x).astype(float), k, "same")
    return np.convolve(np.nan_to_num(x), k, "same") / np.maximum(w, 1e-9)


# --- 手がかり ---------------------------------------------------------------

def landings(g, v):
    """足の速さ v から、着地の [(時刻, 強さ)]"""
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


def _even(t, y, trend):
    """前後あわせて trend 秒の平均を引き、散らばりを 1 にそろえる"""
    ok = np.isfinite(y)
    if ok.sum() < 60:
        return None
    y = np.interp(t, t[ok], y[ok])
    y = np.clip(y, *np.percentile(y, (3, 97)))
    y = y - box(y, trend / max(np.median(np.diff(t)), 1e-3))
    return (t, np.clip(y / y.std(), -2.5, 2.5)) if y.std() > 1e-9 else None


def evidence(npz, tracks, use=None, run=None):
    """→ (瞬間の手がかり {名前: [(時刻, 重み)]}, 続けて見る手がかり {名前: (時刻, 大きさ)}, count_moves の結果)。
    run = dance_track.track の結果（flow_stage が先に作ったもの。無ければここで作る）"""
    m, sig = cm.moves(npz, tracks, use), fs.build(npz, tracks)
    lo, hi = m["use"]
    if run is None:
        import dance_track
        run = dance_track.track(npz, tracks, (lo, hi))
    e = {"pass": [(t, 1) for t in m["passes"]], "start": [(a, 1) for a, _, _ in m["turns"]], "flip": [(t, 1) for t in m["flips"]],
         "left": [], "right": []}
    for p in (0, 1):
        for f in (0, 1):
            e["left" if p == f else "right"] += [(t, w) for t, w in landings(sig["g"], sig["speed"][p][f])
                                                 if lo <= t < hi and not any(a <= t < b for a, b in m["sway"])]   # 揺れているだけかもしれない所は使わない
    # 足: どちらが動いているか（女性は左右が逆なので符号をそろえる）
    s = np.array([[sig["speed"][p][f] for f in (0, 1)] for p in (0, 1)])
    lg = np.log(np.maximum([[box(s[p][f], 3) for f in (0, 1)] for p in (0, 1)], .15 * np.nanmedian(s)))
    on = (sig["g"] >= lo) & (sig["g"] <= hi)
    step = np.nanmean([lg[0, 0] - lg[0, 1], lg[1, 1] - lg[1, 0]], 0)
    # 体: 向き・立ち位置・手と腰の高さ
    g, T, P, M = run["t"], run["_T"], run["_P"], run["pxPerM"]

    def speed(a):
        return np.abs(np.gradient(box(a, 5), g))

    def down(p, *js):      # 画面の下向きの位置 [m]
        q = np.nanmean([np.where(P[:, p, j, 2] > .3, P[:, p, j, 1], np.nan) for j in js], 0)
        ok = np.isfinite(q)
        return np.interp(g, T[ok], q[ok]) / M if ok.sum() > 5 else np.full(len(g), np.nan)
    hands = down(0, 9), down(0, 10)
    w = {"step": (sig["g"][on], step[on], 1.3), "turn2": (g, np.minimum(speed(run["yaw"][:, 1]), 8), 5.2),
         "walk2": (g, np.hypot(speed(run["x"][:, 1]), .6 * speed(run["z"][:, 1])), 5.2),
         "low1": (g, down(0, 5, 6) - np.fmax(*hands), 5.2), "top1": (g, down(0, 5, 6) - np.fmin(*hands), 5.2),
         "hip1": (g, -down(0, 11, 12), 1.0), "hip2": (g, -down(1, 11, 12), 1.0), "apart": (*m["apart"], 5.2)}
    w = {k: _even(*v) for k, v in w.items()}
    return e, {k: v for k, v in w.items() if v}, m


@functools.lru_cache(1)
def model():
    with open(os.path.join(HERE, "count_model.json"), encoding="utf-8") as f:
        return {k: np.array(v, float) for k, v in json.load(f)["shape"].items()}


def loglik(e, w, M, lo, hi):
    """時刻ごと・カウントごとの点 [コマ, NB]。0 = どのカウントでも同じ"""
    n = max(2, int((hi - lo) * FPS))
    L = np.zeros((n, NB))

    def at(t):
        return np.clip(((np.asarray(t) - lo) * FPS).astype(int), 0, n - 1)
    for k in EVENTS:
        if e.get(k):
            t, s = np.array(e[k], float).T
            np.add.at(L, at(t), WEIGHT.get(k, 1) * (s / s.mean())[:, None] * np.log(M[k])[None])
    for k, (t, y) in w.items():
        j = at(t)
        y = np.bincount(j, y, n) / np.maximum(np.bincount(j, minlength=n), 1)
        L += WEIGHT.get(k, 1) / FPS * (y[:, None] * M[k][None] - .5 * M[k][None] ** 2)
    return L * SCALE


# --- 数え続ける -------------------------------------------------------------

def count_on(L, P, full=False):
    """1 周の長さ P[i] ごとに、数え続けたときの確からしさ [len(P)]（0 = カウントの無い動きと同じ）。
    full なら各時刻のカウントの確率 [コマ, len(P), NB] も返す"""
    P = np.asarray(P, float)
    fr = np.fft.rfftfreq(NB)[None] * 2 * np.pi
    go = np.exp(-1j * fr * (NB / (P * FPS))[:, None])                                     # 1 コマで進む
    blur = np.exp(-.5 * (fr * (DRIFT / 8 * NB / np.sqrt(P * FPS))[:, None]) ** 2)         # 合わせ直してよい幅

    def move(a, K):
        return np.maximum(np.fft.irfft(np.fft.rfft(a, axis=1) * K, NB, axis=1), 0)
    top = L.max(1, keepdims=True)
    E = np.exp(L - top)
    a, z, fw = np.full((len(P), NB), 1 / NB), np.zeros(len(P)), []
    for i, x in enumerate(E):
        a = (move(a, go * blur) * (1 - JUMP) + JUMP / NB if i else a) * x
        s = a.sum(1, keepdims=True)
        a, z = a / s, z + np.log(s[:, 0])
        if full:
            fw.append(a)
    z = z + top.sum()
    if not full:
        return z
    b, out = np.ones((len(P), NB)), np.array(fw)
    for i in range(len(E) - 2, -1, -1):
        b = move(b * E[i + 1], np.conj(go) * blur)
        b = b * (1 - JUMP) + JUMP * b.mean(1, keepdims=True)
        b /= b.sum(1, keepdims=True)
        out[i] = fw[i] * b
        out[i] /= out[i].sum(1, keepdims=True)
    return z, out


def tempos(span, tempo=None):
    """試す 1 周の長さと、その前もっての見込み（対数）。音のテンポが分かっていれば、その近くだけ"""
    if tempo:
        P = tempo * np.exp(np.linspace(-.012, .012, 13))
        return P, -.5 * (np.log(P / tempo) / .004) ** 2
    P = np.exp(np.arange(np.log(P_MIN), np.log(P_MAX), min(.004, .15 / span)))
    return P, -.5 * (np.log(P / TEMPO) / TEMPO_W) ** 2


def fakes(L, P, prior, n=FAKES):
    """拍のつながりを壊した偽物での確からしさ。動画を BLOCK 秒ずつに切って並べ替える"""
    rng, b, out = np.random.default_rng(0), int(BLOCK * FPS), []
    for _ in range(n):
        x = np.roll(L, int(rng.integers(len(L))), 0)
        part = [x[i:i + b] for i in range(0, len(x), b)]
        out.append((count_on(np.concatenate([part[i] for i in rng.permutation(len(part))]), P) + prior).max())
    return np.array(out)


def straight(t, beat, lo):
    """時刻ごとのカウント beat（0 = 1）に、速さ一定の線を当てる → (最初の 1 の時刻, 1 周の秒, 線からのずれの最大 [拍])"""
    u = np.unwrap(beat / 8 * 2 * np.pi) / (2 * np.pi)
    ok = np.ones(len(t), bool)
    for _ in range(6):
        a, b = np.polyfit(t[ok], u[ok], 1)
        d = u - (a * t + b)
        d = d - np.median(d)
        ok = np.abs(d) < max(.06, 2 * np.median(np.abs(d)))
    one = -b / a
    return one - np.floor((one - lo) * a) / a, 1 / a, float(np.abs(d[ok]).max() * 8) if ok.mean() > .9 else 8.0


def solve(L, lo, span, tempo=None):
    """→ dict: one, per（最初の 1 の時刻と 1 周の秒）, sure, low（自信）, bend, sigma（偽物より何倍よいか）"""
    P, prior = tempos(span, tempo)
    z = count_on(L, P) + prior
    if tempo:      # 音のテンポと踊りが合わない（後から別の曲を付けた等）なら、音は使わない
        P2, prior2 = tempos(span)
        z2 = count_on(L, P2) + prior2
        if z2.max() > z.max() + 5:
            P, prior, z = P2, prior2, z2
    pp = np.exp(z - z.max())
    ix = np.argsort(-pp)[:8]
    ix = ix[pp[ix] > .01 * pp.sum()]
    post = (count_on(L, P[ix], full=True)[1] * (pp[ix] / pp[ix].sum())[None, :, None]).sum(1)      # 1 周の長さの迷いも混ぜる
    beat = (np.angle(post @ np.exp(2j * np.pi * BC / 8)) / (2 * np.pi) * 8) % 8
    sure = (post * (np.abs(wrap(BC[None] - beat[:, None])) <= .75)).sum(1)
    one, per, bend = straight(lo + (np.arange(len(L)) + .5) / FPS, beat, lo)
    f = fakes(L, P, prior)
    return {"_beat": beat, "one": float(one), "per": float(per), "bend": bend, "sure": float(sure.mean()), "low": float(np.percentile(sure, 10)),
            "sigma": float((z.max() - f.mean()) / max(f.std(), .5))}


def passed(r):
    return bool(r["sigma"] >= MIN_SIGMA and r["sure"] >= MIN_SURE and r["low"] >= MIN_LOW and r["bend"] <= MAX_BEND)


def split(L, lo, beat):
    """途中で 4 拍足して踏み直した動画: 前と後ろを別々の線で数える → ([前, 後ろ], 切り替わる時刻) か None。
    時刻ごとのカウント beat に 2 本の線を当てて境目を探し、どちらもそれだけで合格し、ちょうど 4 拍ずれているときだけ認める"""
    t, u = lo + (np.arange(len(L)) + .5) / FPS, np.unwrap(beat / 8 * 2 * np.pi) / (2 * np.pi)
    n, best = int(PART_MIN * FPS), None
    for i in range(n, len(L) - n, 3):
        err = sum(np.abs(u[s] - np.polyval(np.polyfit(t[s], u[s], 1), t[s])).sum() for s in (slice(0, i), slice(i, None)))
        if best is None or err < best[0]:
            best = err, i
    if best is None:
        return None
    i = best[1]
    two = [solve(L[:i], lo, i / FPS), solve(L[i:], float(t[i] - .5 / FPS), (len(L) - i) / FPS)]
    on = lambda r, x: ((x - r["one"]) / r["per"] * 8) % 8                   # noqa: E731
    if not all(passed(r) for r in two) or abs(two[0]["per"] / two[1]["per"] - 1) > .06 or abs(abs(wrap(on(two[1], t[i]) - on(two[0], t[i]))) - HALF_BEATS) > HALF_TOL:
        return None
    like = [L[np.arange(len(L)), np.minimum((on(r, t) / 8 * NB).astype(int), NB - 1)] for r in two]
    five = two[1]["one"] - two[1]["per"] / 2
    cuts = [five + k * two[1]["per"] for k in range(-3, 4) if abs(five + k * two[1]["per"] - t[i]) <= 1.5 * two[1]["per"]]      # 後ろの線は 5 から始める
    cut = max(cuts, key=lambda c: like[0][t < c].sum() + like[1][t >= c].sum())
    return two, float(cut) - .02


def estimate(npz, tracks, use=None, run=None, tempo=None):
    e, w, m = evidence(npz, tracks, use, run)
    lo, hi = m["use"]
    L = loglik(e, w, model(), lo, hi)
    r = solve(L, lo, hi - lo, tempo if tempo and P_MIN <= tempo <= P_MAX else None)
    more = {}
    if not tempo and r["bend"] > MAX_BEND and r["sure"] >= MIN_SURE and r["low"] >= MIN_LOW:      # 1 本で数えた良さ（sigma）は、ずれのある動画では低くて当たり前
        got = split(L, lo, r["_beat"])
        if got:
            r = dict(got[0][0], **{k: min(q[k] for q in got[0]) for k in ("sigma", "sure", "low")})
            more = {"parts": [{"to": to, "count1Sec": round(q["one"], 2), "period8Sec": round(q["per"], 4)} for q, to in zip(got[0], (round(got[1], 2), None))]}
    ok, first, per = passed(r), round(r["one"], 2), round(r["per"], 4)
    return {"status": "ok" if ok else "unknown", "count1Sec": first if ok else None, "period8Sec": per if ok else None,
            "sigma": round(r["sigma"], 1), "sure": round(r["sure"], 2), "sureLow": round(r["low"], 2), "bendBeats": round(r["bend"], 2),
            "moves": len(e["pass"]) + len(e["start"]), "_guess": {"count1Sec": first, "period8Sec": per},
            "use": [round(x, 2) for x in m["use"]], "sway": [[round(y, 1) for y in x] for x in m["sway"]], **more}


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = dict(x[2:].split("=", 1) for x in sys.argv[1:] if x.startswith("--"))
    u = tuple(float(x) for x in o["use"].split(",")) if "use" in o else None
    print(json.dumps(estimate(a[0], a[1], use=u, tempo=float(o["tempo"]) if "tempo" in o else None), ensure_ascii=False))

#!/usr/bin/env python3
"""
foot_extract.py の細かい骨格 → 男女それぞれの足首の位置・速さ（カメラの動きを差し引いたもの）。

- 誰が男で誰が女か: analyze_pair の tracks.json（約 10fps。pid・leaderPid）の胴体の位置に、細かい骨格を合わせる
- カメラの揺れ・パン: コマ間の相似変換を積み上げて、床に対する動きにする。長く積むとずれるので、使うのは
  短い時間の差（速さ・一歩の向き）だけ
- 長さの単位: その人の身長（鼻〜足首の中央値）。画面の大きさ・ズームによらない
"""
import json

import numpy as np

L_ANK, R_ANK = 15, 16
TORSO = (5, 6, 11, 12)
KP_CONF = 0.35
FS = 60.0                 # 揃える時間の刻み
MATCH_MAX = 0.7           # 胴の長さに対する、tracks の人との位置の差の上限
TRACK_GAP = 0.35          # tracks のコマがこれより離れていたら合わせない（秒）
MAX_GAP = 0.18            # 足首が見えない間をつなぐ上限（秒）


def _center(k):
    ok = k[list(TORSO), 2] > 0.2
    return k[list(TORSO), :2][ok].mean(axis=0) if ok.sum() >= 2 else None


def _torso_len(k):
    return float(np.linalg.norm(k[[5, 6], :2].mean(axis=0) - k[[11, 12], :2].mean(axis=0)))


def load_tracks(path, size):
    """tracks.json → (leaderPid, {pid: (t, 胴の中心 px, 胴の長さ px)}, 2 人の生データ)"""
    d = json.load(open(path, encoding="utf-8"))
    out = {0: ([], [], []), 1: ([], [], [])}
    for f in d["frames"]:
        for p in f.get("kept") or []:
            pid = p.get("pid")
            if pid not in out or "kps" not in p:
                continue
            k = np.array(p["kps"], float)
            k[:, 0] *= size[0]
            k[:, 1] *= size[1]
            c = _center(k)
            if c is None:
                continue
            out[pid][0].append(f["t"])
            out[pid][1].append(c)
            out[pid][2].append(max(1.0, _torso_len(k)))
    tr = {pid: (np.array(a), np.array(b).reshape(-1, 2), np.array(c)) for pid, (a, b, c) in out.items()}
    return d.get("leaderPid"), tr, d


def _at(tr, t):
    ts, c, h = tr
    if len(ts) == 0:
        return None
    j = int(np.searchsorted(ts, t))
    lo, hi = max(0, j - 1), min(len(ts) - 1, j)
    if min(abs(ts[lo] - t), abs(ts[hi] - t)) > TRACK_GAP:
        return None
    if hi == lo or ts[hi] - ts[lo] > 2 * TRACK_GAP:
        k = lo if abs(ts[lo] - t) <= abs(ts[hi] - t) else hi
        return c[k], h[k]
    w = (t - ts[lo]) / (ts[hi] - ts[lo])
    w = min(1.0, max(0.0, w))
    return c[lo] * (1 - w) + c[hi] * w, h[lo] * (1 - w) + h[hi] * w


def assign(z, tr, leader):
    """細かいコマごとに [男の番号, 女の番号]（見つからなければ -1）"""
    T, K = z["t"], z["kps"]
    out = np.full((len(T), 2), -1)
    pids = (leader, 1 - leader)
    for i, t in enumerate(T):
        cand = [(n, _center(K[i, n])) for n in range(K.shape[1]) if np.isfinite(K[i, n, 0, 0])]
        cand = [(n, c) for n, c in cand if c is not None]
        ref = [_at(tr[p], t) for p in pids]
        best, pick = 1e9, None
        opts = [(-1, None)] + cand
        for a, ca in opts:
            for b, cb in opts:
                if a >= 0 and a == b:
                    continue
                s = 0.0
                for (n, c), r in (((a, ca), ref[0]), ((b, cb), ref[1])):
                    if n < 0:
                        s += MATCH_MAX
                    elif r is None:
                        s += 9
                    else:
                        d = np.linalg.norm(c - r[0]) / r[1]
                        s += d if d <= MATCH_MAX else 9
                if s < best:
                    best, pick = s, (a, b)
        out[i] = pick
    return out


def camera_world(cam):
    """コマ間の変換 → 各コマの画素を最初のコマの座標に戻す 3x3"""
    W = np.zeros((len(cam), 3, 3))
    acc = np.eye(3)
    for i, m in enumerate(cam):
        M = np.vstack([m, [0, 0, 1]])          # 前のコマ → このコマ
        acc = acc @ np.linalg.inv(M)           # このコマ → 最初のコマ
        W[i] = acc
    return W


def _interp(t, x, ok, g, gap=MAX_GAP):
    """見えたコマ（ok）だけから g の時刻の値。見えない間が gap を超えたら NaN"""
    y = np.full((len(g), x.shape[1]), np.nan)
    if ok.sum() < 2:
        return y
    tt, xx = t[ok], x[ok]
    for c in range(x.shape[1]):
        y[:, c] = np.interp(g, tt, xx[:, c], left=np.nan, right=np.nan)
    j = np.searchsorted(tt, g)
    lo, hi = np.clip(j - 1, 0, len(tt) - 1), np.clip(j, 0, len(tt) - 1)
    y[(tt[hi] - tt[lo]) > gap] = np.nan
    return y


def smooth(x, sec, fs=FS):
    """NaN を飛ばすガウス平滑"""
    s = sec * fs
    r = int(3 * s) + 1
    w = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2)
    ok = np.isfinite(x)
    a = np.convolve(np.where(ok, x, 0.0), w, "same")
    b = np.convolve(ok.astype(float), w, "same")
    return np.where(b > 0.5 * w.sum(), a / np.maximum(b, 1e-9), np.nan)


def build(npz, tracks, flip=False, leader=None):
    """→ dict: g（時刻）, 人ごとの pos[人][足]（床の座標。身長 = 1）, speed, hip, conf, H。人 0 = 男, 1 = 女。足 0 = 左, 1 = 右。
    flip=True は動画を左右反転したのと同じ（座標を裏返し、骨格の左右の名前も入れ替わる）"""
    z = dict(np.load(npz))
    size = z["size"]
    lp, tr, raw = load_tracks(tracks, size)
    if leader is not None:
        lp = leader
    if lp not in (0, 1):
        lp = 0
    asg = assign(z, tr, lp)
    T, K = z["t"], z["kps"].astype(float)
    Wd = camera_world(z["cam"])
    g = np.arange(max(0.0, T[0]), T[-1], 1 / FS)
    out = {"g": g, "pos": [], "speed": [], "hip": [], "H": [], "seen": [], "raw": raw, "leaderPid": lp, "size": size,
           "frac": [float(np.mean(asg[:, 0] >= 0)), float(np.mean(asg[:, 1] >= 0))]}
    for p in range(2):
        k = np.full((len(T), 17, 3), np.nan)
        m = asg[:, p] >= 0
        k[m] = K[np.arange(len(T))[m], asg[m, p]]
        ank = k[:, [L_ANK, R_ANK], 1].max(axis=1)
        vis = np.nanmin(k[:, [0, L_ANK, R_ANK], 2], axis=1) > KP_CONF if m.any() else m
        hh = (ank - k[:, 0, 1])[m & vis]
        H = float(np.median(hh)) if len(hh) >= 10 else float(np.nanmedian(np.where(m, np.nanmax(k[:, :, 1], axis=1) - np.nanmin(k[:, :, 1], axis=1), np.nan)))
        xy1 = np.concatenate([k[:, :, :2], np.ones((len(T), 17, 1))], axis=2)
        w = np.einsum("nij,nkj->nki", Wd, xy1)[:, :, :2] / H
        if flip:
            w[:, :, 0] *= -1
        feet = [R_ANK, L_ANK] if flip else [L_ANK, R_ANK]
        pos, spd = [], []
        for a in feet:
            ok = m & (k[:, a, 2] > KP_CONF)
            q = _interp(T, np.nan_to_num(w[:, a]), ok, g)
            q = np.column_stack([smooth(q[:, 0], 0.03), smooth(q[:, 1], 0.03)])
            v = np.gradient(q, 1 / FS, axis=0)
            pos.append(q)
            spd.append(np.hypot(v[:, 0], v[:, 1]))
        okh = m & (np.nanmin(k[:, [11, 12], 2], axis=1) > 0.3)
        hip = _interp(T, np.nan_to_num(w[:, [11, 12]].mean(axis=1)), okh, g)
        out["pos"].append(pos)
        out["speed"].append(spd)
        out["hip"].append(np.column_stack([smooth(hip[:, 0], 0.04), smooth(hip[:, 1], 0.04)]))
        out["H"].append(H)
        out["seen"].append(float(np.mean(np.isfinite(spd[0]) & np.isfinite(spd[1]))))
    return out

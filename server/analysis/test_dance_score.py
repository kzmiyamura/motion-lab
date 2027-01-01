#!/usr/bin/env python3
"""dance_track（立ち位置・向き・つないだ手の測定）と dance_score（3D の譜面）の確認。作り物の 2 人で（動画は使わない）:
python test_dance_score.py"""
import json
import os
import sys
import tempfile
import warnings

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dance_score as ds       # noqa: E402
import dance_track as dt       # noqa: E402

warnings.simplefilter("ignore")
W, H, M, FLOOR = 1280, 960, 300.0, 820.0           # 画面と、1m の画素数、床の高さ（画素）
ONE, PER, END = 1.0, 2.6, 12.0
rng = np.random.default_rng(3)


def ramp(t, a, b):
    u = np.clip((t - a) / (b - a), 0, 1)
    return u * u * (3 - 2 * u)


def truth(t):
    """(x, z, 向き) を 男・女 の順に。女は 3〜4 秒に左へ 1 回転、6〜7.2 秒に 2 人が場所を入れ替わる（女が手前を通る）"""
    s = ramp(t, 6.0, 7.2)
    bump = np.sin(np.pi * s)
    man = (-.38 + .76 * s, -.22 * bump, np.radians(90 - 180 * s))
    wom = (.38 - .76 * s, .30 * bump, np.radians(-90 + 360 * ramp(t, 3.0, 4.0) + 180 * s))
    return man, wom


def foot(t, who, f):
    """足首の位置。On2 の型で踏み、踏んだ足は床の同じ所に残る（着く前の半拍で次の所へ動く）"""
    beat, lands = PER / 8, []
    for bar in range(-2, 7):
        lands += [ONE + (bar * 8 + k - 1) * beat for k in ds.FOOT_COUNTS[f if who == 0 else 1 - f]]
    lands.sort()
    n = next(i for i, v in enumerate(lands) if v > t)
    def spot(v):                                    # noqa: E306
        x, z, yaw = truth(v + beat / 2)[who]
        lat = .11 if f == 0 else -.11
        return np.array([x + lat * np.cos(yaw), .09, z - lat * np.sin(yaw)])
    u = np.clip(1 - (lands[n] - t) / (beat * .6), 0, 1)
    p = spot(lands[n - 1]) * (1 - u) + spot(lands[n]) * u
    return p + np.array([0, .10 * np.sin(np.pi * u), 0])


def look(t, who):
    """体に対する顔の向き。女は 8〜10 秒だけ顔を 50° カメラの方へ向ける"""
    return np.radians(-50 * (ramp(t, 8.0, 8.3) - ramp(t, 9.7, 10.0))) if who else 0.0


def body(x, z, yaw, t, who):
    """17 点（m）。足は On2 の型で踏む"""
    def at(lat, fwd, y):                            # noqa: E306
        a = yaw + (look(t, who) if y > 1.5 else 0)
        c, s = np.cos(a), np.sin(a)
        return x + lat * c + fwd * s, y, z - lat * s + fwd * c
    feet = [foot(t, who, f) for f in (0, 1)]
    p = [at(0, .12, 1.62), at(.03, .11, 1.65), at(-.03, .11, 1.65), at(.08, .02, 1.63), at(-.08, .02, 1.63),
         at(.19, 0, 1.40), at(-.19, 0, 1.40), at(.24, .02, 1.14), at(-.24, .02, 1.14), at(.30, .14, 1.0), at(-.30, .14, 1.0),
         at(.10, 0, .98), at(-.10, 0, .98), at(.11, .03, .53), at(-.11, .03, .53), feet[0], feet[1]]
    return np.array(p)


def made(dirname):
    """foot.npz と tracks.json。1〜5 秒は男の左手と女の右手がつながる。6.45〜6.7 秒は手前の女に隠れて男が写らない"""
    ts = np.arange(0, END, 1 / 30)
    kps = np.full((len(ts), 6, 17, 3), np.nan)
    frames = []
    for i, t in enumerate(ts):
        px = []
        for who, (x, z, yaw) in enumerate(truth(t)):
            q = body(x, z, yaw, t, who)
            if 1 < t < 5:                           # つないだ手は同じ 1 点
                hold = np.array([0, 1.12, .05])
                q[9 if who == 0 else 10] = hold
            k = np.stack([W / 2 + q[:, 0] * M, FLOOR - q[:, 1] * M + q[:, 2] * dt.SLOPE * M, np.full(17, .9)], 1)
            k[:, :2] += rng.normal(0, 1.5, (17, 2))
            k[5:, 2] -= .04 * np.clip((z - q[5:, 2]) / .2, 0, 1)      # 体の奥側の関節は少し見えにくい
            facing = np.cos(yaw + look(t, who))
            if facing < -.2:                        # 背中を向けた人は顔が写らない
                k[[0, 1, 2], 2] = .05
            px.append(k)
        order = [1, 0] if i % 7 < 3 else [0, 1]     # 検出の並びは毎コマ変わる
        show = [p for p in order if not (p == 0 and 6.45 < t < 6.7)]
        for n, p in enumerate(show):
            kps[i, n] = px[p]
        if i % 3 == 0:
            f = {"t": float(t), "kept": []}
            for p in show:
                a = px[p].copy()
                a[:, 0] /= W
                a[:, 1] /= H
                f["kept"].append({"pid": p, "kps": a.tolist()})
            frames.append(f)
    npz, tr = os.path.join(dirname, "foot.npz"), os.path.join(dirname, "m.tracks.json")
    np.savez_compressed(npz, t=ts, kps=kps, cam=np.tile(np.eye(3)[:2], (len(ts), 1, 1)), cam_ok=np.ones(len(ts), bool), size=np.array([W, H]))
    with open(tr, "w", encoding="utf-8") as fh:
        json.dump({"leaderPid": 0, "frames": frames}, fh)
    return npz, tr


# 左右の見えやすさに差が無い動画では、体の左右の手がかりは使わない（「正面」とは数えない）
assert np.isnan(dt.body_side(np.full((9, 17, 3), .9))).all()

with tempfile.TemporaryDirectory() as tmp:
    npz, tr = made(tmp)
    r = dt.track(npz, tr, (0.2, END - .2))
    g = r["t"]
    T = np.array([[v for p in truth(t) for v in p] for t in g])
    # 立ち位置（左右）: 入れ替わりの間もどちらがどちらか取り違えない
    off = np.median(r["x"] - T[:, [0, 3]])
    assert np.nanpercentile(np.abs(r["x"] - off - T[:, [0, 3]]), 97) < .09, "x"
    # 前後: 入れ替わりで女が手前に来る
    mid = np.abs(g - 6.6) < .12
    assert r["dz"][mid].mean() > .1, r["dz"][mid].mean()
    # 向き: 1 コマごとの角度と、積み上げた回転（女は左 1 回 + 左 ½、男は右 ½）
    for p, turn in ((0, -.5), (1, 1.5)):
        d = np.degrees(np.angle(np.exp(1j * (r["yaw"][:, p] - T[:, 2 + 3 * p]))))
        assert np.median(np.abs(d)) < 15 and np.percentile(np.abs(d), 90) < 45, (p, np.median(np.abs(d)), np.percentile(np.abs(d), 90))
        assert abs(dt.turns_of(g, r["yaw"][:, p], 1, 9) - turn) < .15, (p, dt.turns_of(g, r["yaw"][:, p], 1, 9))
    # 顔の向き（体からの差）: 横を見た間だけ変わる
    side = np.degrees(r["head"] - r["yaw"])
    for p, a, b, want in ((1, 8.5, 9.5, -50), (1, 10.4, 11.6, 0), (0, 8.5, 9.5, 0), (1, 1, 2.8, 0)):
        k = np.median(side[(g > a) & (g < b), p])
        assert abs(k - want) < 16, (p, a, k, want)
    # 回った区間の一覧（レポートの向きの確かめ）と、0.1 秒ごとの立ち位置・向き（レポートの始まり・終わり）
    tl = dt.turn_list(r)
    assert [(q["by"], q["turns"] > 0) for q in tl if 2.8 < q["t0"] < 4] == [("follower", True)], tl
    one = next(q for q in tl if 2.8 < q["t0"] < 4)
    assert abs(one["turns"] - 1) < .2 and abs(one["t0"] - 3.2) < .3 and abs(one["t1"] - 3.8) < .3, one
    assert sorted(q["by"] for q in tl if 5.8 < q["t0"] < 7.2) == ["follower", "leader"], tl
    pl = dt.path_list(r)
    k = round((9 - pl["t0"]) / pl["dt"])
    assert abs(pl["dt"] - .1) < 1e-6 and pl["leader"]["x"][k] > .2 > -.2 > pl["follower"]["x"][k], (pl["leader"]["x"][k], pl["follower"]["x"][k])
    # つないだ手
    on = (g > 1.4) & (g < 2.8)
    assert np.mean(r["hold"][on] == dt.HOLD_NAMES.index("LR")) > .9
    assert np.mean(r["hold"][g > 8] == 0) > .8

    # 譜面: 読み取りが無いとき / あるとき
    hands = [{"t": float(t), "links": ["RL:over"] if 8 < t < 10 else [], "touch": ["mR>back"] if t > 10.5 else [], "sure": .9} for t in np.arange(.2, END, PER / 16)]
    for hd in (None, hands):
        s, _ = ds.score(npz, tr, ONE, PER, (0.2, END - .2), hd)
        n = len(s["leader"]["x"])
        for who in (s["leader"], s["follower"]):
            for a in (who["x"], who["z"], who["yaw"], *who["wrist"], *who["elbow"]):
                assert len(a) == n and np.isfinite(np.array(a, float)).all()
        # 足は On2 の型の足だけ。1 と 5 は早め、どの歩も体から届く所
        for t, p, f, x, z, c in s["steps"]:
            assert c in ds.FOOT_COUNTS[f if p == 0 else 1 - f], (p, f, c)
            i = min(n - 1, max(0, int(t * s["fps"])))
            b = s["leader"] if p == 0 else s["follower"]
            assert np.hypot(x - b["x"][i], z - b["z"][i]) < .6, (t, p, f)
        per = {(p, f): sum(1 for q in s["steps"] if q[1] == p and q[2] == f) for p in (0, 1) for f in (0, 1)}
        assert min(per.values()) >= 12, per            # 11.6 秒 = 約 4.5 周 × 3 歩
    at = lambda t: next(h for h in s["hands"] if h["t0"] <= t - s["from"] < h["t1"])      # noqa: E731
    assert at(9)["link"] == ["RL"] and at(9)["touch"] == [] and at(11)["touch"] == ["mR>back"] and at(4)["link"] == []
    i = int((9 - s["from"]) * s["fps"])
    a, b = np.array(s["leader"]["wrist"][1][i]), np.array(s["follower"]["wrist"][0][i])
    assert np.linalg.norm(a - b) < .05, (a, b)
    assert min(a[1], b[1]) > 1.6, (a, b)                # 「頭の上」と読んだ手は、骨格が低く写っても頭の上
    # カウントが分からない動画: 足の歩は書かない（勝手な拍で踏ませない）
    assert ds.score(npz, tr, None, None, (0.2, END - .2))[0]["steps"] == []


def skeleton(x=0.0, y=0.0, feet=(0.0, 0.0), size=1.0):
    """胴の長さ 1 の骨格（画素でなく胴の長さの単位）。feet = 左右の足首の横のずれ"""
    k = np.zeros((17, 3))
    k[:, 2] = .9
    k[:, 0], k[:, 1] = x, y - 1.4 * size
    k[[5, 6], 1], k[[11, 12], 1] = y - size, y
    k[[5, 11], 0], k[[6, 12], 0] = x + .2, x - .2
    k[15, :2], k[16, :2] = (x + .2 + feet[0], y + 1.6), (x - .2 + feet[1], y + 1.6)
    return k


# 誰が誰か: 頭と胴のずれが同じでも、踏んでいる足が動いていない方を同じ人と見る。大きさが違う骨格は遠い
old = skeleton()
now = np.stack([skeleton(.3, feet=(-.3, 0)), skeleton(.3, feet=(.3, .3)), skeleton(.3, feet=(-.3, 0), size=.6)])
v = dt.alike(np.full(3, .3), now, old, now[:, :, :2], old[:, :2], 1.0)
assert v[0] < v[1] - .05 and v[2] > v[0] + .2, v
# 自分の骨格がまだそこにあるのに手放すと罰。相手の方が近い骨格なら罰は無い
raw = {"me": np.array([.05, .9]), "you": np.array([.6, .1])}
p = dt.leave(raw, "me", "you", 2)
assert p[0] == 0 and p[1] > 7 and p[2] > 7, p
assert dt.leave({"me": np.array([.2, .9]), "you": np.array([.1, .9])}, "me", "you", 2).max() == 0
assert dt.leave({}, "me", "you", 2).tolist() == [0, 0, 0]
print("test_dance_score: OK")

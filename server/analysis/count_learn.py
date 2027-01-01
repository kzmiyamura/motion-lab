#!/usr/bin/env python3
"""
count_model.json（手がかりがカウントのどこに出るかの形）を、正解の分かる動画から作る。手元で回す道具で、解析の中では使わない。

正解（TRUTH）を増やしたら回し直す。動画ごとの手がかりは --cache に残すので、2 回目からは速い。
--check を付けると、1 本ずつ手本から抜いて学び直し、その 1 本を採点する（本番と同じ count_estimate.solve で）。

Usage: python count_learn.py <server/storage のパス> <手がかりの置き場> [--check] [--only=job8,job8]
"""
import json
import os
import pickle
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import count_estimate as ce    # noqa: E402

# 解析ジョブの頭 8 文字: (カウント 1 の秒, 8 カウントの秒, どうやって確かめたか)
TRUTH = {
    "3ee90993": (.97, 2.656, "本人"), "22b55022": (1.44, 2.437, "本人"), "ebc19e7f": (.32, 2.582, "本人"),
    "116859cb": (2.10, 2.598, "写真"), "70af03f9": (2.09, 2.536, "音"), "482e42bf": (2.84, 2.717, "音"), "5d7f0f06": (2.16, 2.575, "音"),
    "ac0ec15f": (1.40, 2.590, "音"), "edc1d8a8": (2.01, 2.847, "音"), "10925b20": (1.02, 2.673, "写真"), "689acc5e": (2.47, 2.666, "写真"),
    "e9b6c3b7": (2.47, 2.635, "写真"), "2ec81551": (3.42, 2.403, "写真"), "4b20881d": (.35, 2.462, "写真"), "e97be9f6": (2.55, 2.595, "写真"),
    "b07efdf0": (2.04, 2.641, "写真"), "af165ce9": (2.25, 2.908, "写真"),
}
KERNEL = {"pass": .5, "start": .6, "flip": .6, "left": .3, "right": .3, "step": .15}     # なめらかにする幅（拍）。書いていないものは .25


def smooth(h, width):
    d = ce.wrap((np.arange(ce.NB) - np.arange(ce.NB)[:, None]) * 8 / ce.NB)
    k = np.exp(-.5 * (d / width) ** 2)
    return k @ h / k[0].sum()


def learn(data):
    """data = {動画: (手がかり, (1 の秒, 1 周の秒))} → 形"""
    out = {}
    for k in ce.EVENTS:      # 瞬間の手がかり: カウントごとの濃さ（平均 1）。見たことの無い所も 0 にはしない
        h = np.zeros(ce.NB)
        for (e, _, _), (one, per) in data.values():
            if e.get(k):
                t, s = np.array(e[k], float).T
                h += np.histogram((t - one) / per * 8 % 8, ce.NB, (0, 8), weights=s)[0] / s.sum()
        h = smooth(h, KERNEL.get(k, .25))
        out[k] = (h / h.mean() + .15) / 1.15
    for k in sorted({k for (_, w, _), _ in data.values() for k in w}):      # 続けて見る手がかり: カウントごとの平均
        a = []
        for (_, w, _), (one, per) in data.values():
            if k in w:
                b = ((w[k][0] - one) / per * 8 % 8 / 8 * ce.NB).astype(int) % ce.NB
                a.append(np.bincount(b, w[k][1], ce.NB) / np.maximum(np.bincount(b, minlength=ce.NB), 1))
        m = smooth(np.mean(a, 0), KERNEL.get(k, .25))
        out[k] = m - m.mean()
    return out


def load(storage, cache, job):
    """動画 1 本の手がかり（踊りの区間だけ）"""
    p = os.path.join(cache, job + ".pkl")
    if not os.path.exists(p):
        import scene
        d = next(x for x in os.listdir(os.path.join(storage, "analysis-jobs")) if x.startswith(job))
        npz, tracks = os.path.join(storage, "foot-count", job + ".npz"), os.path.join(storage, "analysis-jobs", d, "out", "measurements.tracks.json")
        sc = os.path.join(cache, job + ".scene.npz")      # 先に scene.load で作ってある縮小画像
        use = None
        if os.path.exists(sc):
            z = np.load(sc)
            use = scene.main_segment(scene.analyse(z["t"], z["im"]))
        e, w, m = ce.evidence(npz, tracks, use)
        with open(p, "wb") as f:
            pickle.dump((e, w, m["use"]), f)
    with open(p, "rb") as f:
        return pickle.load(f)


def main(storage, cache, check=False, only=None):
    os.makedirs(cache, exist_ok=True)
    data = {k: (load(storage, cache, k), TRUTH[k][:2]) for k in (only or TRUTH)}
    if only:
        return
    if check:
        for k, (x, (one, per)) in data.items():
            lo, hi = x[2]
            r = ce.solve(ce.loglik(x[0], x[1], learn({q: v for q, v in data.items() if q != k}), lo, hi), lo, hi - lo)
            mid = (lo + hi) / 2
            at = lambda o, p: (mid - o) / p * 8
            print(f"{k} {TRUTH[k][2]} 1={r['one']:.2f} 1周={r['per']:.3f} 正解とのずれ {ce.wrap(at(r['one'], r['per']) - at(one, per)):+.2f} 拍 "
                  f"自信 {r['sure']:.2f}/{r['low']:.2f} 偽物の {r['sigma']:.1f} 倍 曲がり {r['bend']:.2f}", flush=True)
        return
    with open(os.path.join(HERE, "count_model.json"), "w", encoding="utf-8") as f:
        json.dump({"note": "count_learn.py が作る。手で書き換えない", "videos": sorted(data),
                   "shape": {k: [round(float(x), 4) for x in v] for k, v in learn(data).items()}}, f, ensure_ascii=False)


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    o = next((x[7:].split(",") for x in sys.argv[1:] if x.startswith("--only=")), None)
    main(a[0], a[1], "--check" in sys.argv, o)

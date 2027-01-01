#!/usr/bin/env python3
"""
踊りが続いている区間を映像そのものから決める（カウントと行の割り当てに使う）。

画面録画には、頭の一時停止・末尾の一時停止とコントロールセンター・動画が頭に戻る所・編集の切れ目が混ざる。
そこをまたいで 1 本の拍を当てると必ずずれるので、先に切り分ける。骨格の動きだけで見分けようとすると、
踊り手が 0.3 秒止まっただけの所を「動画の一時停止」と取り違える（116859cb では頭の 3.3 秒＝最初の技を捨てていた）。

- 止まり : 縮小画像が FREEZE_SEC 以上ほぼ変わらない（踊り手が止まっても、背景の揺れ・圧縮の揺らぎで少しは変わる）
- 切れ目 : 1 コマだけ大きく変わり、前後のコマとも似ていない（速い動き・カメラのパンは何コマも続くので当たらない）
- 繰り返し: 切れ目のあとが前の区間の頭と同じ映像（リールが頭に戻った）。踊りの区間に入れない

縮小画像は <video の foot npz の隣>.scene.npz に残して使い回す。
Usage: python scene.py <video> <out.scene.npz>
"""
import json
import os
import sys

import numpy as np

W, H = 48, 84                # 縮小画像（縦長の画面録画に合わせる。横長でも比を変えて押し込む）
FREEZE_DIFF = 0.35           # 0〜255。これ以下の変化が続けば止まっている
FREEZE_SEC = 0.25
CUT_RATIO = 3.0              # 切れ目: 前後 CUT_WIN 秒のふだんの変化の何倍か
CUT_MIN = 14.0               # 切れ目の変化の下限（0〜255）
CUT_WIN = 0.5
MIN_SEG = 2.0                # これより短い区間は踊りとして使わない（秒）
REPEAT_DIFF = 8.0            # 前の区間の頭と同じ映像とみなす差（0〜255）。20 本で、繰り返しは 0.4〜5.8、別の映像は 13 以上だった


def thumbs(video):
    """→ (時刻, 縮小画像 [コマ, H, W] uint8)。約 30 コマ/秒に間引く（60fps の画面録画も中身は 30fps）"""
    import cv2
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import frame_time
    cap = cv2.VideoCapture(video)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    clock = frame_time.FrameClock.from_video(video, fps)
    step = max(1, int(fps / 30.0 + 0.02))
    t, im, i = [], [], -1
    while cap.grab():
        i += 1
        if i % step:
            continue
        ok, f = cap.retrieve()
        if not ok:
            break
        # 縦横を間引いてから平均する（全画素の縮小は重い）
        s = max(1, f.shape[1] // (W * 4))
        im.append(cv2.resize(cv2.cvtColor(f[::s, ::s], cv2.COLOR_BGR2GRAY), (W, H), interpolation=cv2.INTER_AREA))
        t.append(clock.time(i))
    return np.array(t), np.array(im, np.uint8)


def _diff(a, b):
    return np.abs(a.astype(np.int16) - b.astype(np.int16)).mean(axis=(-1, -2))


def analyse(t, im):
    """→ dict: freezes [(から, まで)], cuts [時刻], segments [(から, まで)]（踊りの続いている区間）"""
    n = len(t)
    d = _diff(im[1:], im[:-1])
    # 同じ絵が続く録画（60fps の中に 30fps）では、変化の無いコマを除いて「ふだんの変化」を測る
    live = d > FREEZE_DIFF
    freezes, i = [], 0
    while i < n - 1:
        if not live[i]:
            j = i
            while j + 1 < n - 1 and not live[j + 1]:
                j += 1
            if t[j + 1] - t[i] >= FREEZE_SEC:
                freezes.append((float(t[i]), float(t[j + 1])))
            i = j + 1
        else:
            i += 1
    cuts = []
    for i in np.where(d >= CUT_MIN)[0]:
        near = np.where((np.abs(t[1:] - t[i + 1]) <= CUT_WIN) & live)[0]
        near = near[np.abs(near - i) > 1]
        if len(near) < 4:
            continue
        if d[i] >= CUT_RATIO * np.percentile(d[near], 80):
            cuts.append(float(t[i + 1]))
    edge = sorted([(float(t[0]), float(t[0]))] + freezes + [(c, c) for c in cuts] + [(float(t[-1]), float(t[-1]))])
    segs, repeats = [], []
    for a, b in zip(edge, edge[1:]):
        if b[0] - a[1] >= MIN_SEG:
            s = (a[1], b[0])
            (repeats if any(_same_start(t, im, x, s) for x in segs) else segs).append(s)
    return {"freezes": freezes, "cuts": cuts, "segments": segs, "repeats": repeats}


def _same_start(t, im, a, b, n=30):
    """区間 b が区間 a の頭と同じ映像か（リールが頭に戻った）。b の頭と終わりの約 1 秒を、a の頭のほうで 1 コマずつずらして比べる。
    録画がリールの途中から始まっていると b の頭は a に無いので、終わりでも比べる"""
    ia, ib = (np.where((t >= s[0]) & (t < s[1]))[0] for s in (a, b))
    if len(ib) < n + 4:
        return False
    last = ia[0] + int((b[1] - b[0] + 4) * 30)
    for win in (ib[2:2 + n], ib[-2 - n:-2]):
        B = im[win].astype(np.int16)
        for s in ia[ia <= last]:
            x = s + (win - win[0])
            if x[-1] <= ia[-1] and np.median(np.abs(im[x].astype(np.int16) - B).mean((1, 2))) < REPEAT_DIFF:
                return True
    return False


def main_segment(r):
    """カウントを当てる区間（いちばん長い踊り）。無ければ None"""
    return max(r["segments"], key=lambda s: s[1] - s[0]) if r["segments"] else None


def load(video, path):
    """縮小画像を読む（無ければ作って残す）→ analyse の結果"""
    if os.path.exists(path):
        z = np.load(path)
        return analyse(z["t"], z["im"])
    t, im = thumbs(video)
    np.savez_compressed(path, t=t, im=im)
    return analyse(t, im)


if __name__ == "__main__":
    r = load(sys.argv[1], sys.argv[2])
    print(json.dumps({k: [[round(x, 2) for x in np.atleast_1d(v)] for v in r[k]] for k in r}, ensure_ascii=False))

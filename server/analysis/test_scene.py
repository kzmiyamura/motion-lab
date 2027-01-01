#!/usr/bin/env python3
"""scene の確認（作り物の縮小画像で。動画は使わない）: python test_scene.py"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene    # noqa: E402

FPS = 30


def reel(n, seed):
    """固定の背景の前で、大きな四角が別々の速さで動き続ける n コマ（圧縮の揺らぎも足す）"""
    rng = np.random.default_rng(seed)
    bg = rng.integers(40, 200, (scene.H, scene.W))
    out = []
    for i in range(n):
        f = bg + rng.integers(-3, 4, bg.shape)
        for k in range(4):
            x, y = (int(a + b * np.sin(i / FPS * (1.1 + .37 * k) + k * s)) for a, b, s in ((16, 16, 2), (30, 28, 3)))
            f[y:y + 24, x:x + 16] = 80 * k
        out.append(np.clip(f, 0, 255).astype(np.uint8))
    return out


dance = reel(FPS * 20, 1)
frozen = [dance[0]] * FPS                                   # 頭の一時停止 1 秒
other = reel(FPS * 8, 2)                                    # 編集の切れ目のあとの別の場面
im = np.array(frozen + dance + dance[:FPS * 4] + other + [other[-1]] * FPS, np.uint8)
t = np.arange(len(im)) / FPS
r = scene.analyse(t, im)
assert [[round(x) for x in s] for s in r["segments"]] == [[1, 21], [25, 33]], r
assert [[round(x) for x in s] for s in r["repeats"]] == [[21, 25]], r     # 頭に戻ったあとは踊りに数えない
assert [round(x) for x in scene.main_segment(r)] == [1, 21]
# リールの途中から録り始めた動画: 戻ったあとの頭は前に無いが、終わりは前の頭と同じ
im = np.array(dance[FPS * 2:] + dance[:FPS * 5], np.uint8)
r = scene.analyse(np.arange(len(im)) / FPS, im)
assert len(r["segments"]) == 1 and len(r["repeats"]) == 1, r
# 止まりも切れ目も無い動画は全部が 1 つの区間
r = scene.analyse(np.arange(len(dance)) / FPS, np.array(dance, np.uint8))
assert len(r["segments"]) == 1 and not r["repeats"] and not r["freezes"], r
print("test_scene: OK")
